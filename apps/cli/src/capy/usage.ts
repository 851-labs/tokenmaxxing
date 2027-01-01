import { Data, Effect, Schema } from "effect";

import { isDateKey } from "@tokenmaxxing/api-contract";

import type { CcusageDailyReport } from "../ccusage/schema";

/**
 * Capy keeps usage on its servers instead of in local agent logs, so this
 * source reads `GET /usage/series` from the Capy API and turns its daily
 * per-item rows into the same daily report shape ccusage emits for the local
 * agents. Only `llm` items are kept: machine time, images and review credits
 * are not model token usage.
 */

const CAPY_API_URL = "https://api.capy.ai/api/v1";
const CAPY_REQUEST_TIMEOUT_MS = 30_000;
const CAPY_SERIES_LIMIT = "1000";
const CAPY_MAX_PAGES = 200;
const CAPY_WINDOW_DAYS = 365;

type CapyEnv = Record<string, string | undefined>;

type CapyRunErrorCode =
  | "capy_api_key_missing"
  | "capy_unauthorized"
  | "capy_forbidden"
  | "capy_request_failed"
  | "capy_invalid_response";

class CapyRunError extends Data.TaggedError("CapyRunError")<{
  readonly cause?: unknown;
  readonly code: CapyRunErrorCode;
  readonly detail?: string | undefined;
}> {
  override get message() {
    switch (this.code) {
      case "capy_api_key_missing":
        return "CAPY_API_KEY is not set";
      case "capy_unauthorized":
        return "Capy rejected the API key";
      case "capy_forbidden":
        return "Capy denied access to usage";
      case "capy_invalid_response":
        return "Capy returned an invalid usage response";
      case "capy_request_failed":
        return "Capy usage request failed";
    }
  }
}

const CapyNumber = Schema.Union([Schema.Number, Schema.String]);

const CapyReferenceDollars = Schema.Struct({
  byok: Schema.optional(CapyNumber),
  connectedSubscription: Schema.optional(CapyNumber),
});

type CapyReferenceDollars = typeof CapyReferenceDollars.Type;

const CapyTokenTotals = Schema.Struct({
  cacheReadTokens: Schema.optional(CapyNumber),
  cacheWriteTokens: Schema.optional(CapyNumber),
  inputTokens: Schema.optional(CapyNumber),
  outputTokens: Schema.optional(CapyNumber),
});

type CapyTokenTotals = typeof CapyTokenTotals.Type;

const CapyDimensions = Schema.Struct({
  itemId: Schema.optional(Schema.NullOr(Schema.String)),
  itemType: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.NullOr(Schema.String)),
});

const CapySeriesItem = Schema.Struct({
  dimensions: CapyDimensions,
  llmDollars: Schema.optional(CapyNumber),
  referenceDollars: Schema.optional(Schema.NullOr(CapyReferenceDollars)),
  start: Schema.String,
  tokens: Schema.optional(Schema.NullOr(CapyTokenTotals)),
});

type CapySeriesItem = typeof CapySeriesItem.Type;

const CapySeriesPage = Schema.Struct({
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
  items: Schema.Array(CapySeriesItem),
});

type CapySeriesPage = typeof CapySeriesPage.Type;

const decodeCapySeriesPage = Schema.decodeUnknownEffect(CapySeriesPage);

