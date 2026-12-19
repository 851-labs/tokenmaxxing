import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  MythoscodeRunError,
  runMythoscodeDailyReport,
  runMythoscodeSessionReport,
} from "./mythoscode";

let home: string;
const platform = process.platform;
const homeEnv = (path: string) => (platform === "win32" ? { USERPROFILE: path } : { HOME: path });

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "tokenmaxxing-mythoscode-collector-"));
});

afterEach(async () => {
  await rm(home, { force: true, recursive: true });
});

async function writeSession(relativePath: string, records: readonly unknown[]): Promise<void> {
  const path = join(home, ".mythoscode", "agent", "sessions", relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    `${records.map((record) => (typeof record === "string" ? record : JSON.stringify(record))).join("\n")}\n`,
  );
}

function runOptions(options: { since?: string; timeZone?: string } = {}) {
  return {
    env: homeEnv(home),
    platform,
    timeZone: "UTC",
    ...options,
  };
}

function collectDaily(options: { since?: string; timeZone?: string } = {}) {
  return Effect.runPromise(runMythoscodeDailyReport(runOptions(options)));
}

function collectSessions(options: { since?: string } = {}) {
  return Effect.runPromise(runMythoscodeSessionReport(runOptions(options)));
}

describe("runMythoscodeDailyReport", () => {
  it("sums assistant turns and side calls, dedupes ids, and keeps every cost at zero", async () => {
    await writeSession("a/session-a.jsonl", [
      {
        id: "m1",
        message: {
          model: "anthropic/claude-sonnet-5",
          role: "assistant",
          timestamp: "2026-09-10T23:30:00Z",
          usage: { cacheRead: 20, cacheWrite: 10, input: 100, output: 50, totalTokens: 180 },
        },
        timestamp: "2026-09-10T23:30:00Z",
        type: "message",
      },
      // Same id, different usage: only the first record counts.
      {
        id: "m1",
        message: {
          model: "anthropic/claude-sonnet-5",
          role: "assistant",
          timestamp: "2026-09-10T23:30:00Z",
          usage: { input: 999, output: 999, totalTokens: 1998 },
        },
        type: "message",
      },
      {
        id: "s1",
        model: "google/gemini-4-hydrogen",
        timestamp: "2026-09-10T23:45:00Z",
        type: "model_usage",
        usage: { cacheRead: 0, cacheWrite: 0, input: 10, output: 5, totalTokens: 100 },
      },
      "{bad json",
      { id: "user", message: { role: "user", usage: { input: 1 } }, type: "message" },
      {
        id: "no-model",
        message: { model: " ", role: "assistant", usage: { input: 1 }, timestamp: 1 },
        type: "message",
      },
      {
        id: "bad-time",
        message: {
          model: "m",
          role: "assistant",
          usage: { input: 1 },
          timestamp: "not a date",
        },
        type: "message",
      },
      {
        id: "negative",
        message: {
          model: "m",
          role: "assistant",
          timestamp: "2026-09-10T00:00:00Z",
          usage: { input: -1, output: 1 },
        },
        type: "message",
      },
      {
        id: "zero",
        message: {
          model: "m",
          role: "assistant",
          timestamp: "2026-09-10T00:00:00Z",
          usage: { input: 0, output: 0 },
        },
        type: "message",
      },
      { id: "missing-usage", model: "m", timestamp: "2026-09-10T00:00:00Z", type: "model_usage" },
    ]);
    await writeSession("b/session-b.jsonl", [
      {
        id: "m2",
        message: {
          model: "anthropic/claude-sonnet-5",
          role: "assistant",
          timestamp: "2026-09-11T01:00:00Z",
          usage: { input: 200, output: 100, totalTokens: 300 },
        },
        type: "message",
      },
      {
        id: "m1",
        message: {
          model: "anthropic/claude-sonnet-5",
          role: "assistant",
          timestamp: "2026-09-11T01:00:00Z",
          usage: { input: 999, output: 999, totalTokens: 1998 },
        },
        type: "message",
      },
    ]);
    await writeSession("c/junk.jsonl", ["{bad json"]);

    const report = await collectDaily();

    expect(report.daily).toEqual([
      {
        cacheCreationTokens: 10,
        cacheReadTokens: 20,
        date: "2026-09-10",
        inputTokens: 110,
        modelBreakdowns: [
          {
            cacheCreationTokens: 10,
            cacheReadTokens: 20,
            cost: 0,
            inputTokens: 100,
            modelName: "anthropic/claude-sonnet-5",
            outputTokens: 50,
          },
          {
            cacheCreationTokens: 0,
            cacheReadTokens: 0,
            cost: 0,
            inputTokens: 10,
            modelName: "google/gemini-4-hydrogen",
            outputTokens: 5,
          },
        ],
        modelsUsed: ["anthropic/claude-sonnet-5", "google/gemini-4-hydrogen"],
        outputTokens: 55,
        totalCost: 0,
        totalTokens: 280,
      },
      {
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        date: "2026-09-11",
        inputTokens: 200,
        modelBreakdowns: [
          {
            cacheCreationTokens: 0,
            cacheReadTokens: 0,
            cost: 0,
            inputTokens: 200,
            modelName: "anthropic/claude-sonnet-5",
            outputTokens: 100,
          },
        ],
        modelsUsed: ["anthropic/claude-sonnet-5"],
        outputTokens: 100,
        totalCost: 0,
        totalTokens: 300,
      },
    ]);
    await expect(collectSessions()).resolves.toEqual({ sessions: [{}, {}] });
  });

  it("buckets days in the resolved local timezone and honors since", async () => {
    await writeSession("bangkok.jsonl", [
      {
        id: "b1",
        message: {
          model: "m",
          role: "assistant",
          timestamp: "2026-09-10T18:00:00Z",
          usage: { input: 10 },
        },
        type: "message",
      },
    ]);

    await expect(collectDaily({ timeZone: "Asia/Bangkok" })).resolves.toMatchObject({
      daily: [{ date: "2026-09-11", totalTokens: 10 }],
    });
    await expect(
      collectDaily({ since: "2026-09-11", timeZone: "Asia/Bangkok" }),
    ).resolves.toMatchObject({
      daily: [{ date: "2026-09-11" }],
    });
    await expect(collectDaily({ since: "2026-09-12", timeZone: "Asia/Bangkok" })).resolves.toEqual({
      daily: [],
    });
    await expect(collectSessions({ since: "2026-09-12" })).resolves.toEqual({ sessions: [] });
  });

  it("returns an empty success when the roots are missing or no record is billable", async () => {
    await expect(collectDaily()).resolves.toEqual({ daily: [] });
    await expect(collectSessions()).resolves.toEqual({ sessions: [] });

    await writeSession("empty.jsonl", ["{bad json", { type: "message" }]);
    await expect(collectDaily()).resolves.toEqual({ daily: [] });
    await expect(collectSessions()).resolves.toEqual({ sessions: [] });
  });

  it("returns no usage for an invalid profile instead of reading the default logs", async () => {
    await writeSession("default.jsonl", [
      {
        id: "d1",
        message: {
          model: "m",
          role: "assistant",
          timestamp: "2026-09-10T00:00:00Z",
          usage: { input: 10 },
        },
        type: "message",
      },
    ]);
    const options = {
      env: { ...homeEnv(home), MYTHOSCODE_PROFILE: "INVALID" },
      platform,
    };

    await expect(Effect.runPromise(runMythoscodeDailyReport(options))).resolves.toEqual({
      daily: [],
    });
    await expect(Effect.runPromise(runMythoscodeSessionReport(options))).resolves.toEqual({
      sessions: [],
    });
  });

  it.skipIf(platform === "win32" || process.getuid?.() === 0)(
    "reports an unreadable session tree as a typed MythosCode error",
    async () => {
      const sessions = join(home, ".mythoscode", "agent", "sessions");
      await mkdir(sessions, { recursive: true });
      await chmod(sessions, 0o000);
      try {
        const error = await Effect.runPromise(Effect.flip(runMythoscodeDailyReport(runOptions())));

        expect(error).toBeInstanceOf(MythoscodeRunError);
        expect(error).toMatchObject({
          code: "collection_failed",
          report: "daily",
          source: "mythoscode",
        });
        expect(error.detail).toContain("MythosCode session logs");
        expect(error.detail).not.toContain("ccusage");
      } finally {
        await chmod(sessions, 0o755);
      }
    },
  );
});
