import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Cause, Effect, Fiber, Layer, Option } from "effect";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { TestClock } from "effect/testing";
import { Unauthorized, UserId, type AuthUser } from "@tokenmaxxing/api-contract";
import { describe, expect, it } from "vite-plus/test";

import { ccusageDailyFixture } from "../../../api/src/testing/ccusage-fixtures";
import { SCHEDULED_ME_RETRY_POLICY } from "../api-failure";
import { CcusageRunError, stderrTail } from "../ccusage/runner";
import {
  ApiClientService,
  BrowserService,
  BrowserOpenError,
  ClockService,
  type CliConfig,
  ConfigService,
  ConsoleService,
  TerminalService,
  type TokenmaxxingApiClient,
} from "../services";
import { formatUrl } from "../output";
import { makeStubApiClient, type StubResponse } from "../testing/stub-api-client";
import { browserLoginEffect, NonInteractiveLoginError } from "./login";
import { NotLoggedInError } from "./whoami";
import {
  describeSyncSourcesFailure,
  formatSyncUsd,
  InvalidSinceError,
  openProfileIfAvailable,
  renderSyncSourceResult,
  renderSyncSuccess,
  renderSyncTable,
  resolveSyncAuth,
  syncJsonPayload,
  syncProgram,
  syncStatusForSources,
  SyncAuthValidationError,
  SyncPushError,
  SyncSourcesFailedError,
  sourcesWithoutLogs,
  syncSourceIssue,
  type SyncAuth,
  type SyncSourceIssue,
  uploadUsageReports,
} from "./sync";

interface TestLayerOptions {
  browserOpenError?: BrowserOpenError;
  canOpenExternalBrowser?: boolean;
  /** A real client (see makeStubApiClient) instead of the canned fake. */
  client?: Effect.Effect<TokenmaxxingApiClient>;
  envTokenActive?: boolean;
  initialConfig: CliConfig;
  interactive?: boolean;
  meError?: unknown;
}

interface TestState {
  browserUrls: string[];
  clearedTokens: number;
  errors: string[];
  logs: string[];
  madeClients: Array<{ baseUrl: string; token?: string | undefined }>;
  pollPayloads: unknown[];
  startPayloads: unknown[];
  writtenTokens: string[];
}

const user: AuthUser = {
  avatarUrl: null,
  id: UserId.make("user_123"),
  login: "alex",
  name: null,
};

const invalidSessionIssue: SyncSourceIssue = {
  code: "invalid_report",
  message: "ccusage returned an invalid session report",
  report: "session",
};

function ccusageFailure(
  code: "command_failed" | "command_timed_out" | "invalid_report",
  report: "daily" | "session",
  source: string,
) {
  return new CcusageRunError({ cause: new Error(code), code, report, source });
}

function makeTestLayer(options: TestLayerOptions) {
  let currentConfig = options.initialConfig;
  const state: TestState = {
    browserUrls: [],
    clearedTokens: 0,
    errors: [],
    logs: [],
    madeClients: [],
    pollPayloads: [],
    startPayloads: [],
    writtenTokens: [],
  };

  const layer = Layer.mergeAll(
    Layer.succeed(ApiClientService)({
      make: (clientOptions) => {
        state.madeClients.push(clientOptions);
        if (options.client !== undefined) {
          return options.client;
        }

        return Effect.succeed({
          cliLogin: {
            poll: (request: { payload: unknown }) =>
              Effect.sync(() => {
                state.pollPayloads.push(request.payload);
                return { status: "complete" as const, token: "tmx_new", user };
              }),
            start: (request: { payload: unknown }) =>
              Effect.sync(() => {
                state.startPayloads.push(request.payload);
                return {
                  code: "ABC123",
                  deviceCode: "device-secret",
                  expiresAt: "2026-06-13T20:00:00.000Z",
                  intervalSeconds: 0,
                  userCode: "ABC123",
                  verificationUri: "https://tokenmaxxing.example/login/cli?code=ABC123",
                };
              }),
          },
          me: {
            me: () =>
              options.meError === undefined
                ? Effect.succeed({ user })
                : options.meError === "never"
                  ? Effect.never
                  : Effect.fail(options.meError),
          },
          usage: {
            ingest: () =>
              Effect.succeed({
                received: 0,
                syncedAt: "2026-06-15T00:00:00.000Z",
                upserted: 0,
              }),
            sync: () => Effect.succeed({ upserted: 0 }),
          },
        } as unknown as TokenmaxxingApiClient);
      },
    }),
    Layer.succeed(BrowserService)({
      open: (url) => {
        state.browserUrls.push(url);
        return options.browserOpenError === undefined
          ? Effect.succeed(undefined)
          : Effect.fail(options.browserOpenError);
      },
    }),
    Layer.succeed(ClockService)({
      sleep: () => Effect.succeed(undefined),
    }),
    Layer.succeed(ConfigService)({
      clearToken: () =>
        Effect.sync(() => {
          const token = currentConfig.token;
          const { token: _token, ...nextConfig } = currentConfig;
          currentConfig = nextConfig;
          state.clearedTokens += 1;

          return {
            config: nextConfig,
            token,
            tokenCleared: token !== undefined,
          };
        }),
      ensureDeviceId: () => Effect.succeed(currentConfig.deviceId ?? "device_123"),
      hasEnvToken: () => Effect.succeed(options.envTokenActive ?? false),
      readConfig: () => Effect.succeed(currentConfig),
      writeToken: (token) =>
        Effect.sync(() => {
          currentConfig = { ...currentConfig, token };
          state.writtenTokens.push(token);

          return currentConfig;
        }),
    }),
    Layer.succeed(ConsoleService)({
      error: (message?: unknown) => {
        state.errors.push(String(message));
      },
      log: (message?: unknown) => {
        state.logs.push(String(message));
      },
    }),
    Layer.succeed(TerminalService)({
      canOpenExternalBrowser: Effect.succeed(options.canOpenExternalBrowser ?? true),
      isInteractive: Effect.succeed(options.interactive ?? true),
    }),
  );

  return { layer, state };
}

function unauthorizedError() {
  return new Unauthorized({});
}

function makeConsoleLayer() {
  const state = {
    errors: [] as string[],
    logs: [] as string[],
    sleeps: [] as number[],
  };
  const layer = Layer.mergeAll(
    Layer.succeed(ConsoleService)({
      error: (message?: unknown) => {
        state.errors.push(String(message));
      },
      log: (message?: unknown) => {
        state.logs.push(String(message));
      },
    }),
    Layer.succeed(ClockService)({
      sleep: (ms) =>
        Effect.sync(() => {
          state.sleeps.push(ms);
        }),
    }),
  );

  return { layer, state };
}

interface TestUsageIngestRequest {
  payload: {
    device: {
      arch?: string;
      name: string;
      platform: NodeJS.Platform;
      version?: string;
    };
    reports: unknown[];
    sourceStats?: { sessionCount: number; source: string }[];
  };
}

type TestUsageIngest = (
  request: TestUsageIngestRequest,
) => Effect.Effect<{ received: number; syncedAt: string; upserted: number }, unknown>;

function makeUploadAuth(ingest: TestUsageIngest): SyncAuth {
  return {
    authSource: "stored",
    client: {
      usage: {
        ingest,
      },
    } as unknown as TokenmaxxingApiClient,
    config: {
      apiUrl: "https://api.tokenmaxxing.example",
      token: "tmx_test",
      wwwUrl: "https://tokenmaxxing.example",
    },
    user,
  };
}

describe("formatSyncUsd", () => {
  it("matches the site USD formatting for small and large values", () => {
    expect(formatSyncUsd(99.5)).toBe("$99.50");
    expect(formatSyncUsd(100)).toBe("$100");
    expect(formatSyncUsd(2_609.77)).toBe("$2,610");
    expect(formatSyncUsd(11_802.15)).toBe("$11,802");
  });
});

