import { Context, Effect, Option, Schema } from "effect";

import { TokenDeviceUnbound, UsageDayInput } from "@tokenmaxxing/api-contract";
import type {
  CliIdentity,
  DeviceId,
  RawUsageReportInput,
  SourceUsageStatsInput,
  SyncUsageDayInput,
  SyncUsageResponse,
  UsageCheckInInput,
  UsageSource,
} from "@tokenmaxxing/api-contract";

import { sha256Hex } from "../auth/crypto";
import type { DatabaseError } from "../database";
import { latestUsageDateKey } from "../date-keys";
import {
  DEDUPED_VERSION,
  parseRawUsageReports,
  reportParserVersion,
  type CoveredUsageDay,
  type PersistableDailyReport,
} from "./ccusage";
import { normalizeUsageDays } from "./models";
import { implausibleUsageReason, type ImplausibleUsageReason } from "./plausibility";
import type { RawUsageStorageError } from "./raw-store";

/**
 * Usage ingestion: normalized daily reports are stored first, then current
 * structured rows and aggregate source stats are upserted idempotently.
 * Legacy session reports are counted in memory and never persisted. The
 * deviceId always comes from the presenting token, so payloads cannot write
 * into another device's history. Days later than UTC today + 1 are dropped
 * (not rejected): a skewed device clock should not block its real history.
 * Legacy sync rows that fail to decode are dropped the same way, one by one,
 * and so are rows outside the plausibility limits or under a name that
 * cannot be a model id (see `./plausibility`): those are logged with the user and device for moderation and counted on
 * the device, while the rest of the sync goes through.
 */

type SyncResult = typeof SyncUsageResponse.Type;

type UsageDevice = (typeof UsageCheckInInput.Type)["device"];

type UsageServiceCheckIn = (typeof UsageCheckInInput.Type)["service"];

interface StoredRawUsageReport {
  ccusageCommand: string;
  id: string;
  objectKey: string;
  parserVersion: string;
  payloadBytes: number;
  payloadHash: string;
  payloadJson: string;
  processedAt: Date;
  reportKind: "daily";
  source: string;
}

interface UsageServiceShape {
  checkIn(
    identity: CliIdentity,
    device: UsageDevice,
    service: UsageServiceCheckIn,
  ): Effect.Effect<{ checkedInAt: string }, TokenDeviceUnbound>;
  ingestRaw(
    identity: CliIdentity,
    device: UsageDevice,
    reports: readonly RawUsageReportInput[],
    sourceStats?: readonly SourceUsageStatsInput[],
  ): Effect.Effect<SyncResult, TokenDeviceUnbound>;
  syncBatch(
    identity: CliIdentity,
    device: UsageDevice,
    days: readonly SyncUsageDayInput[],
    sourceStats?: readonly SourceUsageStatsInput[],
  ): Effect.Effect<SyncResult, TokenDeviceUnbound>;
}

interface UsageReplacementScope {
  date: string;
  models: readonly string[];
  source: UsageSource;
}

/** A row to upsert, with what counted it (unset on the structured sync path). */
type StoredUsageDay = UsageDayInput & { readonly countedBy?: string | undefined };

/** A stored row as the re-send guard (`keptDays`) sees it. */
interface StoredUsageRow {
  countedBy: string | null;
  date: string;
  model: string;
  source: string;
  totalTokens: number;
  userId: string;
}

interface UsageRepositoryShape {
  checkInDevice(
    deviceId: string,
    device: UsageDevice,
    service: UsageServiceCheckIn,
    checkedInAt: Date,
  ): Effect.Effect<void, DatabaseError>;
  /**
   * One db.batch of single-row upserts (D1 binds ~100 params/statement). An
   * existing row keeps its stored cost when the token counts are unchanged.
   */
  upsertChunk(
    userId: string,
    deviceId: string,
    rows: readonly StoredUsageDay[],
    syncedAt: Date,
  ): Effect.Effect<void, DatabaseError>;
  /** Adds `count` to the device's implausible-row counter for moderation. */
  recordRejectedUsage(
    deviceId: string,
    count: number,
    rejectedAt: Date,
  ): Effect.Effect<void, DatabaseError>;
  /** The device's stored rows for the requested (day, source) slices. */
  storedUsage(
    deviceId: string,
    days: readonly CoveredUsageDay[],
  ): Effect.Effect<readonly StoredUsageRow[], DatabaseError>;
  /** Removes models omitted by an authoritative raw daily report. */
  pruneChunk(
    deviceId: string,
    scopes: readonly UsageReplacementScope[],
    syncedAt: Date,
  ): Effect.Effect<void, DatabaseError>;
  touchDevice(
    deviceId: string,
    device: UsageDevice,
    syncedAt: Date,
  ): Effect.Effect<void, DatabaseError>;
  upsertSourceStats(
    userId: string,
    deviceId: string,
    stats: readonly SourceUsageStatsInput[],
    syncedAt: Date,
  ): Effect.Effect<void, DatabaseError>;
  upsertRawReports(
    userId: string,
    deviceId: string,
    reports: readonly StoredRawUsageReport[],
    capturedAt: Date,
  ): Effect.Effect<void, DatabaseError | RawUsageStorageError>;
}

