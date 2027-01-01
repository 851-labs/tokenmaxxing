import { arch, hostname } from "node:os";

import { Data, Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import {
  type AuthUser,
  isDateKey,
  type RawUsageReportInput,
  type SourceUsageStatsInput,
  type UsageDayInput,
  type UsageSource,
} from "@tokenmaxxing/api-contract";

import packageJson from "../../package.json";
import { booleanFlag } from "../flags";
import {
  CapyRunError,
  type CapyRunErrorCode,
  capyApiKey,
  capyUsageCommand,
  runCapyDailyReport,
} from "../capy/usage";
import { aggregateDays, summarize, type SourceSummary } from "../ccusage/aggregate";
import {
  type CcusageReportKind,
  CcusageRunError,
  type CcusageRunErrorCode,
  ccusageRunDiagnostic,
  ccusageStderrReason,
  dailyCcusageCommand,
  runCcusageDailyReport,
  runCcusageSessionReport,
} from "../ccusage/runner";
import type { SyncSourcePlan, SyncSourcePlans } from "../ccusage/cadence";
import { fingerprintSource, type LogRootOptions } from "../ccusage/fingerprint";
import { DEFAULT_SOURCE_NAMES, resolveSources } from "../ccusage/sources";
import {
  ApiClientService,
  BrowserService,
  type CliConfig,
  ConfigService,
  ConsoleService,
  TerminalService,
  type TokenmaxxingApiClient,
} from "../services";
import {
  formatUrl,
  humanFrame,
  humanLog,
  humanSpinner,
  shouldUseClack,
  writeJson,
} from "../output";
import {
  type ApiFailureDetail,
  apiFailureMessage,
  type ApiRetryPolicy,
  describeApiFailure,
  ME_RETRY_POLICY,
  USAGE_UPLOAD_TIMEOUT_MS,
  withApiRetry,
  withApiTimeout,
} from "../api-failure";
import { validateCurrentLogin } from "../auth-validation";
import { browserLoginEffect } from "./login";
import { NotLoggedInError } from "./whoami";

class SyncPushError extends Data.TaggedError("SyncPushError")<{
  readonly cause: unknown;
}> {
  override get message() {
    return apiFailureMessage(
      "failed to push usage to tokenmaxxing",
      this.cause,
      "check your network and run tokenmaxxing sync again",
    );
  }
}

/**
 * `/me` failed for a reason other than a bad token (a bad token is
 * `Unauthorized`, handled before this): the message, `--json` and the
 * service log say what the last of `attempts` tries ran into.
 */
class SyncAuthValidationError extends Data.TaggedError("SyncAuthValidationError")<{
  readonly attempts?: number | undefined;
  readonly cause: unknown;
}> {
  override get message() {
    return apiFailureMessage(
      this.summary,
      this.cause,
      "check your network and run tokenmaxxing sync again",
    );
  }

  /** "failed to validate stored login", plus "after N attempts" when it retried. */
  get summary() {
    const attempts = this.attempts ?? 1;
    return `failed to validate stored login${attempts > 1 ? ` after ${attempts} attempts` : ""}`;
  }

  get loginCheck(): LoginCheckFailure {
    return { attempts: this.attempts ?? 1, ...describeApiFailure(this.cause) };
  }

  get jsonFields() {
    return { loginCheck: this.loginCheck };
  }
}

class UnknownSourceError extends Data.TaggedError("UnknownSourceError")<{
  readonly names: string[];
}> {
  override get message() {
    return `error: unknown source${this.names.length > 1 ? "s" : ""}: ${this.names.join(", ")}\nhint: valid sources are ${DEFAULT_SOURCE_NAMES.join(", ")}`;
  }
}

class InvalidSinceError extends Data.TaggedError("InvalidSinceError")<{
  readonly value: string;
}> {
  override get message() {
    return `error: invalid --since date: ${this.value}\nhint: use a calendar date in YYYY-MM-DD format, e.g. --since 2026-01-31`;
  }
}

/**
 * Every requested source failed and nothing was collected. Raised after the
 * per-source results (and the --json payload) are written, so the exit code
 * reflects the failure. A "partial" sync is not an error: whatever was
 * collected was pushed, and the payload/table name the degraded sources.
 */
class SyncSourcesFailedError extends Data.TaggedError(
  "SyncSourcesFailedError",
)<SyncSourcesFailure> {
  override get message() {
    const { hint, lines } = describeSyncSourcesFailure(this);
    return [`error: ${lines[0]}`, ...lines.slice(1), `hint: ${hint}`].join("\n");
  }
}

interface SyncSourcesFailure {
  /** Sources the run's limits left for the next run (`SyncSourceLimits`). */
  readonly deferred?: number | undefined;
  readonly failures: readonly SyncSourceFailure[];
  /** Names the missing npx (`npx.cmd` on Windows); defaults to this machine's. */
  readonly platform?: NodeJS.Platform | undefined;
  /**
   * Failed sources with no logs on this machine (`sourcesWithoutLogs`). A
   * broken ccusage fails every local agent, so the message counts these instead
   * of naming all 18 next to the few that have usage.
   */
  readonly withoutLogs?: readonly UsageSource[] | undefined;
}

/**
 * Why every source failed, without the console's `error:`/`hint:` framing: a
 * summary line, then one line per distinct reason naming the sources it hit
 * (with the line of ccusage's stderr that says why, `ccusageStderrReason`).
 * The scheduled service reports the same lines as its `lastError`.
 */
function describeSyncSourcesFailure({
  deferred = 0,
  failures,
  platform = process.platform,
  withoutLogs: without,
}: SyncSourcesFailure): {
  hint: string;
  lines: string[];
} {
  const sources = failures.map((failure) => failure.source);
  const withoutLogs = new Set(without);
  const named = (failed: readonly UsageSource[]) => {
    const listed = failed.filter((source) => !withoutLogs.has(source));
    const rest = failed.length - listed.length;
    const others = `${rest} agent${rest === 1 ? "" : "s"} without logs`;
    if (rest === 0) {
      return listed.join(", ");
    }
    return listed.length === 0 ? others : `${listed.join(", ")} and ${others}`;
  };
  if (sources.length === 0) {
    return {
      hint: "run tokenmaxxing sync again",
      lines: ["no usage synced; source collection failed"],
    };
  }

  const capyFailures = failures.filter((failure) => isCapyIssueCode(failure.issue.code));
  const ccusageFailures = failures.filter((failure) => !isCapyIssueCode(failure.issue.code));
  const capySources = capyFailures.map((failure) => failure.source);
  const ccusageSources = ccusageFailures.map((failure) => failure.source);
  const capyHint = capyFailures.some((failure) => failure.issue.code === "capy_api_key_missing")
    ? "create a Capy API key under Settings → API, set CAPY_API_KEY, then run tokenmaxxing sync again"
    : "check CAPY_API_KEY and your network, then run tokenmaxxing sync again";
  const ccusageHint = `check that ccusage runs for ${ccusageSources.length > 1 ? "these agents" : "this agent"}, then run tokenmaxxing sync again`;

  // The runner reports command_not_found only once the `npx` fallback is
  // missing too.
  const missing = `neither bun nor ${platform === "win32" ? "npx.cmd" : "npx"} is on PATH`;
  // Neither `bun x` nor the `npx` fallback exists: nothing else can help.
  if (
    capyFailures.length === 0 &&
    failures.every((failure) => failure.issue.code === "command_not_found")
  ) {
    return {
      hint: "install Bun (https://bun.sh) or Node.js (https://nodejs.org), then run tokenmaxxing sync again",
      lines: [`no usage synced; could not run ccusage for ${named(sources)}: ${missing}`],
    };
  }

  // One line per distinct reason, naming the sources it hit.
  const reasons = new Map<string, UsageSource[]>();
  for (const { issue, source } of failures) {
    const reason = isCapyIssueCode(issue.code)
      ? issue.detail === undefined
        ? issue.message
        : `${issue.message}: ${issue.detail}`
      : issue.code === "command_not_found"
        ? `${issue.message} (${missing})`
        : issue.detail === undefined
          ? issue.message
          : `${issue.message}: ${ccusageStderrReason(issue.detail) ?? issue.detail}`;
    reasons.set(reason, [...(reasons.get(reason) ?? []), source]);
  }
  const summary =
    capyFailures.length === 0
      ? `no usage synced; ccusage failed for ${named(sources)}`
      : ccusageFailures.length === 0
        ? `no usage synced; capy failed for ${named(sources)}`
        : `no usage synced; ccusage failed for ${named(ccusageSources)} and capy failed for ${named(capySources)}`;
  const hint =
    capyFailures.length === 0
      ? ccusageHint
      : ccusageFailures.length === 0
        ? capyHint
        : capyFailures.some((failure) => failure.issue.code === "capy_api_key_missing")
          ? capyHint
          : ccusageHint;
  return {
    hint,
    lines: [
      summary,
      ...[...reasons].map(([reason, failed]) => `${named(failed)}: ${reason}`),
      ...(deferred > 0
        ? [`skipped ${deferred} more source${deferred === 1 ? "" : "s"} until the next run`]
        : []),
    ],
  };
}

function isCapyIssueCode(code: SyncSourceIssueCode): code is CapyRunErrorCode {
  return code.startsWith("capy_");
}

const usd0 = new Intl.NumberFormat("en-US", {
  currency: "USD",
  maximumFractionDigits: 0,
  style: "currency",
});

const usd2 = new Intl.NumberFormat("en-US", {
  currency: "USD",
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
  style: "currency",
});

const integer = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

const ANSI_STYLE_SEQUENCE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

const syncCommand = Command.make(
  "sync",
  {
    dryRun: booleanFlag("dry-run").pipe(Flag.withDescription("Aggregate locally but push nothing")),
    json: booleanFlag("json").pipe(Flag.withDescription("Output machine-readable JSON")),
    since: Flag.String("since").pipe(
      Flag.optional,
      Flag.withDescription("Only sync days on or after this date (YYYY-MM-DD)"),
    ),
    sources: Flag.String("sources").pipe(
      Flag.optional,
      Flag.withDescription(
        `Comma-separated agents to sync (default: ${DEFAULT_SOURCE_NAMES.join(",")})`,
      ),
    ),
  },
  ({ dryRun, json, since, sources }) =>
    syncEffect({
      dryRun,
      json,
      since: Option.getOrUndefined(since),
      sources: Option.getOrUndefined(sources),
    }),
).pipe(Command.withDescription("Aggregate local agent usage via ccusage and push it"));

interface SyncOptions {
  dryRun: boolean;
  json: boolean;
  since?: string | undefined;
  sources?: string | undefined;
}

interface SyncProgramOptions extends SyncOptions {
  auth?: SyncAuth | undefined;
  silent?: boolean | undefined;
  /**
   * Scheduled-run cadence per source (see ccusage/cadence.ts). A source
   * without a plan runs its daily and session reports over `since`, and
   * uploads its session count only when `since` is unset.
   */
  sourcePlans?: SyncSourcePlans | undefined;
  sourceLimits?: SyncSourceLimits | undefined;
  uploadPolicy?: UploadRetryPolicy | undefined;
}

/**
 * Bounds on how long a (scheduled) sync spends in ccusage. A hanging ccusage
 * (npx stuck on the network, say) hangs for every source, so waiting out each
 * source's own timeout kept a full run of 19 sources going for 54 minutes.
 * Sources these bounds skip are left to the next run.
 */
interface SyncSourceLimits {
  /** Epoch ms after which no further source starts (`run_deadline`). */
  deadlineAt?: number | undefined;
  /** After a ccusage command times out, start no further source (`runner_timed_out`). */
  stopAfterTimeout?: boolean | undefined;
}

interface SyncProgramRuntime {
  env?: Record<string, string | undefined> | undefined;
  now?: (() => number) | undefined;
  runCapyReport?: typeof runCapyDailyReport | undefined;
  runDailyReport?: typeof runCcusageDailyReport | undefined;
  runSessionReport?: typeof runCcusageSessionReport | undefined;
}

interface ResolveSyncAuthOptions {
  json: boolean;
  /** How to retry a failed `/me` (default: `ME_RETRY_POLICY`, one quick retry). */
  loginCheckRetry?: ApiRetryPolicy | undefined;
  showStoredLoginSpinner?: boolean | undefined;
  storedLoginSuccessMessage?: ((user: AuthUser) => string) | string | undefined;
}

/** What a failed login check ran into, for `--json` and the service log. */
type LoginCheckFailure = ApiFailureDetail & { attempts: number };

type AuthenticatedCliConfig = CliConfig & { token: string };

interface SyncAuth {
  authSource: "login" | "stored";
  client: TokenmaxxingApiClient;
  config: AuthenticatedCliConfig;
  user: AuthUser;
}

type SyncSourceSummary = SourceSummary & { sessions: number | null };

type SyncSourceIssueCode = CcusageRunErrorCode | CapyRunErrorCode;

interface SyncSourceIssue {
  code: SyncSourceIssueCode;
  /**
   * The end of ccusage's stderr (`stderrTail`); without any, how the runner ended (`ccusageRunDiagnostic`:
   * `bun.cmd could not be started (EINVAL)`, `npx.cmd exited with code 1`). For Capy, a
   * short HTTP or validation reason.
   */
  detail?: string | undefined;
  message: string;
  report: CcusageReportKind;
}

interface SyncSourceFailure {
  issue: SyncSourceIssue;
  source: UsageSource;
}

/**
 * `unchanged` and `cooldown` only come from scheduled cadence plans;
 * `runner_timed_out` and `run_deadline` from `SyncSourceLimits`; `not_configured`
 * when a source needs settings the shell does not have (Capy without a key).
 */
type SyncSkipReason =
  | "cooldown"
  | "no_data"
  | "not_configured"
  | "run_deadline"
  | "runner_timed_out"
  | "unchanged";

type SyncSourceResult =
  | { source: UsageSource; status: "failed"; summary: null; issue: SyncSourceIssue }
  | { source: UsageSource; status: "partial"; summary: SyncSourceSummary; issue: SyncSourceIssue }
  | { source: UsageSource; status: "skipped"; summary: null; reason: SyncSkipReason }
  | { source: UsageSource; status: "synced"; summary: SyncSourceSummary };

/** Wall time of each ccusage report a source ran. */
interface SyncSourceTimings {
  dailyMs?: number | undefined;
  sessionMs?: number | undefined;
}

type SyncStatus = "error" | "ok" | "partial";

interface SyncResult {
  dryRun: boolean;
  profileUrl?: string | undefined;
  rows: number;
  sourceResults: SyncSourceResult[];
  sources: Record<string, SyncSourceSummary | null>;
  status: SyncStatus;
  timings?: Partial<Record<UsageSource, SyncSourceTimings>> | undefined;
  upserted?: number | undefined;
}

interface FormatOptions {
  env?: Record<string, string | undefined>;
}

type TableAlignment = "left" | "right";
type Style = (value: string) => string;

interface TableCell {
  align?: TableAlignment;
  style?: Style;
  value: string;
}

interface UploadUsageReportsOptions {
  auth: SyncAuth;
  device: {
    arch?: string | undefined;
    name: string;
    platform: NodeJS.Platform;
    version?: string | undefined;
  };
  options: Pick<SyncProgramOptions, "json" | "silent">;
  rawReports: RawUsageReportInput[];
  sourceStats?: SourceUsageStatsInput[] | undefined;
  uploadPolicy?: UploadRetryPolicy | undefined;
}

/** Every failed upload attempt is retried; see `withApiRetry`. */
type UploadRetryPolicy = Omit<ApiRetryPolicy, "retryable">;

function syncEffect(options: SyncOptions) {
  return humanFrame(
    "Sync",
    options,
    Effect.gen(function* () {
      const console = yield* Effect.service(ConsoleService);
      const result = yield* syncProgram(options);

      if (options.json) {
        yield* writeJson(syncJsonPayload(result));
      } else if (!shouldRenderInlineSync(options)) {
        yield* Effect.sync(() => {
          console.log("");
          console.log(renderSyncTable(result.sourceResults));
          console.log("");
        });
      }

      // Every source failed: exit non-zero. The rendered failure doubles as
      // the summary line, after the per-source rows / JSON payload.
      if (result.status === "error") {
        const failures = failedSyncSources(result.sourceResults);
        return yield* Effect.fail(
          new SyncSourcesFailedError({
            failures,
            withoutLogs: yield* sourcesWithoutLogs(failures.map((failure) => failure.source)),
          }),
        );
      }

      if (options.json) {
        return;
      }

      if (shouldRenderInlineSync(options)) {
        if (result.rows === 0) {
          yield* humanLog("info", "Nothing to sync", options);
        } else if (result.dryRun) {
          yield* humanLog("success", "Dry run complete; nothing pushed", options);
        } else if (result.profileUrl !== undefined) {
          yield* humanLog("info", `Profile: ${formatUrl(result.profileUrl)}`, options);
        }
      } else {
        yield* Effect.sync(() => {
          if (result.rows === 0) {
            console.log("Nothing to sync");
          } else if (result.dryRun) {
            console.log("Dry run complete; nothing pushed");
          } else if (result.profileUrl !== undefined) {
            console.log(renderSyncSuccess(result.profileUrl));
          }
        });
      }

      if (!result.dryRun && result.rows > 0 && result.profileUrl !== undefined) {
        yield* openProfileIfAvailable(result.profileUrl, options);
      }
    }),
  );
}

function syncProgram(options: SyncProgramOptions, runtime: SyncProgramRuntime = {}) {
  return Effect.gen(function* () {
    const runCapyReport = runtime.runCapyReport ?? runCapyDailyReport;
    const runDailyReport = runtime.runDailyReport ?? runCcusageDailyReport;
    const runSessionReport = runtime.runSessionReport ?? runCcusageSessionReport;
    const env = runtime.env ?? process.env;
    const now = runtime.now ?? Date.now;
    if (options.since !== undefined && !isDateKey(options.since)) {
      return yield* Effect.fail(new InvalidSinceError({ value: options.since }));
    }

    const requested = options.sources?.split(",") ?? DEFAULT_SOURCE_NAMES;
    const { invalid, sources } = resolveSources(requested);
    if (invalid.length > 0) {
      return yield* Effect.fail(new UnknownSourceError({ names: invalid }));
    }

    const auth = options.dryRun
      ? undefined
      : (options.auth ?? (yield* resolveSyncAuth({ json: options.json })));

    const rows: UsageDayInput[] = [];
    const rawReports: RawUsageReportInput[] = [];
    const sourceSummaries: Record<string, SyncSourceSummary | null> = {};
    const sourceResults: SyncSourceResult[] = [];
    const sourceStats: SourceUsageStatsInput[] = [];
    const timings: Partial<Record<UsageSource, SyncSourceTimings>> = {};
    const renderInlineResults = shouldRenderInlineSync(options);
    const limits = options.sourceLimits;
    let timedOut = false;
    for (const source of sources) {
      const plan: SyncSourcePlan = options.sourcePlans?.[source.source] ?? {
        knownSessions: null,
        mode: "run",
        sessions: options.since === undefined ? "full" : "window",
        since: options.since,
      };
      if (plan.mode === "skip") {
        const result = {
          reason: plan.reason,
          source: source.source,
          status: "skipped" as const,
          summary: null,
        };
        sourceSummaries[source.source] = null;
        sourceResults.push(result);
        continue;
      }

      const limitReason: SyncSkipReason | undefined =
        limits?.stopAfterTimeout === true && timedOut
          ? "runner_timed_out"
          : limits?.deadlineAt !== undefined && now() >= limits.deadlineAt
            ? "run_deadline"
            : undefined;
      if (limitReason !== undefined) {
        const result = {
          reason: limitReason,
          source: source.source,
          status: "skipped" as const,
          summary: null,
        };
        sourceSummaries[source.source] = null;
        sourceResults.push(result);
        continue;
      }

      // Capy is only read when a key is configured. Without one it stays out
      // of the default source list's failures, but naming it explicitly asks
      // for Capy and reports the missing key.
      if (
        source.source === "capy" &&
        capyApiKey(env) === undefined &&
        options.sources === undefined
      ) {
        const result = {
          reason: "not_configured" as const,
          source: source.source,
          status: "skipped" as const,
          summary: null,
        };
        sourceSummaries[source.source] = null;
        sourceResults.push(result);
        continue;
      }

      const spinner = yield* humanSpinner(`Syncing ${source.source}`, options);
      const sourceTimings: SyncSourceTimings = {};
      timings[source.source] = sourceTimings;
      const dailyStartedAt = Date.now();
      const matchDaily = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.match({
            onFailure: (error) => ({ error, _tag: "failure" as const }),
            onSuccess: (report) => ({ report, _tag: "success" as const }),
          }),
        );
      const dailyResult = yield* source.source === "capy"
        ? matchDaily(
            runCapyReport({
              env,
              now: () => new Date(now()),
              since: plan.since,
            }),
          )
        : matchDaily(runDailyReport(source, { since: plan.since }));
      sourceTimings.dailyMs = Date.now() - dailyStartedAt;

      if (dailyResult._tag === "failure") {
        timedOut ||= dailyResult.error.code === "command_timed_out";
        const result = {
          issue: syncSourceIssue(dailyResult.error),
          source: source.source,
          status: "failed" as const,
          summary: null,
        };
        sourceSummaries[source.source] = null;
        sourceResults.push(result);
        spinner.error(
          renderInlineResults ? renderSyncSourceResult(result) : `Failed syncing ${source.source}`,
        );
        continue;
      }

      const dailyReport = dailyResult.report;
      if (dailyReport.daily.length === 0) {
        const result = {
          reason: "no_data" as const,
          source: source.source,
          status: "skipped" as const,
          summary: null,
        };
        sourceSummaries[source.source] = result.summary;
        sourceResults.push(result);
        spinner.stop(renderInlineResults ? renderSyncSourceResult(result) : undefined);
        continue;
      }

      const sourceRows = aggregateDays(source.source, dailyReport.daily);
      rawReports.push({
        command:
          source.source === "capy"
            ? capyUsageCommand({ since: plan.since })
            : dailyCcusageCommand(source, { since: plan.since }),
        payload: dailyReport,
        reportKind: "daily",
        source: source.source,
      });

      const sessionResult =
        source.source === "capy"
          ? { _tag: "none" as const }
          : plan.sessions === "reuse"
            ? { count: plan.knownSessions, _tag: "reused" as const }
            : yield* runTimedSessionReport(
                runSessionReport,
                source,
                plan.sessions === "full" ? undefined : plan.since,
                sourceTimings,
              );
      timedOut ||=
        sessionResult._tag === "failure" && sessionResult.error.code === "command_timed_out";
      const sessionCount =
        sessionResult._tag === "none"
          ? null
          : sessionResult._tag === "reused"
            ? sessionResult.count
            : sessionResult._tag === "success"
              ? sessionResult.report.sessions.length
              : null;
      // Only a full-history count may replace the server's lifetime count.
      if (plan.sessions === "full" && sessionCount !== null) {
        sourceStats.push({ sessionCount, source: source.source });
      }
      const summary = { ...summarize(sourceRows), sessions: sessionCount };
      const result: SyncSourceResult =
        sessionResult._tag === "failure"
          ? {
              issue: syncSourceIssue(sessionResult.error),
              source: source.source,
              status: "partial",
              summary,
            }
          : { source: source.source, status: "synced", summary };
      sourceSummaries[source.source] = summary;
      sourceResults.push(result);
      rows.push(...sourceRows);
      if (result.status === "partial") {
        spinner.error(
          renderInlineResults
            ? renderSyncSourceResult(result)
            : `Partially synced ${source.source}`,
        );
      } else {
        spinner.stop(renderInlineResults ? renderSyncSourceResult(result) : undefined);
      }
    }

    const status = syncStatusForSources(sourceResults, rows.length);

    if (options.dryRun || rows.length === 0) {
      return {
        dryRun: options.dryRun,
        rows: rows.length,
        sourceResults,
        sources: sourceSummaries,
        status,
        timings,
      };
    }

    const device = {
      arch: arch(),
      name: hostname(),
      platform: process.platform,
      version: packageJson.version,
    };
    let upserted = 0;
    if (auth === undefined) {
      return {
        dryRun: false,
        rows: rows.length,
        sourceResults,
        sources: sourceSummaries,
        status,
        timings,
      };
    }

    const response = yield* uploadUsageReports({
      auth,
      device,
      options,
      rawReports,
      sourceStats: sourceStats.length === 0 ? undefined : sourceStats,
      uploadPolicy: options.uploadPolicy,
    });
    upserted = response.upserted;

    return {
      dryRun: false,
      profileUrl: `${auth.config.wwwUrl}/${auth.user.login}`,
      rows: rows.length,
      sourceResults,
      sources: sourceSummaries,
      status,
      timings,
      upserted,
    };
  });
}