describe("renderSyncTable", () => {
  it("renders a readable source summary table without colors when NO_COLOR is set", () => {
    const table = renderSyncTable(
      [
        {
          source: "claude",
          status: "synced",
          summary: { days: 17, models: 7, rows: 42, sessions: 17, spendUsd: 2_672 },
        },
        {
          source: "opencode",
          status: "synced",
          summary: {
            days: 85,
            models: 9,
            rows: 1_234,
            sessions: null,
            spendUsd: 1_699,
          },
        },
        { reason: "no_data", source: "gemini", status: "skipped", summary: null },
      ],
      { env: { NO_COLOR: "" } },
    );

    expect(table).not.toContain("\x1b");
    expect(table.split("\n").map((line) => line.trim().split(/\s{2,}/))).toEqual([
      ["Agent", "Status", "Days", "Sessions", "Models", "Spend"],
      ["claude", "synced", "17", "17", "7", "$2,672"],
      ["opencode", "synced", "85", "-", "9", "$1,699"],
      ["gemini", "skipped", "-", "-", "-", "-"],
    ]);
  });

  it("colors synced and skipped statuses when colors are enabled", () => {
    const table = renderSyncTable(
      [
        {
          source: "claude",
          status: "synced",
          summary: { days: 17, models: 7, rows: 42, sessions: 17, spendUsd: 2_672 },
        },
        { reason: "no_data", source: "gemini", status: "skipped", summary: null },
      ],
      { env: {} },
    );

    expect(table).toContain("\x1b[32msynced");
    expect(table).toContain("\x1b[33mskipped");
  });

  it("distinguishes partial and failed sources", () => {
    const table = renderSyncTable(
      [
        {
          issue: invalidSessionIssue,
          source: "codex",
          status: "partial",
          summary: { days: 3, models: 2, rows: 6, sessions: null, spendUsd: 12.34 },
        },
        {
          issue: {
            code: "command_failed",
            message: "ccusage command failed",
            report: "daily",
          },
          source: "gemini",
          status: "failed",
          summary: null,
        },
      ],
      { env: { NO_COLOR: "" } },
    );

    expect(table.split("\n").map((line) => line.trim().split(/\s{2,}/))).toEqual([
      ["Agent", "Status", "Days", "Sessions", "Models", "Spend"],
      ["codex", "partial", "3", "-", "2", "$12.34"],
      ["gemini", "failed", "-", "-", "-", "-"],
    ]);
  });
});

describe("renderSyncSourceResult", () => {
  it("renders a concise synced row for interactive sync output", () => {
    expect(
      renderSyncSourceResult({
        source: "claude",
        status: "synced",
        summary: { days: 17, models: 7, rows: 42, sessions: 54, spendUsd: 2_672 },
      }),
    ).toBe("claude synced - 17 days - 54 sessions - 7 models - $2,672");
  });

  it("handles unknown session counts without a dangling placeholder", () => {
    expect(
      renderSyncSourceResult({
        source: "opencode",
        status: "synced",
        summary: { days: 85, models: 9, rows: 123, sessions: null, spendUsd: 1_699 },
      }),
    ).toBe("opencode synced - 85 days - sessions unknown - 9 models - $1,699");
  });

  it("renders skipped sources as a single status row", () => {
    expect(
      renderSyncSourceResult({
        reason: "no_data",
        source: "gemini",
        status: "skipped",
        summary: null,
      }),
    ).toBe("gemini skipped (no data)");
  });

  it("renders partial and failed sources with concise reasons", () => {
    expect(
      renderSyncSourceResult({
        issue: invalidSessionIssue,
        source: "codex",
        status: "partial",
        summary: { days: 3, models: 2, rows: 6, sessions: null, spendUsd: 12.34 },
      }),
    ).toBe(
      "codex partially synced - 3 days - sessions unknown - 2 models - $12.34 - sessions unavailable: ccusage returned an invalid session report",
    );
    expect(
      renderSyncSourceResult({
        issue: {
          code: "command_failed",
          message: "ccusage command failed",
          report: "daily",
        },
        source: "gemini",
        status: "failed",
        summary: null,
      }),
    ).toBe("gemini failed - ccusage command failed");
  });
});