class UsageService extends Context.Service<UsageService, UsageServiceShape>()(
  "@tokenmaxxing/api/UsageService",
) {}

class UsageRepository extends Context.Service<UsageRepository, UsageRepositoryShape>()(
  "@tokenmaxxing/api/UsageRepository",
) {}

const UPSERT_CHUNK_SIZE = 40;

/** Rows or days echoed in a log line; its count covers the rest. */
const LOG_SAMPLE_SIZE = 5;

/** Strict like every CLI payload: a row with undeclared fields is dropped too. */
const decodeUsageDay = Schema.decodeUnknownEffect(UsageDayInput, { onExcessProperty: "error" });

const makeUsageService = Effect.fn("makeUsageService")(function* (
  options: { now?: () => Date } = {},
) {
  const repository = yield* UsageRepository;
  const now = options.now ?? (() => new Date());

  return UsageService.of({
    checkIn: Effect.fn("UsageService.checkIn")(function* (identity, device, service) {
      const deviceId = yield* requireDeviceId(identity);
      const checkedInAt = now();
      yield* repository.checkInDevice(deviceId, device, service, checkedInAt).pipe(Effect.orDie);

      return {
        checkedInAt: checkedInAt.toISOString(),
      };
    }),
    ingestRaw: Effect.fn("UsageService.ingestRaw")(function* (
      identity,
      device,
      reports,
      sourceStats = [],
    ) {
      const deviceId = yield* requireDeviceId(identity);
      const syncedAt = now();
      const parsed = yield* parseRawUsageReports(reports, {
        latestDate: latestUsageDateKey(syncedAt),
      });
      const rawReports = yield* prepareRawReports(
        identity.user.id,
        deviceId,
        parsed.persistableReports,
        syncedAt,
      );

      yield* repository
        .upsertRawReports(identity.user.id, deviceId, rawReports, syncedAt)
        .pipe(Effect.orDie);

      const upserted = yield* writeStructuredUsage(
        repository,
        identity.user.id,
        deviceId,
        device,
        parsed.rows,
        mergeSourceStats(parsed.sourceStats, sourceStats),
        syncedAt,
        parsed.coveredDays,
        new Map(rawReports.map((report) => [report.source, report.parserVersion])),
      );

      return {
        received: reports.length,
        syncedAt: syncedAt.toISOString(),
        upserted,
      };
    }),
    syncBatch: Effect.fn("UsageService.syncBatch")(function* (
      identity,
      device,
      days,
      sourceStats = [],
    ) {
      const deviceId = yield* requireDeviceId(identity);
      const syncedAt = now();
      const latestDate = latestUsageDateKey(syncedAt);
      const validDays: UsageDayInput[] = [];
      for (const day of days) {
        const decoded = yield* decodeUsageDay(day).pipe(Effect.option);
        if (Option.isSome(decoded) && decoded.value.date <= latestDate) {
          validDays.push(decoded.value);
        }
      }

      const upserted = yield* writeStructuredUsage(
        repository,
        identity.user.id,
        deviceId,
        device,
        validDays,
        sourceStats,
        syncedAt,
      );

      return {
        received: days.length,
        syncedAt: syncedAt.toISOString(),
        upserted,
      };
    }),
  });
});

function requireDeviceId(identity: CliIdentity): Effect.Effect<DeviceId, TokenDeviceUnbound> {
  const deviceId = identity.deviceId;
  if (deviceId !== null) {
    return Effect.succeed(deviceId);
  }

  return Effect.fail(new TokenDeviceUnbound());
}

