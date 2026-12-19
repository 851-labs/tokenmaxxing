import { createReadStream } from "node:fs";
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { Data, Effect } from "effect";

import type { CcusageDailyReport, CcusageDay, CcusageSessionReport } from "./schema";
import { type CcusageEnv, mythoscodeSessionDirs } from "./source-env";

/**
 * MythosCode stores Pi-format assistant turns as `type: "message"` records and
 * separate purpose-tagged side calls (`job-caption`, `job-widget`, …) as
 * `type: "model_usage"`. ccusage ignores the latter, so this native collector
 * sums both while reusing the daily report dialect the sync pipeline already
 * aggregates. MythosCode records no dollar cost, so every cost stays $0.
 */

interface MythoscodeCollectOptions {
  env?: CcusageEnv | undefined;
  home?: string | undefined;
  platform?: NodeJS.Platform | undefined;
  since?: string | undefined;
  timeZone?: string | undefined;
}

interface MythoscodeCollection {
  daily: CcusageDailyReport["daily"];
  sessionCount: number;
}

interface TokenRow {
  cacheCreationTokens: number;
  cacheReadTokens: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

interface DayBucket {
  date: string;
  models: Map<string, TokenRow>;
}

class MythoscodeRunError extends Data.TaggedError("MythoscodeRunError")<{
  readonly cause: unknown;
  readonly code: "collection_failed";
  readonly detail: string;
  readonly report: "daily" | "session";
  readonly source: "mythoscode";
}> {}

function collectMythoscodeUsage(
  options: MythoscodeCollectOptions,
  report: "daily" | "session",
): Effect.Effect<MythoscodeCollection, MythoscodeRunError> {
  return Effect.tryPromise({
    try: async () => collect(options),
    catch: (cause) =>
      new MythoscodeRunError({
        cause,
        code: "collection_failed",
        detail: mythoscodeCollectDiagnostic(cause),
        report,
        source: "mythoscode",
      }),
  });
}

function runMythoscodeDailyReport(
  options: MythoscodeCollectOptions = {},
): Effect.Effect<CcusageDailyReport, MythoscodeRunError> {
  return collectMythoscodeUsage(options, "daily").pipe(Effect.map(({ daily }) => ({ daily })));
}

function runMythoscodeSessionReport(
  options: MythoscodeCollectOptions = {},
): Effect.Effect<CcusageSessionReport, MythoscodeRunError> {
  return collectMythoscodeUsage(options, "session").pipe(
    Effect.map(({ sessionCount }) => ({
      // Only the count is uploaded; session ids stay on the device.
      sessions: Array.from({ length: sessionCount }, () => ({})),
    })),
  );
}

async function collect(options: MythoscodeCollectOptions): Promise<MythoscodeCollection> {
  const dirs = await mythoscodeSessionDirs(
    options.env ?? process.env,
    options.platform ?? process.platform,
    undefined,
    options.home,
  );
  const files: string[] = [];
  for (const dir of dirs) {
    await collectJsonlFiles(dir, files);
  }
  if (files.length === 0) {
    return { daily: [], sessionCount: 0 };
  }

  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dayFormatter = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone,
    year: "numeric",
  });
  const days = new Map<string, DayBucket>();
  const seenRecords = new Set<string>();
  let sessionCount = 0;

  for (const file of files) {
    let sessionBillable = false;
    const lines = createInterface({
      crlfDelay: Infinity,
      input: createReadStream(file, { encoding: "utf8" }),
    });
    for await (const line of lines) {
      if (line.trim() === "") {
        continue;
      }
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      const billable = readBillableRecord(record, seenRecords);
      if (billable === undefined) {
        continue;
      }
      const dayKey = dayFormatter.format(new Date(billable.timestamp));
      if (options.since !== undefined && dayKey < options.since) {
        continue;
      }

      sessionBillable = true;
      let day = days.get(dayKey);
      if (day === undefined) {
        day = { date: dayKey, models: new Map() };
        days.set(dayKey, day);
      }
      let row = day.models.get(billable.model);
      if (row === undefined) {
        row = {
          cacheCreationTokens: 0,
          cacheReadTokens: 0,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
        };
        day.models.set(billable.model, row);
      }
      row.inputTokens += billable.inputTokens;
      row.outputTokens += billable.outputTokens;
      row.cacheReadTokens += billable.cacheReadTokens;
      row.cacheCreationTokens += billable.cacheCreationTokens;
      row.totalTokens += billable.totalTokens;
    }
    if (sessionBillable) {
      sessionCount += 1;
    }
  }

  const daily = [...days.values()]
    .sort((left, right) => left.date.localeCompare(right.date))
    .map(toCcusageDay);
  return { daily, sessionCount };
}

interface BillableRecord {
  cacheCreationTokens: number;
  cacheReadTokens: number;
  inputTokens: number;
  model: string;
  outputTokens: number;
  timestamp: number;
  totalTokens: number;
}