describe("sync source outcomes", () => {
  it("derives ok, partial, and error aggregate statuses", () => {
    const skipped = {
      reason: "no_data" as const,
      source: "gemini" as const,
      status: "skipped" as const,
      summary: null,
    };
    const failed = {
      issue: {
        code: "command_failed" as const,
        message: "ccusage command failed",
        report: "daily" as const,
      },
      source: "codex" as const,
      status: "failed" as const,
      summary: null,
    };

    expect(syncStatusForSources([skipped], 0)).toBe("ok");
    expect(syncStatusForSources([failed, skipped], 0)).toBe("error");
    expect(syncStatusForSources([failed], 2)).toBe("partial");
  });

  it("adds stable source outcomes to JSON without removing the legacy sources map", () => {
    const sourceResults = [
      {
        issue: {
          code: "command_failed" as const,
          message: "ccusage command failed",
          report: "daily" as const,
        },
        source: "codex" as const,
        status: "failed" as const,
        summary: null,
      },
    ];

    expect(
      syncJsonPayload({
        dryRun: true,
        rows: 0,
        sourceResults,
        sources: { codex: null },
        status: "error",
      }),
    ).toEqual({
      dryRun: true,
      rows: 0,
      sourceResults,
      sources: { codex: null },
      status: "error",
    });
  });

  it("continues with successful sources after a daily report failure", async () => {
    const { layer } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
      interactive: false,
    });
    const result = await Effect.runPromise(
      syncProgram(
        { dryRun: true, json: true, sources: "claude,codex" },
        {
          runDailyReport: (source) =>
            source.source === "codex"
              ? Effect.fail(ccusageFailure("command_failed", "daily", source.source))
              : Effect.succeed({ daily: [{ date: "2026-07-22", totalTokens: 10 }] }),
          runSessionReport: () => Effect.succeed({ sessions: [] }),
        },
      ).pipe(Effect.provide(layer)),
    );

    expect(result.status).toBe("partial");
    expect(result.rows).toBe(1);
    expect(result.sourceResults.map(({ source, status }) => ({ source, status }))).toEqual([
      { source: "claude", status: "synced" },
      { source: "codex", status: "failed" },
    ]);
  });

  it("syncs Capy from its API without a ccusage session report", async () => {
    const { layer } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
      interactive: false,
    });
    const result = await Effect.runPromise(
      syncProgram(
        { dryRun: true, json: true, sources: "capy" },
        {
          env: { CAPY_API_KEY: "capy_test" },
          runCapyReport: () =>
            Effect.succeed({
              daily: [
                {
                  date: "2026-07-22",
                  modelBreakdowns: [
                    {
                      cacheCreationTokens: 100,
                      cacheReadTokens: 300,
                      cost: 1.25,
                      inputTokens: 600,
                      modelName: "anthropic/claude-opus-5-5",
                      outputTokens: 200,
                    },
                  ],
                  totalCost: 1.25,
                  totalTokens: 1200,
                },
              ],
            }),
        },
      ).pipe(Effect.provide(layer)),
    );

    expect(result.status).toBe("ok");
    expect(result.rows).toBe(1);
    expect(result.sources.capy).toEqual({
      days: 1,
      models: 1,
      rows: 1,
      sessions: null,
      spendUsd: 1.25,
    });
  });

  it("reports a missing Capy key when Capy is requested explicitly", async () => {
    const { layer } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
      interactive: false,
    });
    const result = await Effect.runPromise(
      syncProgram({ dryRun: true, json: true, sources: "capy" }, { env: {} }).pipe(
        Effect.provide(layer),
      ),
    );

    expect(result.status).toBe("error");
    expect(result.sourceResults).toEqual([
      {
        issue: {
          code: "capy_api_key_missing",
          message: "CAPY_API_KEY is not set",
          report: "daily",
        },
        source: "capy",
        status: "failed",
        summary: null,
      },
    ]);
  });

  describe("source limits", () => {
    const { layer } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
      interactive: false,
    });
    const day = { daily: [{ date: "2026-07-22", totalTokens: 10 }] };

    it("skips the remaining sources after a ccusage timeout", async () => {
      const ran: string[] = [];
      const result = await Effect.runPromise(
        syncProgram(
          {
            dryRun: true,
            json: true,
            sourceLimits: { stopAfterTimeout: true },
            sourcePlans: { gemini: { mode: "skip", reason: "unchanged" } },
            sources: "claude,codex,opencode,gemini,pi",
          },
          {
            runDailyReport: (source) =>
              Effect.suspend(() => {
                ran.push(source.source);
                return source.source === "codex"
                  ? Effect.fail(ccusageFailure("command_timed_out", "daily", source.source))
                  : Effect.succeed(day);
              }),
            runSessionReport: () => Effect.succeed({ sessions: [] }),
          },
        ).pipe(Effect.provide(layer)),
      );

      expect(ran).toEqual(["claude", "codex"]);
      expect(result.status).toBe("partial");
      expect(
        result.sourceResults.map((r) => [r.source, r.status, "reason" in r ? r.reason : null]),
      ).toEqual([
        ["claude", "synced", null],
        ["codex", "failed", null],
        ["opencode", "skipped", "runner_timed_out"],
        // A plan's own skip keeps its reason.
        ["gemini", "skipped", "unchanged"],
        ["pi", "skipped", "runner_timed_out"],
      ]);
      expect(result.timings?.opencode).toBeUndefined();
    });

    it("also stops after a session report times out", async () => {
      const ran: string[] = [];
      const result = await Effect.runPromise(
        syncProgram(
          {
            dryRun: true,
            json: true,
            sourceLimits: { stopAfterTimeout: true },
            sources: "claude,codex",
          },
          {
            runDailyReport: (source) =>
              Effect.sync(() => {
                ran.push(source.source);
                return day;
              }),
            runSessionReport: (source) =>
              Effect.fail(ccusageFailure("command_timed_out", "session", source.source)),
          },
        ).pipe(Effect.provide(layer)),
      );

      expect(ran).toEqual(["claude"]);
      expect(result.sourceResults.map(({ source, status }) => [source, status])).toEqual([
        ["claude", "partial"],
        ["codex", "skipped"],
      ]);
    });

    it("keeps going after a timeout without the limit (foreground sync)", async () => {
      const result = await Effect.runPromise(
        syncProgram(
          { dryRun: true, json: true, sources: "claude,codex" },
          {
            runDailyReport: (source) =>
              source.source === "claude"
                ? Effect.fail(ccusageFailure("command_timed_out", "daily", source.source))
                : Effect.succeed(day),
            runSessionReport: () => Effect.succeed({ sessions: [] }),
          },
        ).pipe(Effect.provide(layer)),
      );

      expect(result.sourceResults.map(({ source, status }) => [source, status])).toEqual([
        ["claude", "failed"],
        ["codex", "synced"],
      ]);
    });

    it("starts no source after the run's deadline", async () => {
      let now = 1_000;
      const ran: string[] = [];
      const result = await Effect.runPromise(
        syncProgram(
          {
            dryRun: true,
            json: true,
            sourceLimits: { deadlineAt: 5_000 },
            sources: "claude,codex,opencode",
          },
          {
            now: () => now,
            runDailyReport: (source) =>
              Effect.sync(() => {
                ran.push(source.source);
                now += 4_000;
                return day;
              }),
            runSessionReport: () => Effect.succeed({ sessions: [] }),
          },
        ).pipe(Effect.provide(layer)),
      );

      expect(ran).toEqual(["claude"]);
      expect(result.status).toBe("ok");
      expect(result.sourceResults.slice(1)).toEqual([
        { reason: "run_deadline", source: "codex", status: "skipped", summary: null },
        { reason: "run_deadline", source: "opencode", status: "skipped", summary: null },
      ]);
    });

    it("renders the limits' skip reasons", () => {
      expect(
        renderSyncSourceResult({
          reason: "runner_timed_out",
          source: "codex",
          status: "skipped",
          summary: null,
        }),
      ).toBe("codex skipped (stopped after a ccusage timeout)");
      expect(
        renderSyncSourceResult({
          reason: "run_deadline",
          source: "codex",
          status: "skipped",
          summary: null,
        }),
      ).toBe("codex skipped (run time limit reached)");
      expect(
        renderSyncSourceResult({
          reason: "not_configured",
          source: "capy",
          status: "skipped",
          summary: null,
        }),
      ).toBe("capy skipped (not configured)");
    });
  });

  it("uploads daily reports plus aggregate session counts without session payloads", async () => {
    const { layer } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
      interactive: false,
    });
    let uploadPayload: TestUsageIngestRequest["payload"] | undefined;
    const auth = makeUploadAuth((request) =>
      Effect.sync(() => {
        uploadPayload = request.payload;
        return { received: 1, syncedAt: "2026-07-22T00:00:00.000Z", upserted: 1 };
      }),
    );

    const result = await Effect.runPromise(
      syncProgram(
        { auth, dryRun: false, json: true, sources: "codex" },
        {
          runDailyReport: () =>
            Effect.succeed({ daily: [{ date: "2026-07-22", totalTokens: 10 }] }),
          runSessionReport: () =>
            Effect.succeed({
              sessions: [
                {
                  projectPath: "/Users/alex/secret-client",
                  sessionId: "-Users-alex-secret-client",
                },
              ],
            }),
        },
      ).pipe(Effect.provide(layer)),
    );

    expect(result).toMatchObject({ status: "ok", upserted: 1 });
    expect(uploadPayload).toMatchObject({
      reports: [
        {
          payload: { daily: [{ date: "2026-07-22", totalTokens: 10 }] },
          reportKind: "daily",
          source: "codex",
        },
      ],
      sourceStats: [{ sessionCount: 1, source: "codex" }],
    });
    expect(JSON.stringify(uploadPayload)).not.toContain("secret-client");
    expect(uploadPayload?.reports).toHaveLength(1);
  });

  it("keeps daily rows when the session report fails", async () => {
    const { layer } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
      interactive: false,
    });
    let uploadPayload: TestUsageIngestRequest["payload"] | undefined;
    const auth = makeUploadAuth((request) =>
      Effect.sync(() => {
        uploadPayload = request.payload;
        return { received: 1, syncedAt: "2026-07-22T00:00:00.000Z", upserted: 1 };
      }),
    );
    const result = await Effect.runPromise(
      syncProgram(
        { auth, dryRun: false, json: true, sources: "codex" },
        {
          runDailyReport: () =>
            Effect.succeed({ daily: [{ date: "2026-07-22", totalTokens: 10 }] }),
          runSessionReport: (source) =>
            Effect.fail(ccusageFailure("invalid_report", "session", source.source)),
        },
      ).pipe(Effect.provide(layer)),
    );

    expect(result.status).toBe("partial");
    expect(result.rows).toBe(1);
    expect(result.sourceResults[0]).toMatchObject({
      issue: { code: "invalid_report", report: "session" },
      status: "partial",
      summary: { sessions: null },
    });
    expect(uploadPayload?.reports).toHaveLength(1);
    expect(uploadPayload).not.toHaveProperty("sourceStats");
  });

  it("does not overwrite lifetime session counts during a bounded sync", async () => {
    const { layer } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
      interactive: false,
    });
    let uploadPayload: TestUsageIngestRequest["payload"] | undefined;
    const auth = makeUploadAuth((request) =>
      Effect.sync(() => {
        uploadPayload = request.payload;
        return { received: 1, syncedAt: "2026-07-22T00:00:00.000Z", upserted: 1 };
      }),
    );

    await Effect.runPromise(
      syncProgram(
        {
          auth,
          dryRun: false,
          json: true,
          since: "2026-07-20",
          sources: "codex",
        },
        {
          runDailyReport: () =>
            Effect.succeed({ daily: [{ date: "2026-07-22", totalTokens: 10 }] }),
          runSessionReport: () => Effect.succeed({ sessions: [{}, {}] }),
        },
      ).pipe(Effect.provide(layer)),
    );

    expect(uploadPayload?.reports).toHaveLength(1);
    expect(uploadPayload).not.toHaveProperty("sourceStats");
  });

  it("follows scheduled source plans without re-running skipped or reused reports", async () => {
    const { layer } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
      interactive: false,
    });
    let uploadPayload: TestUsageIngestRequest["payload"] | undefined;
    const auth = makeUploadAuth((request) =>
      Effect.sync(() => {
        uploadPayload = request.payload;
        return { received: 1, syncedAt: "2026-07-22T00:00:00.000Z", upserted: 1 };
      }),
    );
    const dailyRuns: Array<{ since: string | undefined; source: string }> = [];

    const result = await Effect.runPromise(
      syncProgram(
        {
          auth,
          dryRun: false,
          json: true,
          since: "2026-07-22",
          sourcePlans: {
            claude: { mode: "skip", reason: "unchanged" },
            codex: { knownSessions: 7, mode: "run", sessions: "reuse", since: "2026-07-20" },
          },
          sources: "claude,codex",
        },
        {
          runDailyReport: (source, options) =>
            Effect.sync(() => {
              dailyRuns.push({ since: options?.since, source: source.source });
              return { daily: [{ date: "2026-07-22", totalTokens: 10 }] };
            }),
          runSessionReport: () => Effect.die("session report should not run"),
        },
      ).pipe(Effect.provide(layer)),
    );

    expect(dailyRuns).toEqual([{ since: "2026-07-20", source: "codex" }]);
    expect(result.status).toBe("ok");
    expect(result.sourceResults).toEqual([
      { reason: "unchanged", source: "claude", status: "skipped", summary: null },
      {
        source: "codex",
        status: "synced",
        summary: { days: 1, models: 1, rows: 1, sessions: 7, spendUsd: 0 },
      },
    ]);
    expect(result.timings?.claude).toBeUndefined();
    expect(result.timings?.codex).toEqual({ dailyMs: expect.any(Number) });
    expect(uploadPayload?.reports).toMatchObject([
      {
        command: [
          "ccusage@^20.1.3",
          "codex",
          "daily",
          "--json",
          "--breakdown",
          "--mode",
          "calculate",
          "--since",
          "20260720",
        ],
      },
    ]);
    // A reused count is display-only; the server keeps the count it has.
    expect(uploadPayload).not.toHaveProperty("sourceStats");
  });

  it("uploads a full-history session count from a full run with a bounded daily window", async () => {
    const { layer } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
      interactive: false,
    });
    let uploadPayload: TestUsageIngestRequest["payload"] | undefined;
    const auth = makeUploadAuth((request) =>
      Effect.sync(() => {
        uploadPayload = request.payload;
        return { received: 1, syncedAt: "2026-07-22T00:00:00.000Z", upserted: 1 };
      }),
    );
    const sessionSince: Array<string | undefined> = [];

    const result = await Effect.runPromise(
      syncProgram(
        {
          auth,
          dryRun: false,
          json: true,
          since: "2026-07-02",
          sourcePlans: {
            codex: { knownSessions: 1, mode: "run", sessions: "full", since: "2026-07-02" },
          },
          sources: "codex",
        },
        {
          runDailyReport: () =>
            Effect.succeed({ daily: [{ date: "2026-07-22", totalTokens: 10 }] }),
          runSessionReport: (_source, options) =>
            Effect.sync(() => {
              sessionSince.push(options?.since);
              return { sessions: [{}, {}, {}] };
            }),
        },
      ).pipe(Effect.provide(layer)),
    );

    expect(sessionSince).toEqual([undefined]);
    expect(result.timings?.codex).toEqual({
      dailyMs: expect.any(Number),
      sessionMs: expect.any(Number),
    });
    expect(uploadPayload?.sourceStats).toEqual([{ sessionCount: 3, source: "codex" }]);
  });

  it.each(["2026-13-01", "2025-02-29", "yesterday", "2026-1-1", "20260101"])(
    "rejects --since %s before running ccusage",
    async (since) => {
      const { layer } = makeTestLayer({
        initialConfig: {
          apiUrl: "https://api.tokenmaxxing.example",
          wwwUrl: "https://tokenmaxxing.example",
        },
        interactive: false,
      });
      const exit = await Effect.runPromiseExit(
        syncProgram(
          { dryRun: true, json: true, since },
          {
            runDailyReport: () => Effect.die("ccusage should not run"),
            runSessionReport: () => Effect.die("ccusage should not run"),
          },
        ).pipe(Effect.provide(layer)),
      );

      const error = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
      expect(Option.getOrUndefined(error)).toBeInstanceOf(InvalidSinceError);
      expect(Option.getOrUndefined(error)?.message).toBe(
        `error: invalid --since date: ${since}\nhint: use a calendar date in YYYY-MM-DD format, e.g. --since 2026-01-31`,
      );
    },
  );

  it("syncs Oh My Pi as its own source through the pi subcommand", async () => {
    const { layer } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
      interactive: false,
    });
    let uploadPayload: TestUsageIngestRequest["payload"] | undefined;
    const auth = makeUploadAuth((request) =>
      Effect.sync(() => {
        uploadPayload = request.payload;
        return { received: 1, syncedAt: "2026-09-12T00:00:00.000Z", upserted: 1 };
      }),
    );
    const ompReport = ccusageDailyFixture("omp");
    const piReport = {
      daily: [
        {
          date: "2026-09-10",
          modelBreakdowns: [
            {
              cacheCreationTokens: 0,
              cacheReadTokens: 0,
              cost: 0.5,
              inputTokens: 77_777,
              modelName: "[pi] gemini-3.1-pro",
              outputTokens: 1_111,
            },
          ],
          totalCost: 0.5,
          totalTokens: 78_888,
        },
      ],
    };
    const runs: Array<{ source: string; subcommand: string }> = [];

    const result = await Effect.runPromise(
      syncProgram(
        { auth, dryRun: false, json: true, sources: "pi,omp" },
        {
          runDailyReport: (source) =>
            Effect.sync(() => {
              runs.push({ source: source.source, subcommand: source.subcommand });
              return source.source === "omp" ? ompReport : piReport;
            }),
          runSessionReport: (source) =>
            Effect.succeed({ sessions: source.source === "omp" ? [{}, {}, {}] : [{}] }),
        },
      ).pipe(Effect.provide(layer)),
    );

    expect(runs).toEqual([
      { source: "pi", subcommand: "pi" },
      { source: "omp", subcommand: "pi" },
    ]);
    expect(result.sourceResults).toEqual([
      {
        source: "pi",
        status: "synced",
        summary: { days: 1, models: 1, rows: 1, sessions: 1, spendUsd: 0.5 },
      },
      {
        source: "omp",
        status: "synced",
        summary: { days: 2, models: 3, rows: 4, sessions: 3, spendUsd: expect.closeTo(0.1123, 10) },
      },
    ]);
    // OMP's session paths stay out of the uploaded command.
    const command = [
      "ccusage@^20.1.3",
      "pi",
      "daily",
      "--json",
      "--breakdown",
      "--mode",
      "calculate",
    ];
    expect(uploadPayload?.reports).toMatchObject([
      { command, source: "pi" },
      { command, payload: ompReport, source: "omp" },
    ]);
    expect(uploadPayload?.sourceStats).toEqual([
      { sessionCount: 1, source: "pi" },
      { sessionCount: 3, source: "omp" },
    ]);
  });

  it("treats a valid empty daily report as no data", async () => {
    const { layer } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
      interactive: false,
    });
    const result = await Effect.runPromise(
      syncProgram(
        { dryRun: true, json: true, sources: "codex" },
        {
          runDailyReport: () => Effect.succeed({ daily: [] }),
          runSessionReport: () => Effect.die("session report should not run"),
        },
      ).pipe(Effect.provide(layer)),
    );

    expect(result.status).toBe("ok");
    expect(result.sourceResults).toEqual([
      { reason: "no_data", source: "codex", status: "skipped", summary: null },
    ]);
  });
});