function prepareRawReports(
  userId: string,
  deviceId: string,
  reports: readonly PersistableDailyReport[],
  processedAt: Date,
): Effect.Effect<StoredRawUsageReport[]> {
  return Effect.forEach(reports, (report) =>
    Effect.gen(function* () {
      const payloadJson = JSON.stringify(report.payload) ?? "null";
      const ccusageCommand = report.command.join(" ");
      const payloadHash = yield* sha256Hex(
        `${report.source}\n${report.reportKind}\n${ccusageCommand}\n${payloadJson}`,
      );

      return {
        ccusageCommand,
        id: `${deviceId}:${payloadHash}`,
        objectKey: rawReportObjectKey({
          deviceId,
          payloadHash,
          reportKind: report.reportKind,
          source: report.source,
          userId,
        }),
        parserVersion: reportParserVersion(report),
        payloadBytes: textEncoder.encode(payloadJson).byteLength,
        payloadHash,
        payloadJson,
        processedAt,
        reportKind: report.reportKind,
        source: report.source,
      };
    }),
  );
}

function rawReportObjectKey(input: {
  deviceId: string;
  payloadHash: string;
  reportKind: "daily";
  source: string;
  userId: string;
}): string {
  return [
    "users",
    encodeKeyPart(input.userId),
    "devices",
    encodeKeyPart(input.deviceId),
    "ccusage",
    encodeKeyPart(input.source),
    input.reportKind,
    `${input.payloadHash}.json`,
  ].join("/");
}

function encodeKeyPart(value: string): string {
  return encodeURIComponent(value);
}

function mergeSourceStats(
  legacyStats: readonly SourceUsageStatsInput[],
  explicitStats: readonly SourceUsageStatsInput[],
): SourceUsageStatsInput[] {
  const merged = new Map<UsageSource, SourceUsageStatsInput>();
  for (const stat of legacyStats) {
    merged.set(stat.source, stat);
  }
  for (const stat of explicitStats) {
    merged.set(stat.source, stat);
  }

  return [...merged.values()];
}

function writeStructuredUsage(
  repository: UsageRepositoryShape,
  userId: string,
  deviceId: string,
  device: UsageDevice,
  days: readonly UsageDayInput[],
  sourceStats: readonly SourceUsageStatsInput[],
  syncedAt: Date,
  coveredDays: readonly CoveredUsageDay[] = [],
  countedBy?: ReadonlyMap<string, string>,
) {
  return Effect.gen(function* () {
    const { accepted, rejected } = partitionPlausible(normalizeUsageDays(days));
    if (rejected.length > 0) {
      yield* Effect.logWarning("Dropped implausible usage rows", {
        deviceId,
        rejected: rejected.length,
        sample: rejected.slice(0, LOG_SAMPLE_SIZE),
        userId,
      });
      yield* repository.recordRejectedUsage(deviceId, rejected.length, syncedAt).pipe(Effect.orDie);
    }
    const kept =
      countedBy === undefined
        ? new Map<string, ReadonlyMap<string, number> | "stale">()
        : yield* keptDays(repository, userId, deviceId, coveredDays, accepted, countedBy);
    if (kept.size > 0) {
      yield* Effect.logInfo("Kept days from lower or outdated reports", {
        days: [...kept.keys()].slice(0, LOG_SAMPLE_SIZE),
        deviceId,
        kept: kept.size,
        userId,
      });
    }
    // Ignore outdated reports for corrected days. Otherwise a kept day
    // can still grow with models it lacks or that came back higher.
    const normalizedDays: StoredUsageDay[] = accepted
      .filter((day) => {
        const prior = kept.get(dayKey(day.date, day.source));
        if (prior === "stale") return false;
        const stored = prior?.get(day.model);
        return stored === undefined || day.totalTokens > stored;
      })
      .map((day) => ({ ...day, countedBy: countedBy?.get(day.source) }));
    for (let offset = 0; offset < normalizedDays.length; offset += UPSERT_CHUNK_SIZE) {
      yield* repository
        .upsertChunk(
          userId,
          deviceId,
          normalizedDays.slice(offset, offset + UPSERT_CHUNK_SIZE),
          syncedAt,
        )
        .pipe(Effect.orDie);
    }
    const replacementScopes = buildReplacementScopes(
      coveredDays.filter((day) => !kept.has(dayKey(day.date, day.source))),
      normalizedDays,
    );
    for (let offset = 0; offset < replacementScopes.length; offset += UPSERT_CHUNK_SIZE) {
      yield* repository
        .pruneChunk(deviceId, replacementScopes.slice(offset, offset + UPSERT_CHUNK_SIZE), syncedAt)
        .pipe(Effect.orDie);
    }
    yield* repository.upsertSourceStats(userId, deviceId, sourceStats, syncedAt).pipe(Effect.orDie);
    yield* repository.touchDevice(deviceId, device, syncedAt).pipe(Effect.orDie);

    return normalizedDays.length;
  });
}