function runTimedSessionReport(
  runSessionReport: typeof runCcusageSessionReport,
  source: Parameters<typeof runCcusageSessionReport>[0],
  since: string | undefined,
  timings: SyncSourceTimings,
) {
  return Effect.suspend(() => {
    const startedAt = Date.now();
    return runSessionReport(source, { since }).pipe(
      Effect.match({
        onFailure: (error) => ({ error, _tag: "failure" as const }),
        onSuccess: (report) => ({ report, _tag: "success" as const }),
      }),
      Effect.tap(() =>
        Effect.sync(() => {
          timings.sessionMs = Date.now() - startedAt;
        }),
      ),
    );
  });
}

function uploadUsageReports({
  auth,
  device,
  options,
  rawReports,
  sourceStats,
  uploadPolicy,
}: UploadUsageReportsOptions) {
  return Effect.gen(function* () {
    const spinner = yield* humanSpinner("Uploading usage", options);
    const upload = uploadUsageReportsOnce({ auth, device, rawReports, sourceStats }, uploadPolicy);

    return yield* upload.pipe(
      Effect.tap(() => Effect.sync(() => spinner.stop("Usage uploaded"))),
      Effect.tapError(() => Effect.sync(() => spinner.error("Failed uploading usage"))),
      Effect.mapError((cause) => new SyncPushError({ cause })),
    );
  });
}