describe("uploadUsageReports", () => {
  it("shows upload progress while pushing usage", async () => {
    const { layer, state } = makeConsoleLayer();
    const payloads: unknown[] = [];
    const auth = makeUploadAuth((request) =>
      Effect.sync(() => {
        payloads.push(request.payload);

        return {
          received: 1,
          syncedAt: "2026-06-15T00:00:00.000Z",
          upserted: 1,
        };
      }),
    );

    const result = await Effect.runPromise(
      uploadUsageReports({
        auth,
        device: { name: "Mac.local", platform: "darwin" },
        options: { json: false },
        rawReports: [],
        sourceStats: [{ sessionCount: 42, source: "codex" }],
      }).pipe(Effect.provide(layer)),
    );

    expect(result.upserted).toBe(1);
    expect(payloads).toEqual([
      {
        device: { name: "Mac.local", platform: "darwin" },
        reports: [],
        sourceStats: [{ sessionCount: 42, source: "codex" }],
      },
    ]);
    expect(state.logs).toEqual(["Uploading usage", "Usage uploaded"]);
    expect(state.errors).toEqual([]);
  });

  it("marks the upload row as failed when ingest fails", async () => {
    const { layer, state } = makeConsoleLayer();
    let calls = 0;
    const auth = makeUploadAuth(() => {
      calls += 1;
      return Effect.fail(new Error("network unavailable"));
    });

    const exit = await Effect.runPromiseExit(
      uploadUsageReports({
        auth,
        device: { name: "Mac.local", platform: "darwin" },
        options: { json: false },
        rawReports: [],
      }).pipe(Effect.provide(layer)),
    );

    expect(exit._tag).toBe("Failure");
    const error = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
    expect(Option.isSome(error)).toBe(true);
    if (Option.isNone(error)) {
      throw new Error("expected a typed failure");
    }
    expect(error.value).toBeInstanceOf(SyncPushError);
    expect(calls).toBe(1);
    expect(state.logs).toEqual(["Uploading usage"]);
    expect(state.errors).toEqual(["Failed uploading usage"]);
    expect(state.sleeps).toEqual([]);
  });

  // FAIL-4: a server that accepted the connection and never answered left a
  // foreground sync on "Uploading usage" forever.
  it("times out a foreground upload the server never answers", async () => {
    const { layer, state } = makeConsoleLayer();
    const auth = makeUploadAuth(() => Effect.never);

    const exit = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          Effect.exit(
            uploadUsageReports({
              auth,
              device: { name: "Mac.local", platform: "darwin" },
              options: { json: false },
              rawReports: [],
            }),
          ),
        );
        yield* TestClock.adjust("60 seconds");
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(Layer.merge(layer, TestClock.layer()))),
    );

    const error = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
    expect(Option.getOrUndefined(error)).toBeInstanceOf(SyncPushError);
    expect((Option.getOrUndefined(error) as SyncPushError).message).toBe(
      "error: failed to push usage to tokenmaxxing; the tokenmaxxing API did not answer within 60 s\nhint: check your network, then try again",
    );
    expect(state.errors).toEqual(["Failed uploading usage"]);
  });

  it("says when to retry a rate-limited upload", async () => {
    const { layer } = makeConsoleLayer();
    const client = await Effect.runPromise(
      makeStubApiClient({
        "POST /usage/ingest": {
          body: { _tag: "RateLimited", message: "slow down" },
          headers: { "retry-after": "60" },
          status: 429,
        },
      }),
    );

    const exit = await Effect.runPromiseExit(
      uploadUsageReports({
        auth: { ...makeUploadAuth(() => Effect.never), client },
        device: { name: "Mac.local", platform: "darwin" },
        options: { json: false },
        rawReports: [],
      }).pipe(Effect.provide(layer)),
    );

    const error = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
    expect((Option.getOrUndefined(error) as SyncPushError).message).toBe(
      "error: failed to push usage to tokenmaxxing; the tokenmaxxing API is rate limiting requests\nhint: try again in 60 s",
    );
  });

  it("retries uploads when an upload policy is provided", async () => {
    const { layer, state } = makeConsoleLayer();
    let calls = 0;
    const auth = makeUploadAuth(() => {
      calls += 1;
      if (calls < 3) {
        return Effect.fail(new Error(`network unavailable ${calls}`));
      }

      return Effect.succeed({
        received: 1,
        syncedAt: "2026-06-15T00:00:00.000Z",
        upserted: 7,
      });
    });

    const result = await Effect.runPromise(
      uploadUsageReports({
        auth,
        device: { name: "Mac.local", platform: "darwin" },
        options: { json: false, silent: true },
        rawReports: [],
        uploadPolicy: {
          attempts: 3,
          backoffMs: [100, 400],
          jitterRatio: 0,
          timeoutMs: 1_000,
        },
      }).pipe(Effect.provide(layer)),
    );

    expect(result.upserted).toBe(7);
    expect(calls).toBe(3);
    expect(state.sleeps).toEqual([100, 400]);
    expect(state.logs).toEqual([]);
    expect(state.errors).toEqual([]);
  });

  describe("scheduled retries after a 429", () => {
    const policy = { attempts: 3, backoffMs: [1_000, 4_000], jitterRatio: 0, timeoutMs: 1_000 };
    const rateLimited = (retryAfter: string) => ({
      body: { _tag: "RateLimited", message: "slow down" },
      headers: { "retry-after": retryAfter },
      status: 429,
    });
    const accepted = {
      body: { received: 1, syncedAt: "2026-06-15T00:00:00.000Z", upserted: 3 },
      status: 200,
    };

    async function upload(responses: Parameters<typeof makeStubApiClient>[0]) {
      const { layer, state } = makeConsoleLayer();
      const requests: string[] = [];
      const client = await Effect.runPromise(makeStubApiClient(responses, requests));
      const exit = await Effect.runPromiseExit(
        uploadUsageReports({
          auth: { ...makeUploadAuth(() => Effect.never), client },
          device: { name: "Mac.local", platform: "darwin" },
          options: { json: true },
          rawReports: [],
          uploadPolicy: policy,
        }).pipe(Effect.provide(layer)),
      );
      return { exit, requests, sleeps: state.sleeps };
    }

    it("waits the Retry-After instead of the shorter backoff", async () => {
      const result = await upload({
        "POST /usage/ingest": [rateLimited("30"), accepted],
      });

      expect(result.exit._tag).toBe("Success");
      expect(result.sleeps).toEqual([30_000]);
      expect(result.requests).toHaveLength(2);
    });

    it("stops retrying when the Retry-After is longer than a run should wait", async () => {
      const result = await upload({ "POST /usage/ingest": rateLimited("3600") });

      expect(result.exit._tag).toBe("Failure");
      expect(result.sleeps).toEqual([]);
      expect(result.requests).toHaveLength(1);
    });
  });

  it("does not write upload progress for json or silent output", async () => {
    const { layer, state } = makeConsoleLayer();
    const auth = makeUploadAuth(() =>
      Effect.succeed({
        received: 1,
        syncedAt: "2026-06-15T00:00:00.000Z",
        upserted: 1,
      }),
    );

    await Effect.runPromise(
      uploadUsageReports({
        auth,
        device: { name: "Mac.local", platform: "darwin" },
        options: { json: true },
        rawReports: [],
      }).pipe(Effect.provide(layer)),
    );
    await Effect.runPromise(
      uploadUsageReports({
        auth,
        device: { name: "Mac.local", platform: "darwin" },
        options: { json: false, silent: true },
        rawReports: [],
      }).pipe(Effect.provide(layer)),
    );

    expect(state.logs).toEqual([]);
    expect(state.errors).toEqual([]);
  });
});