interface RejectedUsageDay {
  costUsd: number;
  date: string;
  model: string;
  reason: ImplausibleUsageReason;
  source: UsageSource;
  totalTokens: number;
}

/**
 * Splits normalized rows by the plausibility limits. Runs after
 * normalization, so rows merged under one model are judged as stored.
 * A rejected model counts as absent: a raw report covering its day prunes
 * any earlier stored copy, so an implausible upload never leaves one behind
 * (unless the day is kept as counted lower by the same parser, see
 * `keptDays`: a limit change that should drop stored rows bumps
 * `PARSER_VERSION`).
 */
function partitionPlausible(days: readonly UsageDayInput[]): {
  accepted: UsageDayInput[];
  rejected: RejectedUsageDay[];
} {
  const accepted: UsageDayInput[] = [];
  const rejected: RejectedUsageDay[] = [];
  for (const day of days) {
    const reason = implausibleUsageReason(day);
    if (reason === null) {
      accepted.push(day);
    } else {
      rejected.push({
        costUsd: day.costUsd,
        date: day.date,
        model: day.model,
        reason,
        source: day.source,
        totalTokens: day.totalTokens,
      });
    }
  }

  return { accepted, rejected };
}

/**
 * Re-sent (day, source) slices that came back lower than stored although
 * every stored row was counted by this parser (`countedBy`) for the same
 * owner. Only a parser change may lower a day, so a lower count here means
 * the device lost logs (deleted, pruned, a narrower source root); the day is
 * never lowered or pruned, and maps to its stored per-model totals. Whole days
 * decide, not rows: a model relabeled within the same parser keeps the day's
 * total, so the day is replaced and the old label pruned.
 */
function keptDays(
  repository: UsageRepositoryShape,
  userId: string,
  deviceId: string,
  coveredDays: readonly CoveredUsageDay[],
  days: readonly UsageDayInput[],
  countedBy: ReadonlyMap<string, string>,
) {
  return Effect.gen(function* () {
    const kept = new Map<string, ReadonlyMap<string, number> | "stale">();
    if (coveredDays.length === 0) {
      return kept;
    }

    const incoming = new Map<string, number>();
    for (const day of days) {
      const key = dayKey(day.date, day.source);
      incoming.set(key, (incoming.get(key) ?? 0) + day.totalTokens);
    }
    const stored = new Map<string, StoredUsageRow[]>();
    for (const row of yield* repository.storedUsage(deviceId, coveredDays).pipe(Effect.orDie)) {
      const key = dayKey(row.date, row.source);
      stored.set(key, [...(stored.get(key) ?? []), row]);
    }
    for (const [key, rows] of stored) {
      const version = countedBy.get(rows[0]!.source);
      // A delayed scheduled run from the old CLI must not restore the
      // duplicate models after a manual sync with the updated CLI.
      if (
        version !== DEDUPED_VERSION &&
        rows.some((row) => row.userId === userId && row.countedBy === DEDUPED_VERSION)
      ) {
        kept.set(key, "stale");
        continue;
      }
      const total = rows.reduce((sum, row) => sum + row.totalTokens, 0);
      if (
        rows.every((row) => row.countedBy === version && row.userId === userId) &&
        total > (incoming.get(key) ?? 0)
      ) {
        kept.set(key, new Map(rows.map((row) => [row.model, row.totalTokens])));
      }
    }

    return kept;
  });
}

function dayKey(date: string, source: string): string {
  return JSON.stringify([date, source]);
}

function buildReplacementScopes(
  coveredDays: readonly CoveredUsageDay[],
  normalizedDays: readonly UsageDayInput[],
): UsageReplacementScope[] {
  const scopes = new Map<string, { date: string; models: Set<string>; source: UsageSource }>();
  for (const coveredDay of coveredDays) {
    scopes.set(dayKey(coveredDay.date, coveredDay.source), {
      date: coveredDay.date,
      models: new Set(),
      source: coveredDay.source,
    });
  }
  for (const day of normalizedDays) {
    scopes.get(dayKey(day.date, day.source))?.models.add(day.model);
  }

  return [...scopes.values()].map((scope) => ({
    date: scope.date,
    models: [...scope.models].sort(),
    source: scope.source,
  }));
}

const textEncoder = new TextEncoder();

export { makeUsageService, UsageRepository, UsageService };

export type {
  StoredRawUsageReport,
  StoredUsageDay,
  StoredUsageRow,
  UsageDevice,
  UsageReplacementScope,
  UsageRepositoryShape,
  UsageServiceCheckIn,
};