function uploadUsageReportsOnce(
  input: Pick<UploadUsageReportsOptions, "auth" | "device" | "rawReports" | "sourceStats">,
  uploadPolicy: UploadRetryPolicy | undefined,
) {
  const upload = () =>
    input.auth.client.usage.ingest({
      payload: {
        device: input.device,
        reports: input.rawReports,
        ...(input.sourceStats === undefined ? {} : { sourceStats: input.sourceStats }),
      },
    });

  // A server that accepts the connection and never answers must not hang
  // the command: one attempt, bounded like each scheduled attempt.
  if (uploadPolicy === undefined) {
    return withApiTimeout(upload(), USAGE_UPLOAD_TIMEOUT_MS);
  }

  return withApiRetry(upload, uploadPolicy).pipe(Effect.mapError((failure) => failure.cause));
}

function failedSyncSources(results: readonly SyncSourceResult[]): SyncSourceFailure[] {
  return results.flatMap((result) =>
    result.status === "failed" ? [{ issue: result.issue, source: result.source }] : [],
  );
}

/**
 * The sources whose agent left no logs on this machine: no file where
 * ccusage would look (the same roots the scheduled cadence fingerprints). A
 * source whose roots cannot be told counts as having logs.
 */
function sourcesWithoutLogs(
  sources: readonly UsageSource[],
  options: LogRootOptions = {},
): Effect.Effect<UsageSource[]> {
  return Effect.promise(async () => {
    const without: UsageSource[] = [];
    for (const source of sources) {
      const fingerprint = await fingerprintSource(source, options).catch(() => null);
      if (fingerprint !== null && fingerprint.files === 0) {
        without.push(source);
      }
    }

    return without;
  });
}