describe("SyncSourcesFailedError", () => {
  const issue = (code: SyncSourceIssue["code"], message: string): SyncSourceIssue => ({
    code,
    message,
    report: "daily",
  });

  it("names the missing runner when neither bun nor npx exists", () => {
    const notFound = issue("command_not_found", "ccusage command not found");
    const failures = [
      { issue: notFound, source: "claude" as const },
      { issue: notFound, source: "codex" as const },
    ];

    expect(new SyncSourcesFailedError({ failures, platform: "linux" }).message).toBe(
      "error: no usage synced; could not run ccusage for claude, codex: neither bun nor npx is on PATH\nhint: install Bun (https://bun.sh) or Node.js (https://nodejs.org), then run tokenmaxxing sync again",
    );
    // Windows runs npm's npx.cmd shim.
    expect(
      describeSyncSourcesFailure({ failures, platform: "win32", withoutLogs: ["codex"] }).lines,
    ).toEqual([
      "no usage synced; could not run ccusage for claude and 1 agent without logs: neither bun nor npx.cmd is on PATH",
    ]);
    // Next to other reasons, it still says what was missing.
    expect(
      describeSyncSourcesFailure({
        failures: [
          { issue: notFound, source: "claude" },
          { issue: issue("command_failed", "ccusage command failed"), source: "codex" },
        ],
        platform: "win32",
      }).lines,
    ).toEqual([
      "no usage synced; ccusage failed for claude, codex",
      "claude: ccusage command not found (neither bun nor npx.cmd is on PATH)",
      "codex: ccusage command failed",
    ]);
  });

  it("lists each distinct reason with the sources it hit", () => {
    expect(
      new SyncSourcesFailedError({
        failures: [
          { issue: issue("command_timed_out", "ccusage command timed out"), source: "claude" },
          { issue: issue("command_failed", "ccusage command failed"), source: "codex" },
          { issue: issue("command_timed_out", "ccusage command timed out"), source: "gemini" },
        ],
      }).message,
    ).toBe(
      [
        "error: no usage synced; ccusage failed for claude, codex, gemini",
        "claude, gemini: ccusage command timed out",
        "codex: ccusage command failed",
        "hint: check that ccusage runs for these agents, then run tokenmaxxing sync again",
      ].join("\n"),
    );
  });

  it("explains Capy failures and mixes them with ccusage failures", () => {
    expect(
      new SyncSourcesFailedError({
        failures: [
          {
            issue: issue("capy_api_key_missing", "CAPY_API_KEY is not set"),
            source: "capy",
          },
        ],
      }).message,
    ).toBe(
      [
        "error: no usage synced; capy failed for capy",
        "capy: CAPY_API_KEY is not set",
        "hint: create a Capy API key under Settings → API, set CAPY_API_KEY, then run tokenmaxxing sync again",
      ].join("\n"),
    );

    expect(
      new SyncSourcesFailedError({
        failures: [
          { issue: issue("command_failed", "ccusage command failed"), source: "claude" },
          { issue: issue("capy_unauthorized", "Capy rejected the API key"), source: "capy" },
        ],
      }).message,
    ).toBe(
      [
        "error: no usage synced; ccusage failed for claude and capy failed for capy",
        "claude: ccusage command failed",
        "capy: Capy rejected the API key",
        "hint: check that ccusage runs for this agent, then run tokenmaxxing sync again",
      ].join("\n"),
    );
  });

  // A broken ccusage (node missing) fails all 18 agents; naming them all
  // buried the two that have usage.
  it("names only the agents with logs and counts the rest", () => {
    const failed = issue("command_failed", "ccusage command failed");
    const failures = (["claude", "codex", "gemini", "amp"] as const).map((source) => ({
      issue: { ...failed, detail: "sh: exec: node: not found" },
      source,
    }));

    expect(new SyncSourcesFailedError({ failures, withoutLogs: ["gemini", "amp"] }).message).toBe(
      [
        "error: no usage synced; ccusage failed for claude, codex and 2 agents without logs",
        "claude, codex and 2 agents without logs: ccusage command failed: sh: exec: node: not found",
        "hint: check that ccusage runs for these agents, then run tokenmaxxing sync again",
      ].join("\n"),
    );
    expect(
      new SyncSourcesFailedError({ failures: failures.slice(2), withoutLogs: ["gemini", "amp"] })
        .message,
    ).toContain("error: no usage synced; ccusage failed for 2 agents without logs\n");
    expect(
      new SyncSourcesFailedError({ failures: failures.slice(0, 3), withoutLogs: ["gemini"] })
        .message,
    ).toContain("ccusage failed for claude, codex and 1 agent without logs\n");
  });

  // 0.7.5 reported stderr's last line: an installed version after asdf's message, and the
  // middle of dyld's `Reason: tried: …` instead of the library it could not load.
  it("reports the stderr line that says why, not the last one", () => {
    const failed = (source: "claude" | "codex", stderr: string) => ({
      issue: syncSourceIssue(
        new CcusageRunError({
          cause: Object.assign(new Error("bun exited with code 126"), { code: 126, signal: null }),
          code: "command_failed",
          report: "daily",
          runner: "bun",
          source,
          stderr: stderrTail(stderr),
        }),
      ),
      source,
    });

    expect(
      describeSyncSourcesFailure({
        failures: [
          failed(
            "claude",
            "No preset version installed for command node\nPlease install a version by running one of the following:\n\nasdf install nodejs 22.21.0\n\nor add one of the following versions in your config file at /Users/alex/.tool-versions\nnodejs 26.3.0",
          ),
          failed(
            "codex",
            `dyld[48213]: Library not loaded: /usr/local/opt/simdutf/lib/libsimdutf.26.dylib\n  Referenced from: <6B4A2D1E> /usr/local/Cellar/node/24.9.0/bin/node\n  Reason: tried: ${"'/usr/local/opt/simdutf/lib/libsimdutf.26.dylib' (no such file), ".repeat(8)}`,
          ),
        ],
      }).lines,
    ).toEqual([
      "no usage synced; ccusage failed for claude, codex",
      "claude: ccusage command failed: No preset version installed for command node",
      "codex: ccusage command failed: dyld[48213]: Library not loaded: /usr/local/opt/simdutf/lib/libsimdutf.26.dylib",
    ]);
  });

  // 0.7.3 on Windows with only npm's bun.cmd: Bun refused to start it, nothing reached stderr,
  // and prod saw a bare "ccusage command failed" for every agent.
  it("says which runner failed and how when ccusage printed nothing", () => {
    const startFailure = (runner: string, startError: string) =>
      new CcusageRunError({
        cause: Object.assign(new Error("spawn failed"), { code: startError }),
        code: "command_failed",
        report: "daily",
        runner,
        source: "claude",
        startError,
      });
    const npxExit = (stderr?: string) =>
      new CcusageRunError({
        cause: Object.assign(new Error("npx.cmd exited with code 1"), { code: 1, signal: null }),
        code: "command_failed",
        earlier: ["bun.cmd could not be started (EINVAL)"],
        report: "daily",
        runner: "npx.cmd",
        source: "codex",
        stderr,
      });

    expect(syncSourceIssue(startFailure("bun.cmd", "ERR_INVALID_ARG_VALUE"))).toEqual({
      code: "command_failed",
      detail: "bun.cmd could not be started (ERR_INVALID_ARG_VALUE)",
      message: "ccusage command failed",
      report: "daily",
    });
    expect(
      describeSyncSourcesFailure({
        failures: [
          { issue: syncSourceIssue(startFailure("bun.exe", "EACCES")), source: "claude" },
          { issue: syncSourceIssue(npxExit()), source: "codex" },
        ],
      }).lines,
    ).toEqual([
      "no usage synced; ccusage failed for claude, codex",
      "claude: ccusage command failed: bun.exe could not be started (EACCES)",
      "codex: ccusage command failed: npx.cmd exited with code 1; tried first: bun.cmd could not be started (EINVAL)",
    ]);
    // stderr, when there is any, still says it best.
    expect(syncSourceIssue(npxExit("npm error code E404")).detail).toBe("npm error code E404");
  });

  it("tells agents with logs from those without", async () => {
    const home = await mkdtemp(join(tmpdir(), "tokenmaxxing-without-logs-"));
    try {
      await mkdir(join(home, ".claude", "projects", "app"), { recursive: true });
      await writeFile(join(home, ".claude", "projects", "app", "session.jsonl"), "{}\n");

      await expect(
        Effect.runPromise(
          sourcesWithoutLogs(["claude", "codex", "gemini"], { cwd: home, env: {}, home }),
        ),
      ).resolves.toEqual(["codex", "gemini"]);
    } finally {
      await rm(home, { force: true, recursive: true });
    }
  });
});

