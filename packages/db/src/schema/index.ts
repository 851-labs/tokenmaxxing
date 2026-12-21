import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import {
  ServiceAutoUpdateManager,
  ServiceAutoUpdateReason,
  ServiceAutoUpdateStatus,
  ServiceCheckInStatus,
  ServiceRepairReason,
  ServiceRepairStatus,
} from "@tokenmaxxing/api-contract";

// Unique columns are declared as `uniqueIndex` rather than column-level
// `.unique()`: drizzle-kit v1 renders `.unique()` as an inline table
// constraint, but these were created as named unique indexes (drizzle-kit
// v0), and redeclaring them would make `db:generate` rebuild the tables.
const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    login: text("login").notNull(),
    name: text("name"),
    avatarUrl: text("avatar_url"),
    shadowBannedAt: integer("shadow_banned_at", { mode: "timestamp_ms" }),
    shadowBannedByUserId: text("shadow_banned_by_user_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [uniqueIndex("users_login_unique").on(table.login)],
);

const privateBoards = sqliteTable(
  "private_boards",
  {
    id: text("id").primaryKey().notNull(),
    name: text("name").notNull(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    inviteCode: text("invite_code").notNull(),
  },
  (table) => [uniqueIndex("private_boards_code_unique").on(table.inviteCode)],
);

const boardMembers = sqliteTable(
  "board_members",
  {
    boardId: text("board_id")
      .notNull()
      .references(() => privateBoards.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.boardId, table.userId] }),
    index("board_members_user_idx").on(table.userId),
  ],
);

const userAccounts = sqliteTable(
  "user_accounts",
  {
    provider: text("provider", { enum: ["github", "google"] }).notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    email: text("email"),
    emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
    login: text("login"),
    name: text("name"),
    avatarUrl: text("avatar_url"),
    /**
     * When `login` was last confirmed against the provider (GitHub only): a
     * sign-in, or the at-most-daily check that CLI syncs trigger. Claimed
     * before the check runs, so concurrent syncs check once.
     */
    loginCheckedAt: integer("login_checked_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.providerAccountId] }),
    index("user_accounts_user_idx").on(table.userId),
    index("user_accounts_email_idx").on(table.email),
  ],
);

/**
 * Logins a user held before a rename (or a merged-away account's login).
 * `login` is stored lowercased. An alias redirects to its owner's current
 * profile and stays reserved for that owner: signup and renames never hand it
 * to anyone else, and the owner may take it back. Only a user's five most
 * recently held old logins are kept (renames and merges prune the rest, see
 * MAX_LOGIN_ALIASES in the API), so nobody can reserve names without bound
 * by renaming over and over. Migration triggers reject a
 * `users.login` equal (case-insensitively) to another user's alias, so the
 * database enforces the reservation even against a racing signup. Merges move
 * aliases to the surviving user before deleting the other (the cascade only
 * covers a user deleted outright).
 */
const loginAliases = sqliteTable(
  "login_aliases",
  {
    login: text("login").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("login_aliases_user_idx").on(table.userId)],
);

/** id = sha256(token); the raw token lives only in the browser cookie. */
const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("sessions_user_idx").on(table.userId),
    index("sessions_expires_at_idx").on(table.expiresAt),
  ],
);

/**
 * Device-code login flow (RFC 8628 shaped). `code` is the short user code
 * shown in the browser; `deviceCodeHash` is the sha-256 of the high-entropy
 * secret only the CLI holds, and poll requires it. Rows with a null
 * `deviceCodeHash` were started by pre-device-code CLIs and may be polled by
 * `code` until the legacy sunset. No token is ever stored here: approve only
 * flips `status`, and the CLI token is minted when poll atomically deletes
 * the approved row. Rows expire 10 minutes after start; a cron purges them.
 */
const cliLoginRequests = sqliteTable(
  "cli_login_requests",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    deviceCodeHash: text("device_code_hash"),
    status: text("status", { enum: ["pending", "approved"] })
      .notNull()
      .default("pending"),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    deviceId: text("device_id").notNull(),
    deviceName: text("device_name").notNull(),
    devicePlatform: text("device_platform").notNull(),
    deviceArch: text("device_arch"),
    deviceVersion: text("device_version"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("cli_login_requests_code_unique").on(table.code),
    uniqueIndex("cli_login_requests_device_code_hash_unique").on(table.deviceCodeHash),
    index("cli_login_requests_expires_at_idx").on(table.expiresAt),
    // Account merges re-point rows by user_id, and deleting a user cascades here.
    index("cli_login_requests_user_idx").on(table.userId),
  ],
);