function syncJsonPayload(result: SyncResult) {
  if (result.dryRun || result.rows === 0) {
    return {
      dryRun: result.dryRun,
      rows: result.rows,
      sourceResults: result.sourceResults,
      sources: result.sources,
      status: result.status,
    };
  }

  return {
    rows: result.rows,
    sourceResults: result.sourceResults,
    sources: result.sources,
    status: result.status,
    upserted: result.upserted ?? 0,
  };
}

function syncSourceIssue(error: CcusageRunError | CapyRunError): SyncSourceIssue {
  if (error instanceof CapyRunError) {
    return {
      code: error.code,
      ...(error.detail === undefined ? {} : { detail: error.detail }),
      message: error.message,
      report: "daily",
    };
  }

  const message =
    error.code === "command_not_found"
      ? "ccusage command not found"
      : error.code === "command_timed_out"
        ? "ccusage command timed out"
        : error.code === "command_failed"
          ? "ccusage command failed"
          : error.code === "invalid_json"
            ? "ccusage returned invalid JSON"
            : `ccusage returned an invalid ${error.report} report`;

  const detail = error.stderr ?? ccusageRunDiagnostic(error);
  return {
    code: error.code,
    ...(detail === undefined ? {} : { detail }),
    message,
    report: error.report,
  };
}