function readBillableRecord(value: unknown, seenRecords: Set<string>): BillableRecord | undefined {
  const record = asRecord(value);
  if (record === undefined) {
    return undefined;
  }

  let kind: "message" | "model_usage";
  let usage: Record<string, unknown> | undefined;
  let model: unknown;
  let timestampValue: unknown;
  let fallbackTimestamp: unknown;

  if (record["type"] === "message") {
    const message = asRecord(record["message"]);
    if (
      message === undefined ||
      message["role"] !== "assistant" ||
      message["usage"] === undefined ||
      message["usage"] === null
    ) {
      return undefined;
    }
    kind = "message";
    usage = asRecord(message["usage"]);
    if (usage === undefined) {
      return undefined;
    }
    model = message["model"];
    timestampValue = message["timestamp"];
    fallbackTimestamp = record["timestamp"];
  } else if (record["type"] === "model_usage") {
    if (record["usage"] === undefined || record["usage"] === null) {
      return undefined;
    }
    kind = "model_usage";
    usage = asRecord(record["usage"]);
    if (usage === undefined) {
      return undefined;
    }
    model = record["model"];
    timestampValue = record["timestamp"];
    fallbackTimestamp = undefined;
  } else {
    return undefined;
  }

  const id = record["id"];
  if ((typeof id === "string" && id !== "") || (typeof id === "number" && Number.isFinite(id))) {
    const key = `${kind}:${String(id)}`;
    if (seenRecords.has(key)) {
      return undefined;
    }
    seenRecords.add(key);
  }

  const timestamp = readTimestamp(timestampValue, fallbackTimestamp);
  if (!Number.isFinite(timestamp) || !Number.isFinite(new Date(timestamp).getTime())) {
    return undefined;
  }
  if (typeof model !== "string" || model.trim() === "") {
    return undefined;
  }

  const inputTokens = toTokenCount(usage["input"]);
  const outputTokens = toTokenCount(usage["output"]);
  const cacheReadTokens = toTokenCount(usage["cacheRead"]);
  const cacheCreationTokens = toTokenCount(usage["cacheWrite"]);
  const reportedTotalTokens = toTokenCount(usage["totalTokens"]);
  if (
    inputTokens === null ||
    outputTokens === null ||
    cacheReadTokens === null ||
    cacheCreationTokens === null ||
    reportedTotalTokens === null
  ) {
    return undefined;
  }
  const summedTokens = inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens;
  const totalTokens = Math.max(reportedTotalTokens, summedTokens);
  if (totalTokens === 0) {
    return undefined;
  }

  return {
    cacheCreationTokens,
    cacheReadTokens,
    inputTokens,
    model,
    outputTokens,
    timestamp,
    totalTokens,
  };
}

function toCcusageDay(day: DayBucket): CcusageDay {
  const breakdowns = [...day.models.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([modelName, row]) => ({
      cacheCreationTokens: row.cacheCreationTokens,
      cacheReadTokens: row.cacheReadTokens,
      cost: 0,
      inputTokens: row.inputTokens,
      modelName,
      outputTokens: row.outputTokens,
    }));
  const sum = (pick: (row: TokenRow) => number) =>
    [...day.models.values()].reduce((total, row) => total + pick(row), 0);
  return {
    cacheCreationTokens: sum((row) => row.cacheCreationTokens),
    cacheReadTokens: sum((row) => row.cacheReadTokens),
    date: day.date,
    inputTokens: sum((row) => row.inputTokens),
    modelBreakdowns: breakdowns,
    modelsUsed: breakdowns.map((breakdown) => breakdown.modelName),
    outputTokens: sum((row) => row.outputTokens),
    totalCost: 0,
    totalTokens: sum((row) => row.totalTokens),
  };
}

async function collectJsonlFiles(dir: string, files: string[]): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return;
    }
    throw cause;
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectJsonlFiles(path, files);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".jsonl")) {
      files.push(path);
    }
  }
}

function readTimestamp(primary: unknown, fallback: unknown): number {
  const value = primary ?? fallback;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : Number.NaN;
  }
  return typeof value === "string" ? Date.parse(value) : Number.NaN;
}

function toTokenCount(value: unknown): number | null {
  if (value === undefined || value === null) {
    return 0;
  }
  const count = Number(value);
  if (!Number.isFinite(count) || count < 0 || count > Number.MAX_SAFE_INTEGER) {
    return null;
  }
  return Math.trunc(count);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function mythoscodeCollectDiagnostic(cause: unknown): string {
  const code = (cause as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code)
    ? `could not read MythosCode session logs (${code})`
    : "could not read MythosCode session logs";
}

export { MythoscodeRunError, runMythoscodeDailyReport, runMythoscodeSessionReport };

export type { MythoscodeCollectOptions };
