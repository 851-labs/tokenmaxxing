import type { ProfileDailyResponse } from "@tokenmaxxing/api-contract";
import { describe, expect, it } from "vite-plus/test";

import { buildRecapSummary, formatFullDayLabel, getIdenticonGrid } from "./recap";

const VIEWER = { avatarUrl: null, login: "alice" };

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
  leaderboardRank: 58,
  range: {
    firstDate: "2026-07-24",
    lastDate: "2026-07-28",
  },
};

describe("buildRecapSummary", () => {
  it("aggregates totals, streaks, models, agents, and peak day for the target year", () => {
    const summary = buildRecapSummary(VIEWER, SAMPLE_DAILY, 2026);

    expect(summary.year).toBe(2026);
    expect(summary.leaderboardRank).toBe(58);
    expect(summary.totalSpendUsd).toBe(1000);
    expect(summary.totalTokens).toBe(1_200_000_000);
    expect(summary.outputTokens).toBe(55_000_000);
    expect(summary.inputAndCacheTokens).toBe(1_145_000_000);
    expect(summary.activeDays).toBe(4);
    expect(summary.longestStreakDays).toBe(3);
    expect(summary.streak).toEqual({
      start: "2026-07-24",
      end: "2026-07-26",
      days: 3,
      tokens: 1_050_000_000,
    });
    expect(summary.halfwayDate).toBe("2026-07-26");
    expect(summary.monthComparison).toBeNull();
    expect(summary.multiAgentDays).toBe(0);
    expect(summary.topSpendDays[0]?.date).toBe("2026-07-26");
    expect(summary.topSpendDays.map((day) => day.date)).toEqual([
      "2026-07-26",
      "2026-07-24",
      "2026-07-25",
    ]);
    expect(summary.modelCount).toBe(2);
    expect(summary.models[0]?.model).toBe("claude-opus-5");
    expect(summary.models[0]?.sharePct).toBeCloseTo(70, 5);
    expect(summary.agents[0]?.label).toBe("Claude Code");
    expect(summary.agents[0]?.sharePct).toBeCloseTo((850 / 1200) * 100);
    expect(summary.agents[1]?.label).toBe("OpenAI Codex");

    expect(summary.models.map((entry) => entry.model)).toEqual(["claude-opus-5", "gpt-5.6-sol"]);
  });

  it("keeps the requested year, even across the local New Year boundary", () => {
    const summary = buildRecapSummary(
      VIEWER,
      {
        ...SAMPLE_DAILY,
        days: [
          ...SAMPLE_DAILY.days,
          { ...SAMPLE_DAILY.days[0]!, date: "2027-01-01", spendUsd: 10_000 },
          {
            ...SAMPLE_DAILY.days[0]!,
            date: "2026-07-27",
            totalTokens: 0,
            outputTokens: 0,
            spendUsd: 0,
          },
        ],
      },
      2026,
    );
    expect(summary.totalSpendUsd).toBe(1000);
    expect(summary.activeDays).toBe(4);
    expect(summary.longestStreakDays).toBe(3);
    expect(summary.topSpendDays[0]?.date).toBe("2026-07-26");
    expect(summary.daysInYear).toBe(365);
  });

  it("never borrows lifetime streaks from a different year", () => {
    const summary = buildRecapSummary(VIEWER, { ...SAMPLE_DAILY, leaderboardRank: null }, 2024);
    expect(summary.daysInYear).toBe(366);
    expect(summary.longestStreakDays).toBe(0);
    expect(summary.activeDays).toBe(0);
    expect(summary.topSpendDays).toEqual([]);
    expect(summary.peakSpendMonths).toEqual([]);
    expect(summary.streak).toBeNull();
    expect(summary.monthComparison).toBeNull();
    expect(summary.modelRuns).toEqual([]);
    expect(summary.halfwayDate).toBeNull();
    expect(summary.leaderboardRank).toBeNull();
  });

  it("counts all agents and combines a model used across agents on the same day", () => {
    const days = Array.from({ length: 8 }, (_, i) => ({
      ...SAMPLE_DAILY.days[0]!,
      source: "agent-" + i,
    }));
    const summary = buildRecapSummary(VIEWER, { ...SAMPLE_DAILY, days }, 2026);
    expect(summary.agents).toHaveLength(8);
    expect(summary.multiAgentDays).toBe(1);
    expect(summary.activeDays).toBe(1);
    expect(summary.models).toMatchObject([{ model: "claude-opus-5", spendUsd: 1600 }]);
    expect(summary.topSpendDays[0]?.totalUsd).toBe(1600);
  });

  it("ranks spend and tokens independently and includes all tied spend peaks", () => {
    const days = [
      { ...SAMPLE_DAILY.days[0]!, date: "2026-02-01", spendUsd: 400 },
      { ...SAMPLE_DAILY.days[1]!, date: "2026-02-01", spendUsd: 100 },
      { ...SAMPLE_DAILY.days[2]!, date: "2026-05-01", spendUsd: 300 },
      { ...SAMPLE_DAILY.days[3]!, date: "2026-12-31", spendUsd: 500 },
    ];
    const summary = buildRecapSummary(VIEWER, { ...SAMPLE_DAILY, days }, 2026);
    expect(summary.peakSpendMonths).toEqual([1, 11]);
    expect(summary.monthComparison?.peak).toBe(4);
    expect(summary.monthlySpend[1]).toBe(500);
    expect(summary.topSpendDays.map((day) => day.date)).toEqual([
      "2026-02-01",
      "2026-12-31",
      "2026-05-01",
    ]);
    expect(summary.dailySeries[1]?.date).toBe("2026-05-01");
  });

  it("compares the token peak with the longest opening stretch it beat or the runner-up", () => {
    const compare = (...values: number[]) =>
      buildRecapSummary(
        VIEWER,
        {
          ...SAMPLE_DAILY,
          days: values.map((totalTokens, i) => ({
            ...SAMPLE_DAILY.days[0]!,
            date: `2026-0${i + 1}-01`,
            totalTokens,
            outputTokens: 0,
          })),
        },
        2026,
      ).monthComparison;
    expect(compare(5, 4, 6, 15)).toEqual({ peak: 3, from: 0, to: 1, tokens: 9 });
    expect(compare(0, 4, 6, 15)).toEqual({ peak: 3, from: 1, to: 2, tokens: 10 });
    expect(compare(15, 4, 6)).toEqual({ peak: 0, from: 2, to: 2, tokens: 6 });
    expect(compare(15, 15, 6)).toEqual({ peak: 0, from: 1, to: 1, tokens: 15 });
  });

  it("combines agents before choosing monthly winners and breaks runs on missing months", () => {
    const row = (date: string, key: string, totalTokens: number, source = "codex") => ({
      date,
      key,
      source,
      totalTokens,
      outputTokens: 0,
      spendUsd: 0,
    });
    const days = [
      row("2026-04-01", "a", 1),
      row("2026-02-01", "b", 3),
      row("2026-02-01", "a", 3),
      row("2026-01-01", "b", 4),
      row("2026-01-01", "a", 2),
      row("2026-01-01", "a", 3, "claude"),
    ];
    const summary = buildRecapSummary(VIEWER, { ...SAMPLE_DAILY, days }, 2026);
    expect(summary.modelRuns).toMatchObject([
      { model: "a", from: 0, to: 1 },
      { model: "a", from: 3, to: 3 },
    ]);
    expect(summary.topModelChanges).toBe(0);
    expect(summary.multiAgentDays).toBe(1);
    expect(summary.halfwayDate).toBe("2026-01-01");
  });

  it("counts a returning monthly leader as another top model change", () => {
    const days = ["a", "b", "b", "a"].map((key, i) => ({
      ...SAMPLE_DAILY.days[0]!,
      key,
      date: `2026-0${i + 1}-01`,
    }));
    const summary = buildRecapSummary(VIEWER, { ...SAMPLE_DAILY, days }, 2026);
    expect(summary.topModelChanges).toBe(2);
  });

  it("keeps the first tied streak across leap day and handles an exact halfway point", () => {
    const days = ["03-05", "02-29", "03-01", "03-04"].map((day) => ({
      ...SAMPLE_DAILY.days[0]!,
      date: `2024-${day}`,
    }));
    const summary = buildRecapSummary(VIEWER, { ...SAMPLE_DAILY, days }, 2024);
    expect(summary.streak).toEqual({
      start: "2024-02-29",
      end: "2024-03-01",
      days: 2,
      tokens: 500_000_000,
    });
    expect(summary.halfwayDate).toBe("2024-03-01");
  });

  it("formats civil dates without timezone drift", () => {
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