function syncStatusForSources(results: readonly SyncSourceResult[], rows: number): SyncStatus {
  const hasIssues = results.some(
    (result) => result.status === "failed" || result.status === "partial",
  );
  if (!hasIssues) {
    return "ok";
  }

  return rows > 0 ? "partial" : "error";
}

function openProfileIfAvailable(
  profileUrl: string,
  options: Partial<Pick<SyncProgramOptions, "json" | "silent">> = {},
) {
  return Effect.gen(function* () {
    const browser = yield* Effect.service(BrowserService);
    const terminal = yield* Effect.service(TerminalService);

    if (!(yield* terminal.canOpenExternalBrowser)) {
      return;
    }

    const spinner = yield* humanSpinner("Opening profile", options);
    const opened = yield* browser.open(profileUrl).pipe(
      Effect.tap(() => Effect.sync(() => spinner.stop(`Opened ${formatUrl(profileUrl)}`))),
      Effect.tapError(() => Effect.sync(() => spinner.error("Could not open profile"))),
      Effect.match({
        onFailure: () => false,
        onSuccess: () => true,
      }),
    );

    if (!opened) {
      yield* humanLog("info", `Open ${formatUrl(profileUrl)} in your browser`, options);
    }
  });
}

function shouldRenderInlineSync(options: { json?: boolean; silent?: boolean }): boolean {
  return options.json !== true && options.silent !== true && shouldUseClack();
}