describe("renderSyncSuccess", () => {
  it("renders a concise success message with a highlighted profile link", () => {
    const output = renderSyncSuccess("https://tokenmaxxing.example/alex", { env: {} });

    expect(output).toBe(
      "\x1b[32mSync complete\x1b[0m\nProfile: \x1b[36;4mhttps://tokenmaxxing.example/alex\x1b[0m",
    );
  });

  it("respects NO_COLOR", () => {
    expect(renderSyncSuccess("https://tokenmaxxing.example/alex", { env: { NO_COLOR: "" } })).toBe(
      "Sync complete\nProfile: https://tokenmaxxing.example/alex",
    );
  });
});

describe("resolveSyncAuth", () => {
  it("keeps --json machine-readable by failing without browser login when no token exists", async () => {
    const { layer, state } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
    });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: true }).pipe(Effect.provide(layer)),
    );

    expect(exit._tag).toBe("Failure");
    expect(state.browserUrls).toEqual([]);
    expect(state.writtenTokens).toEqual([]);
  });

  it("starts browser login and returns fresh auth for human sync when no token exists", async () => {
    const originalNoColor = process.env.NO_COLOR;
    delete process.env.NO_COLOR;
    const { layer, state } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
    });

    try {
      const exit = await Effect.runPromiseExit(
        resolveSyncAuth({ json: false }).pipe(Effect.provide(layer)),
      );

      expect(exit._tag).toBe("Success");
      if (exit._tag !== "Success") {
        throw new Error("expected resolveSyncAuth to succeed");
      }

      const auth = exit.value;
      expect(auth.config.token).toBe("tmx_new");
      expect(auth.user.login).toBe("alex");
      expect(state.browserUrls).toEqual(["https://tokenmaxxing.example/login/cli?code=ABC123"]);
      expect(state.writtenTokens).toEqual(["tmx_new"]);
      expect(state.startPayloads).toEqual([expect.objectContaining({ flow: "device_code" })]);
      // Poll presents the secret deviceCode, never the user code from the URL.
      expect(state.pollPayloads).toEqual([{ deviceCode: "device-secret" }]);
      expect(state.madeClients).toEqual([
        { baseUrl: "https://api.tokenmaxxing.example" },
        { baseUrl: "https://api.tokenmaxxing.example", token: "tmx_new" },
      ]);
      expect(state.logs).toContain("Not logged in; starting browser login");
      expect(state.logs).toContain("Creating login code");
      expect(state.logs).toContain("Code: ABC123");
      expect(state.logs).toContain(
        "Opening \x1b[36;4mhttps://tokenmaxxing.example/login/cli?code=ABC123\x1b[0m",
      );
      expect(state.logs).toContain(
        "Opened \x1b[36;4mhttps://tokenmaxxing.example/login/cli?code=ABC123\x1b[0m",
      );
    } finally {
      if (originalNoColor === undefined) {
        delete process.env.NO_COLOR;
      } else {
        process.env.NO_COLOR = originalNoColor;
      }
    }
  });

  it("skips external browser launch in interactive headless shells and completes manual login", async () => {
    const { layer, state } = makeTestLayer({
      canOpenExternalBrowser: false,
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
    });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: false }).pipe(Effect.provide(layer)),
    );

    expect(exit._tag).toBe("Success");
    expect(state.browserUrls).toEqual([]);
    expect(state.logs).toContain(
      `Open ${formatUrl("https://tokenmaxxing.example/login/cli?code=ABC123")} in your browser to continue`,
    );
    expect(state.errors).toEqual([]);
    expect(state.writtenTokens).toEqual(["tmx_new"]);
  });

  it("continues human login when automatic browser launch fails", async () => {
    const { layer, state } = makeTestLayer({
      browserOpenError: new BrowserOpenError({ cause: "xdg-open missing" }),
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
    });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: false }).pipe(Effect.provide(layer)),
    );

    expect(exit._tag).toBe("Success");
    expect(state.browserUrls).toEqual(["https://tokenmaxxing.example/login/cli?code=ABC123"]);
    expect(state.errors).toContain("Could not open browser");
    expect(state.logs).toContain(
      `Open ${formatUrl("https://tokenmaxxing.example/login/cli?code=ABC123")} in your browser to continue`,
    );
    expect(state.writtenTokens).toEqual(["tmx_new"]);
  });

  it("clears a revoked stored token and restarts browser login for human sync", async () => {
    const { layer, state } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        token: "tmx_old",
        wwwUrl: "https://tokenmaxxing.example",
      },
      meError: unauthorizedError(),
    });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: false }).pipe(Effect.provide(layer)),
    );

    expect(exit._tag).toBe("Success");
    if (exit._tag !== "Success") {
      throw new Error("expected resolveSyncAuth to succeed");
    }

    const auth = exit.value;
    expect(auth.config.token).toBe("tmx_new");
    expect(state.clearedTokens).toBe(1);
    expect(state.browserUrls).toEqual(["https://tokenmaxxing.example/login/cli?code=ABC123"]);
    expect(state.madeClients).toEqual([
      { baseUrl: "https://api.tokenmaxxing.example", token: "tmx_old" },
      { baseUrl: "https://api.tokenmaxxing.example" },
      { baseUrl: "https://api.tokenmaxxing.example", token: "tmx_new" },
    ]);
  });

  it("does not replace an unauthorized env token", async () => {
    const { layer, state } = makeTestLayer({
      envTokenActive: true,
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        token: "tmx_env",
        wwwUrl: "https://tokenmaxxing.example",
      },
      meError: unauthorizedError(),
    });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: false }).pipe(Effect.provide(layer)),
    );

    expect(exit._tag).toBe("Failure");
    expect(state.browserUrls).toEqual([]);
    expect(state.clearedTokens).toBe(0);
    expect(state.writtenTokens).toEqual([]);
  });

  it("keeps stored tokens when validation fails for network or server reasons", async () => {
    const { layer, state } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        token: "tmx_old",
        wwwUrl: "https://tokenmaxxing.example",
      },
      meError: new Error("network unavailable"),
    });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: false }).pipe(Effect.provide(layer)),
    );

    expect(exit._tag).toBe("Failure");
    if (exit._tag !== "Failure") {
      throw new Error("expected resolveSyncAuth to fail");
    }

    expect(state.browserUrls).toEqual([]);
    expect(state.clearedTokens).toBe(0);
    expect(state.writtenTokens).toEqual([]);
    expect(state.madeClients).toEqual([
      { baseUrl: "https://api.tokenmaxxing.example", token: "tmx_old" },
    ]);
    const error = Cause.findErrorOption(exit.cause);
    expect(Option.isSome(error)).toBe(true);
    if (Option.isNone(error)) {
      throw new Error("expected a typed failure");
    }

    expect(error.value).toBeInstanceOf(SyncAuthValidationError);
  });

  it("can show a loading spinner while validating a stored login", async () => {
    const originalNoColor = process.env.NO_COLOR;
    process.env.NO_COLOR = "";
    const { layer, state } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        token: "tmx_old",
        wwwUrl: "https://tokenmaxxing.example",
      },
    });

    try {
      const exit = await Effect.runPromiseExit(
        resolveSyncAuth({ json: false, showStoredLoginSpinner: true }).pipe(Effect.provide(layer)),
      );

      expect(exit._tag).toBe("Success");
      expect(state.logs).toEqual(["Checking current login", "Validated current login"]);
    } finally {
      if (originalNoColor === undefined) {
        delete process.env.NO_COLOR;
      } else {
        process.env.NO_COLOR = originalNoColor;
      }
    }
  });

  it("can replace stored-login validation spinner with a custom success message", async () => {
    const originalNoColor = process.env.NO_COLOR;
    process.env.NO_COLOR = "";
    const { layer, state } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        token: "tmx_old",
        wwwUrl: "https://tokenmaxxing.example",
      },
    });

    try {
      const exit = await Effect.runPromiseExit(
        resolveSyncAuth({
          json: false,
          showStoredLoginSpinner: true,
          storedLoginSuccessMessage: (authenticatedUser) =>
            `Logged in as ${authenticatedUser.login}`,
        }).pipe(Effect.provide(layer)),
      );

      expect(exit._tag).toBe("Success");
      expect(state.logs).toEqual(["Checking current login", "Logged in as alex"]);
    } finally {
      if (originalNoColor === undefined) {
        delete process.env.NO_COLOR;
      } else {
        process.env.NO_COLOR = originalNoColor;
      }
    }
  });
});