/** Never expires by design; revokedAt is the only kill switch. */
const cliTokens = sqliteTable(
  "cli_tokens",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: text("device_id"),
    name: text("name"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("cli_tokens_token_hash_unique").on(table.tokenHash),
    index("cli_tokens_user_idx").on(table.userId),
  ],
);

/**
 * id is a client-generated UUID persisted in the CLI config — it survives
 * logout/login so re-syncs stay idempotent across re-authentication.
 */
/**
 * Service telemetry enums are type-level only (no CHECK constraint): values
 * arrive already validated by the check-in contract, which owns the literals.
 */
const devices = sqliteTable(
  "devices",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    platform: text("platform").notNull(),
    arch: text("arch"),
    version: text("version"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastSyncAt: integer("last_sync_at", { mode: "timestamp_ms" }),
    lastCheckInAt: integer("last_check_in_at", { mode: "timestamp_ms" }),
    /** Usage rows dropped at ingest for exceeding the plausibility limits. */
    rejectedUsageRows: integer("rejected_usage_rows").notNull().default(0),
    lastRejectedUsageAt: integer("last_rejected_usage_at", { mode: "timestamp_ms" }),
    serviceAutoUpdateAttemptedAt: integer("service_auto_update_attempted_at", {
      mode: "timestamp_ms",
    }),
    serviceAutoUpdateCompletedAt: integer("service_auto_update_completed_at", {
      mode: "timestamp_ms",
    }),
    serviceAutoUpdateCurrentVersion: text("service_auto_update_current_version"),
    serviceAutoUpdateEnabled: integer("service_auto_update_enabled", { mode: "boolean" }),
    serviceAutoUpdateError: text("service_auto_update_error"),
    serviceAutoUpdateInstalledVersion: text("service_auto_update_installed_version"),
    serviceAutoUpdateLatestVersion: text("service_auto_update_latest_version"),
    serviceAutoUpdateManager: text("service_auto_update_manager", {
      enum: ServiceAutoUpdateManager.literals,
    }),
    serviceAutoUpdateReason: text("service_auto_update_reason", {
      enum: ServiceAutoUpdateReason.literals,
    }),
    serviceAutoUpdateStatus: text("service_auto_update_status", {
      enum: ServiceAutoUpdateStatus.literals,
    }),
    serviceBackend: text("service_backend"),
    serviceError: text("service_error"),
    serviceReloadRequired: integer("service_reload_required", { mode: "boolean" }),
    serviceRepairAttemptedAt: integer("service_repair_attempted_at", { mode: "timestamp_ms" }),
    serviceRepairCompletedAt: integer("service_repair_completed_at", { mode: "timestamp_ms" }),
    serviceRepairError: text("service_repair_error"),
    serviceRepairReason: text("service_repair_reason", { enum: ServiceRepairReason.literals }),
    serviceRepairStatus: text("service_repair_status", { enum: ServiceRepairStatus.literals }),
    serviceRunnerTarget: text("service_runner_target"),
    serviceRunnerVersion: text("service_runner_version"),
    serviceSchedulerActive: integer("service_scheduler_active", { mode: "boolean" }),
    serviceStatus: text("service_status", { enum: ServiceCheckInStatus.literals }),
    serviceTemplateVersion: integer("service_template_version"),
  },
  (table) => [index("devices_user_idx").on(table.userId)],
);

/**
 * One row per (device, local day, agent, model); the sync endpoint upserts
 * on that key. `date` is an opaque YYYY-MM-DD string in the device's local
 * time — zero-padded ISO compares lexicographically, which is what the
 * leaderboard window scans rely on. `counted_by` is the server parser
 * version that produced the row: a re-sent (day, source) whose stored rows
 * were all counted by the current parser for the same owner never comes back
 * lower, since that means lost logs, not a correction. NULL (legacy rows, the
 * structured sync path) never matches, so those days are always replaced.
 */