function renderSyncSourceResult(result: SyncSourceResult): string {
  if (result.status === "failed") {
    return `${result.source} failed - ${result.issue.message}`;
  }

  if (result.status === "skipped") {
    return `${result.source} skipped (${syncSkipReasonLabel(result.reason)})`;
  }

  const sessions =
    result.summary.sessions === null
      ? "sessions unknown"
      : formatCount(result.summary.sessions, "session");

  const row = [
    `${result.source} ${result.status === "partial" ? "partially synced" : "synced"}`,
    formatCount(result.summary.days, "day"),
    sessions,
    formatCount(result.summary.models, "model"),
    formatSyncUsd(result.summary.spendUsd),
  ];
  if (result.status === "partial") {
    row.push(`sessions unavailable: ${result.issue.message}`);
  }

  return row.join(" - ");
}

function syncSkipReasonLabel(reason: SyncSkipReason): string {
  switch (reason) {
    case "cooldown":
      return "cooling down";
    case "no_data":
      return "no data";
    case "not_configured":
      return "not configured";
    case "run_deadline":
      return "run time limit reached";
    case "runner_timed_out":
      return "stopped after a ccusage timeout";
    case "unchanged":
      return "logs unchanged";
  }
}

function renderSyncTable(
  results: readonly SyncSourceResult[],
  options: FormatOptions = {},
): string {
  const styles = makeStyles(options);
  const header: readonly TableCell[] = [
    { value: "Agent" },
    { value: "Status" },
    { align: "right", value: "Days" },
    { align: "right", value: "Sessions" },
    { align: "right", value: "Models" },
    { align: "right", value: "Spend" },
  ];
  const rows = results.map((result): readonly TableCell[] => {
    if (result.status === "failed" || result.status === "skipped") {
      return [
        { value: result.source },
        {
          style: result.status === "failed" ? styles.failed : styles.skipped,
          value: result.status,
        },
        { align: "right", style: styles.muted, value: "-" },
        { align: "right", style: styles.muted, value: "-" },
        { align: "right", style: styles.muted, value: "-" },
        { align: "right", style: styles.muted, value: "-" },
      ];
    }

    return [
      { value: result.source },
      {
        style: result.status === "partial" ? styles.partial : styles.synced,
        value: result.status,
      },
      { align: "right", value: formatInteger(result.summary.days) },
      {
        align: "right",
        style: result.summary.sessions === null ? styles.muted : undefined,
        value: result.summary.sessions === null ? "-" : formatInteger(result.summary.sessions),
      },
      { align: "right", value: formatInteger(result.summary.models) },
      { align: "right", value: formatSyncUsd(result.summary.spendUsd) },
    ];
  });

  return renderTable(header, rows, styles);
}