describe("resolveSyncAuth token clearing", () => {
  const unauthorizedBody = { _tag: "Unauthorized", message: "Sign in required." };
  const storedConfig: CliConfig = {
    apiUrl: "https://api.tokenmaxxing.example",
    token: "tmx_old",
    wwwUrl: "https://tokenmaxxing.example",
  };

  it("clears the stored token on a 401 tagged Unauthorized", async () => {
    const { layer, state } = makeTestLayer({
      client: makeStubApiClient({
        "GET /me": { body: unauthorizedBody, status: 401 },
      }),
      initialConfig: storedConfig,
      interactive: false,
    });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: false }).pipe(Effect.provide(layer)),
    );

    // Cleared, then relogin stops here because the test terminal is not interactive.
    expect(state.clearedTokens).toBe(1);
    const error = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
    expect(Option.getOrUndefined(error)).toBeInstanceOf(NonInteractiveLoginError);
  });

  // The server can answer 401 for reasons other than a revoked token (a
  // proxy, or a failed token lookup), so only a decoded Unauthorized counts.
  it.each<[string, StubResponse]>([
    ["an untagged 401", { body: { error: "unauthorized" }, status: 401 }],
    [
      "an Unauthorized-tagged 401 without a message",
      { body: { _tag: "Unauthorized" }, status: 401 },
    ],
    ["an empty 401", { status: 401 }],
    ["a plain-text 401", { body: "Unauthorized", status: 401 }],
    ["a 500 with an Unauthorized body", { body: unauthorizedBody, status: 500 }],
    ["a 503", { status: 503 }],
  ])("keeps the stored token on %s", async (_label, response) => {
    const { layer, state } = makeTestLayer({
      client: makeStubApiClient({ "GET /me": response }),
      initialConfig: storedConfig,
    });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: false }).pipe(Effect.provide(layer)),
    );

    expect(state.clearedTokens).toBe(0);
    expect(state.browserUrls).toEqual([]);
    const error = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
    expect(Option.getOrUndefined(error)).toBeInstanceOf(SyncAuthValidationError);
  });

  it.each<[string, StubResponse, number]>([
    ["an empty 500", { status: 500 }, 500],
    ["an HTML 502", { body: "<html>Bad gateway</html>", status: 502 }, 502],
    [
      "a typed 503",
      { body: { _tag: "ServiceUnavailable", message: "Temporarily unavailable" }, status: 503 },
      503,
    ],
  ])("says a /me server error is not the network (%s)", async (_label, response, status) => {
    const requests: string[] = [];
    const { layer } = makeTestLayer({
      client: makeStubApiClient({ "GET /me": response }, requests),
      initialConfig: storedConfig,
    });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: false }).pipe(Effect.provide(layer)),
    );

    // Interactive: one quick retry.
    expect(requests).toEqual(["GET /me", "GET /me"]);
    const error = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
    expect(Option.getOrUndefined(error)?.message).toBe(
      `error: failed to validate stored login after 2 attempts; the tokenmaxxing API had a server error (HTTP ${status})\nhint: the problem is on the tokenmaxxing side; try again later`,
    );
  });

  it("says when to retry, not to log in again, when /me is rate limited", async () => {
    const { layer, state } = makeTestLayer({
      client: makeStubApiClient({
        "GET /me": {
          body: { _tag: "RateLimited", message: "slow down" },
          headers: { "retry-after": "60" },
          status: 429,
        },
      }),
      initialConfig: storedConfig,
    });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: false }).pipe(Effect.provide(layer)),
    );

    expect(state.clearedTokens).toBe(0);
    const error = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
    expect(Option.getOrUndefined(error)).toBeInstanceOf(SyncAuthValidationError);
    expect((Option.getOrUndefined(error) as SyncAuthValidationError).message).toBe(
      "error: failed to validate stored login; the tokenmaxxing API is rate limiting requests\nhint: try again in 60 s",
    );
  });

  it("times out a /me call the server never answers", async () => {
    const { layer, state } = makeTestLayer({ initialConfig: storedConfig, meError: "never" });

    const exit = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(Effect.exit(resolveSyncAuth({ json: false })));
        yield* TestClock.adjust("15 seconds");
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(Layer.merge(layer, TestClock.layer()))),
    );

    expect(state.clearedTokens).toBe(0);
    const error = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
    expect((Option.getOrUndefined(error) as SyncAuthValidationError).message).toBe(
      "error: failed to validate stored login; the tokenmaxxing API did not answer within 15 s\nhint: check your network, then try again",
    );
  });

  it("retries a scheduled /me on transient failures until it answers", async () => {
    const requests: string[] = [];
    const { layer } = makeTestLayer({
      client: makeStubApiClient(
        {
          "GET /me": [
            { status: 502 },
            { body: { _tag: "ServiceUnavailable", message: "later" }, status: 503 },
            { body: { user }, status: 200 },
          ],
        },
        requests,
      ),
      initialConfig: storedConfig,
    });

    const auth = await Effect.runPromise(
      resolveSyncAuth({ json: true, loginCheckRetry: SCHEDULED_ME_RETRY_POLICY }).pipe(
        Effect.provide(layer),
      ),
    );

    expect(auth.user.login).toBe("alex");
    expect(requests).toEqual(["GET /me", "GET /me", "GET /me"]);
  });

  it("never retries a decoded Unauthorized, even on a scheduled run", async () => {
    const requests: string[] = [];
    const { layer, state } = makeTestLayer({
      client: makeStubApiClient({ "GET /me": { body: unauthorizedBody, status: 401 } }, requests),
      initialConfig: storedConfig,
    });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: true, loginCheckRetry: SCHEDULED_ME_RETRY_POLICY }).pipe(
        Effect.provide(layer),
      ),
    );

    expect(requests).toEqual(["GET /me"]);
    expect(state.clearedTokens).toBe(0);
    const error = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
    expect(Option.getOrUndefined(error)).toBeInstanceOf(NotLoggedInError);
  });

  it("says what a failed login check ran into, in the message and in --json", async () => {
    const request = HttpClientRequest.get("https://api.tokenmaxxing.example/me");
    const offline = new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({
        cause: Object.assign(new TypeError("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }),
        request,
      }),
    });
    const { layer } = makeTestLayer({ initialConfig: storedConfig, meError: offline });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: true, loginCheckRetry: SCHEDULED_ME_RETRY_POLICY }).pipe(
        Effect.provide(layer),
      ),
    );

    const error = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : Option.none();
    const failure = Option.getOrUndefined(error) as SyncAuthValidationError;
    expect(failure).toBeInstanceOf(SyncAuthValidationError);
    expect(failure.message).toBe(
      "error: failed to validate stored login after 3 attempts; network unavailable (ENOTFOUND)\nhint: check your network and run tokenmaxxing sync again",
    );
    expect(failure.jsonFields).toEqual({
      loginCheck: { attempts: 3, code: "ENOTFOUND", kind: "network" },
    });
  });

  it("keeps the stored token for an error that only looks like Unauthorized", async () => {
    const { layer, state } = makeTestLayer({
      initialConfig: storedConfig,
      meError: { _tag: "Unauthorized" },
    });

    const exit = await Effect.runPromiseExit(
      resolveSyncAuth({ json: false }).pipe(Effect.provide(layer)),
    );

    expect(exit._tag).toBe("Failure");
    expect(state.clearedTokens).toBe(0);
  });
});