interface CapyModelTotals {
  cacheCreationTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

interface CapyUsageWindow {
  from: string;
  to: string;
}

interface RunCapyDailyReportOptions {
  env?: CapyEnv | undefined;
  fetch?: typeof fetch | undefined;
  now?: (() => Date) | undefined;
  since?: string | undefined;
}

/**
 * Capy's `inputTokens` includes cache reads and writes, while tokenmaxxing's
 * inputTokens is the uncached remainder (the cache columns count separately).
 * Cost is API-equivalent model spend: Capy-billed LLM usage plus the reference
 * prices for subscription and BYOK usage. Capy's standalone token fee and
 * machine/image charges are not model token cost.
 */
function capyDailyReport(items: readonly CapySeriesItem[]): CcusageDailyReport {
  const days = new Map<string, Map<string, CapyModelTotals>>();

  for (const item of items) {
    if (item.dimensions.itemType !== "llm") {
      continue;
    }

    const model = (item.dimensions.model ?? item.dimensions.itemId ?? "").trim();
    const date = item.start.slice(0, 10);
    if (model === "" || !isDateKey(date)) {
      continue;
    }

    const tokens = item.tokens ?? {};
    const input = tokenCount(tokens.inputTokens);
    const output = tokenCount(tokens.outputTokens);
    const cacheRead = tokenCount(tokens.cacheReadTokens);
    const cacheCreation = tokenCount(tokens.cacheWriteTokens);
    const inputTokens = Math.max(input - cacheRead - cacheCreation, 0);
    const totalTokens = inputTokens + output + cacheRead + cacheCreation;
    const costUsd =
      money(item.llmDollars) +
      money(item.referenceDollars?.connectedSubscription) +
      money(item.referenceDollars?.byok);

    let models = days.get(date);
    if (models === undefined) {
      models = new Map();
      days.set(date, models);
    }
    const existing = models.get(model);
    if (existing === undefined) {
      models.set(model, {
        cacheCreationTokens: cacheCreation,
        cacheReadTokens: cacheRead,
        costUsd,
        inputTokens,
        outputTokens: output,
        totalTokens,
      });
      continue;
    }

    existing.cacheCreationTokens += cacheCreation;
    existing.cacheReadTokens += cacheRead;
    existing.costUsd += costUsd;
    existing.inputTokens += inputTokens;
    existing.outputTokens += output;
    existing.totalTokens += totalTokens;
  }

  const daily = [...days.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, models]) => {
      const modelBreakdowns = [...models.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([modelName, totals]) => ({
          cacheCreationTokens: totals.cacheCreationTokens,
          cacheReadTokens: totals.cacheReadTokens,
          cost: totals.costUsd,
          inputTokens: totals.inputTokens,
          modelName,
          outputTokens: totals.outputTokens,
        }));

      return {
        date,
        modelBreakdowns,
        totalCost: modelBreakdowns.reduce((sum, breakdown) => sum + breakdown.cost, 0),
        totalTokens: [...models.values()].reduce((sum, totals) => sum + totals.totalTokens, 0),
      };
    });

  return { daily };
}