function renderSyncSuccess(profileUrl: string, options: FormatOptions = {}): string {
  const styles = makeStyles(options);

  return `${styles.synced("Sync complete")}\nProfile: ${formatUrl(profileUrl, options)}`;
}

function renderTable(
  header: readonly TableCell[],
  rows: readonly (readonly TableCell[])[],
  styles: ReturnType<typeof makeStyles>,
): string {
  const widths = header.map((cell, index) =>
    Math.max(
      visibleLength(cell.value),
      ...rows.map((row) => visibleLength(row[index]?.value ?? "")),
    ),
  );
  const renderRow = (row: readonly TableCell[], isHeader = false) =>
    row
      .map((cell, index) => {
        const padded = padCell(cell.value, widths[index] ?? 0, cell.align ?? "left");
        const style = isHeader ? styles.muted : cell.style;
        return style === undefined ? padded : style(padded);
      })
      .join("  ");

  return [renderRow(header, true), ...rows.map((row) => renderRow(row))].join("\n");
}

function padCell(value: string, width: number, align: TableAlignment): string {
  const padding = " ".repeat(Math.max(width - visibleLength(value), 0));
  return align === "right" ? `${padding}${value}` : `${value}${padding}`;
}

function visibleLength(value: string): number {
  return value.replaceAll(ANSI_STYLE_SEQUENCE, "").length;
}

