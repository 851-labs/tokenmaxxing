import type { ProfileDailyResponse, ProfileResponse } from "@tokenmaxxing/api-contract";
import { describe, expect, it } from "vite-plus/test";

import {
  buildWrappedSummary,
  formatFullDayLabel,
  getIdenticonGrid,
  getSeriesLegendModels,
  longestStreakFromDates,
} from "./wrapped";

const SAMPLE_PROFILE: ProfileResponse = {
  stats: {
    activeDays: 4,
    avgSpendPerActiveDay: 250,
    currentStreakDays: 3,
    deviceCount: 1,
    firstDate: "2026-07-24",
    lastDate: "2026-07-27",
    leaderboardRank: 12,
    longestStreakDays: 3,
    peakDay: { date: "2026-07-26", spendUsd: 500 },
    sessionCount: 42,
    sources: ["claude", "codex"],
    spendUsd: 1000,
    topModel: { model: "claude-opus-5", spendUsd: 700 },
    totalTokens: 1_200_000_000,
  },
  user: {
    avatarUrl: null,
    githubLogin: "alice",
    login: "alice",
    name: "Alice",
  },
};

const SAMPLE_DAILY: ProfileDailyResponse = {
  days: [
    {
      date: "2026-07-24",
      key: "claude-opus-5",
      outputTokens: 10_000_000,
      source: "claude",
      spendUsd: 200,
      totalTokens: 250_000_000,
    },
    {
      date: "2026-07-25",
      key: "gpt-5.6-sol",
      outputTokens: 12_000_000,
      source: "codex",
      spendUsd: 150,
      totalTokens: 200_000_000,
    },
    {
      date: "2026-07-26",
      key: "claude-opus-5",
      outputTokens: 25_000_000,
      source: "claude",
      spendUsd: 500,
      totalTokens: 600_000_000,
    },
    {
      date: "2026-07-28",
      key: "gpt-5.6-sol",
      outputTokens: 8_000_000,
      source: "codex",
      spendUsd: 150,
      totalTokens: 150_000_000,
    },
  ],
  range: {
    firstDate: "2026-07-24",
    lastDate: "2026-07-28",
  },
};

describe("buildWrappedSummary", () => {
  it("aggregates totals, streaks, models, agents, and peak day for the target year", () => {
    const summary = buildWrappedSummary(SAMPLE_PROFILE, SAMPLE_DAILY, 2026);

    expect(summary.year).toBe(2026);
    expect(summary.totalSpendUsd).toBe(1000);
    expect(summary.totalTokens).toBe(1_200_000_000);
    expect(summary.outputTokens).toBe(55_000_000);
    expect(summary.inputAndCacheTokens).toBe(1_145_000_000);
    expect(summary.activeDays).toBe(4);
    expect(summary.longestStreakDays).toBe(3);
    expect(summary.busiestMonth.name).toBe("July");
    expect(summary.peakDay?.date).toBe("2026-07-26");
    expect(summary.peakDay?.fullDateLabel).toBe("Sunday, July 26");
    expect(summary.peakWeekday.name).toBe("Sunday");
    expect(summary.models[0]?.model).toBe("claude-opus-5");
    expect(summary.models[0]?.sharePct).toBeCloseTo(70, 5);
    expect(summary.agents[0]?.label).toBe("Claude Code");
    expect(summary.agents[1]?.label).toBe("OpenAI Codex");

    const legend = getSeriesLegendModels(summary.dailySeries);
    expect(legend.map((entry) => entry.model)).toEqual(["claude-opus-5", "gpt-5.6-sol"]);
  });

  it("computes consecutive streaks and formats civil dates without timezone drift", () => {
    expect(longestStreakFromDates(["2026-01-01", "2026-01-02", "2026-01-05"])).toBe(2);
    expect(formatFullDayLabel("2026-07-26")).toBe("Sunday, July 26");
  });

  it("produces deterministic mirrored 5x5 identicons", () => {
    const first = getIdenticonGrid("dylanplayer");
    const second = getIdenticonGrid("dylanplayer");
    expect(first).toEqual(second);
    expect(first).toHaveLength(5);
    for (const row of first) {
      expect(row).toHaveLength(5);
      expect(row[0]).toBe(row[4]);
      expect(row[1]).toBe(row[3]);
    }
  });
});