describe("browserLoginEffect", () => {
  it("keeps --json login from starting when external browser launch is unavailable", async () => {
    const { layer, state } = makeTestLayer({
      canOpenExternalBrowser: false,
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
    });

    const exit = await Effect.runPromiseExit(
      browserLoginEffect({ json: true }).pipe(Effect.provide(layer)),
    );

    expect(exit._tag).toBe("Failure");
    expect(state.browserUrls).toEqual([]);
    expect(state.madeClients).toEqual([]);
    expect(state.writtenTokens).toEqual([]);
  });
});

describe("openProfileIfAvailable", () => {
  it("opens the profile URL when an external browser is available", async () => {
    const { layer, state } = makeTestLayer({
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
    });

    await Effect.runPromise(
      openProfileIfAvailable("https://tokenmaxxing.example/alex").pipe(Effect.provide(layer)),
    );

    expect(state.browserUrls).toEqual(["https://tokenmaxxing.example/alex"]);
    expect(state.errors).toEqual([]);
    expect(state.logs).toEqual([
      "Opening profile",
      `Opened ${formatUrl("https://tokenmaxxing.example/alex")}`,
    ]);
  });

  it("skips profile opening when no external browser is available", async () => {
    const { layer, state } = makeTestLayer({
      canOpenExternalBrowser: false,
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
    });

    await Effect.runPromise(
      openProfileIfAvailable("https://tokenmaxxing.example/alex").pipe(Effect.provide(layer)),
    );

    expect(state.browserUrls).toEqual([]);
    expect(state.errors).toEqual([]);
    expect(state.logs).toEqual([]);
  });

  it("keeps sync successful when profile opening fails", async () => {
    const { layer, state } = makeTestLayer({
      browserOpenError: new BrowserOpenError({ cause: "xdg-open missing" }),
      initialConfig: {
        apiUrl: "https://api.tokenmaxxing.example",
        wwwUrl: "https://tokenmaxxing.example",
      },
    });

    await Effect.runPromise(
      openProfileIfAvailable("https://tokenmaxxing.example/alex").pipe(Effect.provide(layer)),
    );

    expect(state.browserUrls).toEqual(["https://tokenmaxxing.example/alex"]);
    expect(state.errors).toContain("Could not open profile");
    expect(state.logs).toContain(
      `Open ${formatUrl("https://tokenmaxxing.example/alex")} in your browser`,
    );
  });
});