function runCapyDailyReport(
  options: RunCapyDailyReportOptions = {},
): Effect.Effect<CcusageDailyReport, CapyRunError> {
  return Effect.gen(function* () {
    const env = options.env ?? process.env;
    const apiKey = capyApiKey(env);
    if (apiKey === undefined) {
      return yield* Effect.fail(new CapyRunError({ code: "capy_api_key_missing" }));
    }

    const now = (options.now ?? (() => new Date()))();
    const window = capyUsageWindow(options.since, now);
    if (window === null) {
      return { daily: [] };
    }

    const fetcher = options.fetch ?? fetch;
    const items: CapySeriesItem[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | null = null;

    for (let page = 0; page < CAPY_MAX_PAGES; page += 1) {
      const url = yield* Effect.try({
        try: () => capyUsageUrl(env, window, cursor),
        catch: (cause) =>
          new CapyRunError({
            cause,
            code: "capy_request_failed",
            detail: "CAPY_API_URL is not a valid URL",
          }),
      });
      const response = yield* fetchCapyResponse(url, apiKey, fetcher);
      if (!response.ok) {
        return yield* Effect.fail(httpError(response));
      }

      const payload = yield* parseCapyJson(response.text);
      const decoded = yield* decodeCapySeriesPage(payload).pipe(
        Effect.mapError((cause) => new CapyRunError({ cause, code: "capy_invalid_response" })),
      );
      items.push(...decoded.items);

      const nextCursor = decoded.cursor ?? null;
      if (nextCursor === null) {
        return capyDailyReport(items);
      }
      if (seenCursors.has(nextCursor)) {
        return yield* Effect.fail(
          new CapyRunError({ code: "capy_invalid_response", detail: "pagination cursor repeated" }),
        );
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    return yield* Effect.fail(
      new CapyRunError({ code: "capy_invalid_response", detail: "too many usage pages" }),
    );
  });
}

function capyApiKey(env: CapyEnv = process.env): string | undefined {
  return nonEmpty(env["CAPY_API_KEY"]);
}

function capyUsageCommand(options: { since?: string | undefined } = {}): string[] {
  return [
    "capy",
    "usage",
    "series",
    "--granularity",
    "day",
    "--group-by",
    "item",
    ...(options.since === undefined ? [] : ["--since", options.since]),
  ];
}

function capyUsageWindow(since: string | undefined, now: Date): CapyUsageWindow | null {
  const toMs = now.getTime();
  const earliestMs = toMs - CAPY_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const sinceMs =
    since === undefined ? earliestMs : Math.max(Date.parse(`${since}T00:00:00.000Z`), earliestMs);
  if (!Number.isFinite(sinceMs) || sinceMs >= toMs) {
    return null;
  }

  return { from: new Date(sinceMs).toISOString(), to: now.toISOString() };
}

function capyUsageUrl(env: CapyEnv, window: CapyUsageWindow, cursor: string | null): URL {
  const url = new URL(`${capyApiBaseUrl(env)}/usage/series`);
  url.searchParams.set("granularity", "day");
  url.searchParams.set("groupBy", "item");
  url.searchParams.set("from", window.from);
  url.searchParams.set("to", window.to);
  url.searchParams.set("limit", CAPY_SERIES_LIMIT);
  const userId = nonEmpty(env["CAPY_USER_ID"]);
  if (userId !== undefined) {
    for (const id of userId.split(",")) {
      const trimmed = id.trim();
      if (trimmed !== "") {
        url.searchParams.append("userIds", trimmed);
      }
    }
  }
  if (cursor !== null) {
    url.searchParams.set("cursor", cursor);
  }

  return url;
}

function capyApiBaseUrl(env: CapyEnv): string {
  return (nonEmpty(env["CAPY_API_URL"]) ?? CAPY_API_URL).replace(/\/+$/u, "");
}

interface CapyHttpResponse {
  ok: boolean;
  status: number;
  text: string;
}

function fetchCapyResponse(
  url: URL,
  apiKey: string,
  fetcher: typeof fetch,
): Effect.Effect<CapyHttpResponse, CapyRunError> {
  return Effect.tryPromise({
    try: async () => {
      const response = await fetcher(url, {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(CAPY_REQUEST_TIMEOUT_MS),
      });
      return {
        ok: response.ok,
        status: response.status,
        text: await response.text(),
      };
    },
    catch: (cause) =>
      new CapyRunError({
        cause,
        code: "capy_request_failed",
        detail: requestFailureDetail(cause),
      }),
  });
}

function parseCapyJson(text: string): Effect.Effect<unknown, CapyRunError> {
  return Effect.try({
    try: () => JSON.parse(text) as unknown,
    catch: (cause) =>
      new CapyRunError({ cause, code: "capy_invalid_response", detail: "response was not JSON" }),
  });
}

function httpError(response: CapyHttpResponse): CapyRunError {
  if (response.status === 401) {
    return new CapyRunError({ code: "capy_unauthorized" });
  }
  if (response.status === 403) {
    return new CapyRunError({ code: "capy_forbidden" });
  }

  const tag = responseErrorTag(response.text);
  return new CapyRunError({
    code: "capy_request_failed",
    detail: tag === undefined ? `HTTP ${response.status}` : `HTTP ${response.status} (${tag})`,
  });
}

function responseErrorTag(text: string): string | undefined {
  try {
    const body = JSON.parse(text) as { _tag?: unknown };
    return typeof body._tag === "string" ? body._tag : undefined;
  } catch {
    return undefined;
  }
}

function requestFailureDetail(cause: unknown): string {
  if (cause instanceof Error) {
    if (cause.name === "TimeoutError" || cause.name === "AbortError") {
      return "request timed out";
    }
    return cause.message;
  }

  return String(cause);
}

function tokenCount(value: unknown): number {
  return Math.min(Math.trunc(nonNegativeNumber(value)), Number.MAX_SAFE_INTEGER);
}

function money(value: unknown): number {
  return nonNegativeNumber(value);
}

function nonNegativeNumber(value: unknown): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

export {
  CapyRunError,
  capyApiKey,
  capyDailyReport,
  capyUsageCommand,
  capyUsageWindow,
  runCapyDailyReport,
};

export type { CapyEnv, CapyRunErrorCode, CapySeriesItem, RunCapyDailyReportOptions };