const usageDays = sqliteTable(
  "usage_days",
  {
    deviceId: text("device_id").notNull(),
    userId: text("user_id").notNull(),
    date: text("date").notNull(),
    source: text("source").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheCreationTokens: integer("cache_creation_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    totalTokens: integer("total_tokens").notNull().default(0),
    costUsd: real("cost_usd").notNull().default(0),
    countedBy: text("counted_by"),
    syncedAt: integer("synced_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deviceId, table.date, table.source, table.model] }),
    // Covers the per-user scans: leaderboard and rank windows (grouped by
    // user, summing cost/tokens) and profile reads run index-only. Leading
    // with user_id lets SQLite skip-scan the date window per user and get
    // GROUP BY user_id order for free; a date-leading index is never picked.
    index("usage_days_user_date_cost_tokens_idx").on(
      table.userId,
      table.date,
      table.costUsd,
      table.totalTokens,
    ),
    index("usage_days_date_idx").on(table.date),
  ],
);

/**
 * One row per (device, agent) for sync-level aggregates that do not belong on
 * model/day usage rows. The CLI reports all-time session counts here during a
 * full sync; partial syncs leave these untouched.
 */
const usageSourceStats = sqliteTable(
  "usage_source_stats",
  {
    deviceId: text("device_id").notNull(),
    userId: text("user_id").notNull(),
    source: text("source").notNull(),
    sessionCount: integer("session_count").notNull().default(0),
    syncedAt: integer("synced_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deviceId, table.source] }),
    index("usage_source_stats_user_idx").on(table.userId),
  ],
);

/**
 * Normalized daily ccusage reports used for server-side parser backfills.
 * Historical rows may include session reports from before aggregate-only
 * session stats were introduced.
 */
const usageRawBatches = sqliteTable(
  "usage_raw_batches",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    deviceId: text("device_id").notNull(),
    source: text("source").notNull(),
    reportKind: text("report_kind", { enum: ["daily", "session"] }).notNull(),
    ccusageCommand: text("ccusage_command").notNull(),
    payloadHash: text("payload_hash").notNull(),
    objectKey: text("object_key").notNull(),
    payloadBytes: integer("payload_bytes").notNull(),
    capturedAt: integer("captured_at", { mode: "timestamp_ms" }).notNull(),
    processedAt: integer("processed_at", { mode: "timestamp_ms" }),
    parserVersion: text("parser_version").notNull(),
  },
  (table) => [
    // Also serves device-scoped lookups via its device_id prefix, so no
    // separate device index.
    uniqueIndex("usage_raw_batches_device_payload_hash_unique").on(
      table.deviceId,
      table.payloadHash,
    ),
    index("usage_raw_batches_user_idx").on(table.userId),
  ],
);

type User = typeof users.$inferSelect;
type NewUser = typeof users.$inferInsert;
type LoginAlias = typeof loginAliases.$inferSelect;
type NewLoginAlias = typeof loginAliases.$inferInsert;
type UserAccount = typeof userAccounts.$inferSelect;
type NewUserAccount = typeof userAccounts.$inferInsert;
type Session = typeof sessions.$inferSelect;
type NewSession = typeof sessions.$inferInsert;
type CliLoginRequest = typeof cliLoginRequests.$inferSelect;
type NewCliLoginRequest = typeof cliLoginRequests.$inferInsert;
type CliToken = typeof cliTokens.$inferSelect;
type NewCliToken = typeof cliTokens.$inferInsert;
type Device = typeof devices.$inferSelect;
type NewDevice = typeof devices.$inferInsert;
type UsageDay = typeof usageDays.$inferSelect;
type NewUsageDay = typeof usageDays.$inferInsert;
type UsageSourceStat = typeof usageSourceStats.$inferSelect;
type NewUsageSourceStat = typeof usageSourceStats.$inferInsert;
type UsageRawBatch = typeof usageRawBatches.$inferSelect;
type NewUsageRawBatch = typeof usageRawBatches.$inferInsert;

export {
  boardMembers,
  privateBoards,
  cliLoginRequests,
  cliTokens,
  devices,
  loginAliases,
  sessions,
  usageDays,
  usageRawBatches,
  usageSourceStats,
  userAccounts,
  users,
};

export type {
  CliLoginRequest,
  CliToken,
  Device,
  LoginAlias,
  NewCliLoginRequest,
  NewCliToken,
  NewDevice,
  NewLoginAlias,
  NewSession,
  NewUserAccount,
  NewUsageDay,
  NewUsageRawBatch,
  NewUsageSourceStat,
  NewUser,
  Session,
  UsageDay,
  UsageRawBatch,
  UsageSourceStat,
  UserAccount,
  User,
};