function makeStyles(options: FormatOptions = {}): {
  failed: Style;
  muted: Style;
  partial: Style;
  skipped: Style;
  synced: Style;
} {
  const env = options.env ?? process.env;
  const colors = !Object.prototype.hasOwnProperty.call(env, "NO_COLOR");

  return {
    failed: (value) => (colors ? `\x1b[31m${value}\x1b[0m` : value),
    muted: (value) => (colors ? `\x1b[2m${value}\x1b[0m` : value),
    partial: (value) => (colors ? `\x1b[33m${value}\x1b[0m` : value),
    skipped: (value) => (colors ? `\x1b[33m${value}\x1b[0m` : value),
    synced: (value) => (colors ? `\x1b[32m${value}\x1b[0m` : value),
  };
}

function resolveSyncAuth(options: ResolveSyncAuthOptions) {
  return Effect.gen(function* () {
    const config = yield* Effect.service(ConfigService);
    const clients = yield* Effect.service(ApiClientService);

    const stored = yield* config.readConfig();
    const envTokenActive = yield* config.hasEnvToken();
    if (stored.token === undefined) {
      if (options.json) {
        return yield* Effect.fail(new NotLoggedInError());
      }

      yield* humanLog("info", "Not logged in; starting browser login", options);
      return yield* loginForSync();
    }

    const authenticatedConfig: AuthenticatedCliConfig = { ...stored, token: stored.token };
    const client = yield* clients.make({
      baseUrl: authenticatedConfig.apiUrl,
      token: authenticatedConfig.token,
    });
    const validated = yield* validateCurrentLogin(client, {
      ...options,
      retry: options.loginCheckRetry ?? ME_RETRY_POLICY,
      showSpinner: options.showStoredLoginSpinner === true,
      successMessage: options.storedLoginSuccessMessage,
    });

    if (validated._tag === "valid") {
      return {
        authSource: "stored" as const,
        client,
        config: authenticatedConfig,
        user: validated.user,
      };
    }

    if (validated._tag === "failed") {
      return yield* Effect.fail(
        new SyncAuthValidationError({ attempts: validated.attempts, cause: validated.cause }),
      );
    }

    if (options.json || envTokenActive) {
      return yield* Effect.fail(new NotLoggedInError());
    }

    yield* config.clearToken();
    yield* humanLog("info", "Stored token is no longer valid; starting browser login", options);
    return yield* loginForSync();
  });
}

function loginForSync() {
  return Effect.gen(function* () {
    const clients = yield* Effect.service(ApiClientService);

    const login = yield* browserLoginEffect({ json: false });
    const token = login.config.token;
    const client = yield* clients.make({ baseUrl: login.config.apiUrl, token });

    return {
      authSource: "login" as const,
      client,
      config: { ...login.config, token },
      user: login.user,
    };
  });
}

function formatSyncUsd(value: number): string {
  return value >= 100 ? usd0.format(value) : usd2.format(value);
}

function formatInteger(value: number): string {
  return integer.format(value);
}

function formatCount(value: number, noun: string): string {
  return `${formatInteger(value)} ${noun}${value === 1 ? "" : "s"}`;
}

export {
  describeSyncSourcesFailure,
  failedSyncSources,
  formatSyncUsd,
  InvalidSinceError,
  openProfileIfAvailable,
  renderSyncSuccess,
  renderSyncSourceResult,
  renderSyncTable,
  resolveSyncAuth,
  sourcesWithoutLogs,
  syncSourceIssue,
  syncStatusForSources,
  syncCommand,
  syncEffect,
  syncJsonPayload,
  syncProgram,
  SyncAuthValidationError,
  SyncPushError,
  SyncSourcesFailedError,
  UnknownSourceError,
  uploadUsageReports,
};

export type {
  LoginCheckFailure,
  ResolveSyncAuthOptions,
  SyncSkipReason,
  SyncAuth,
  SyncOptions,
  SyncResult,
  SyncProgramRuntime,
  SyncSourceIssue,
  SyncSourceLimits,
  SyncSourceResult,
  SyncSourceSummary,
  SyncSourceTimings,
  SyncStatus,
  UploadRetryPolicy,
};
