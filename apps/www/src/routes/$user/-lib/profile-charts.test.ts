import { describe, expect, it } from "vite-plus/test";

import { modelColor } from "../../../components/charts/model-colors";
import {
  agentsBySpend,
  deriveProfileCharts,
  deriveProfileTrendCharts,
  deriveWindowStats,
  rowsForAgent,
  type DailyRange,
  type DailyRow,
} from "./profile-charts";

/** Rows as `groupBy=sourceModel` sends them: one per (date, model, agent). */
function agentRow(date: string, source: string, key: string, spendUsd: number): DailyRow {
  return { date, key, outputTokens: spendUsd, source, spendUsd, totalTokens: spendUsd * 10 };
}

describe("agent filter rows", () => {
  const rows = [
    agentRow("2026-06-19", "claude", "claude-opus-5-5", 8),
    agentRow("2026-06-19", "opencode", "claude-opus-5-5", 2),
    agentRow("2026-06-19", "opencode", "qwen3.8-27b", 1),
    agentRow("2026-06-20", "codex", "gpt-6.1-sol", 8),
    agentRow("2026-06-21", "codex", "gpt-6.1-sol", 3),
  ];

  it("lists the agents with usage, highest spend first, ties by tag", () => {
    expect(agentsBySpend(rows)).toEqual(["codex", "claude", "opencode"]);
    expect(
      agentsBySpend([agentRow("2026-06-19", "pi", "m", 1), agentRow("2026-06-19", "amp", "m", 1)]),
    ).toEqual(["amp", "pi"]);
    // Rows without an agent (a response grouped by model only) offer nothing.
    expect(
      agentsBySpend([
        { date: "2026-06-19", key: "m", outputTokens: 1, spendUsd: 1, totalTokens: 1 },
      ]),
    ).toEqual([]);
  });

  it("sums every agent into one row per (date, model) when unfiltered", () => {
    expect(rowsForAgent(rows, undefined)).toEqual([
      {
        date: "2026-06-19",
        key: "claude-opus-5-5",
        outputTokens: 10,
        spendUsd: 10,
        totalTokens: 100,
      },
      { date: "2026-06-19", key: "qwen3.8-27b", outputTokens: 1, spendUsd: 1, totalTokens: 10 },
      { date: "2026-06-20", key: "gpt-6.1-sol", outputTokens: 8, spendUsd: 8, totalTokens: 80 },
      { date: "2026-06-21", key: "gpt-6.1-sol", outputTokens: 3, spendUsd: 3, totalTokens: 30 },
    ]);
  });

  it("keeps only the selected agent's rows, without the agent tag", () => {
    expect(rowsForAgent(rows, "opencode")).toEqual([
      { date: "2026-06-19", key: "claude-opus-5-5", outputTokens: 2, spendUsd: 2, totalTokens: 20 },
      { date: "2026-06-19", key: "qwen3.8-27b", outputTokens: 1, spendUsd: 1, totalTokens: 10 },
    ]);
    // An agent with no rows in range (an old link) leaves the dashboard empty.
    expect(rowsForAgent(rows, "goose")).toEqual([]);
  });

  it("ranks an agent's models against each other, not the whole profile", () => {
    const range: DailyRange = { firstDate: "2026-06-19", lastDate: "2026-06-21" };

    expect(deriveWindowStats(rowsForAgent(rows, undefined), range).topModel).toBe("gpt-6.1-sol");
    expect(deriveWindowStats(rowsForAgent(rows, "opencode"), range)).toMatchObject({
      activeDays: 1,
      spendUsd: 3,
      topModel: "claude-opus-5-5",
    });
  });
});

describe("deriveProfileCharts", () => {
  it("fills sparse usage rows across the server-provided chart range", () => {
    const range: DailyRange = {
      firstDate: "2026-06-19",
      lastDate: "2026-06-21",
    };
    const rows: DailyRow[] = [
      {
        spendUsd: 12,
        date: "2026-06-19",
        key: "claude-opus-4",
        outputTokens: 200,
        totalTokens: 300,
      },
    ];

    const derived = deriveProfileCharts(rows, range);

    expect(derived.heatmap).toEqual({
      first: "2026-01-01",
      focus: "2026-06-21",
      last: "2026-12-31",
    });
    expect(derived.spend.days.map((day) => [day.date, day.total])).toEqual([
      ["2026-06-19", 12],
      ["2026-06-20", 0],
      ["2026-06-21", 0],
    ]);
    expect(derived.tokens.days.map((day) => [day.date, day.total])).toEqual([
      ["2026-06-19", 300],
      ["2026-06-20", 0],
      ["2026-06-21", 0],
    ]);
    expect(derived.monthlySpend.map((month) => [month.month, month.value])).toEqual([
      ["2026-06", 12],
    ]);
    expect(derived.monthlyTokens.map((month) => [month.month, month.value])).toEqual([
      ["2026-06", 300],
    ]);
  });

  it("renders the heatmap across the full calendar year, opened on the last day", () => {
    const range: DailyRange = {
      firstDate: "2026-01-01",
      lastDate: "2026-06-21",
    };

    const derived = deriveProfileCharts([], range);

    expect(derived.heatmap).toEqual({
      first: "2026-01-01",
      focus: "2026-06-21",
      last: "2026-12-31",
    });
    expect(derived.spend.days.at(0)?.date).toBe("2026-01-01");
    expect(derived.spend.days.at(-1)?.date).toBe("2026-06-21");
  });

  it("renders every month from range start through range end", () => {
    const range: DailyRange = {
      firstDate: "2026-01-01",
      lastDate: "2026-06-21",
    };

    const derived = deriveProfileCharts([], range);

    const months = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
    expect(derived.monthlySpend.map((month) => month.month)).toEqual(months);
    expect(derived.monthlyTokens.map((month) => month.month)).toEqual(months);
  });

  it("uses raw model names as separate series", () => {
    const range: DailyRange = {
      firstDate: "2026-06-21",
      lastDate: "2026-06-21",
    };
    const rows: DailyRow[] = [
      dailyRow({ spendUsd: 20, key: "claude-opus-4-8", totalTokens: 200 }),
      dailyRow({ spendUsd: 10, key: "claude-opus-4-7", totalTokens: 100 }),
    ];

    const derived = deriveProfileCharts(rows, range);

    expect(derived.spend.legend.map((entry) => entry.series)).toEqual([
      "claude-opus-4-8",
      "claude-opus-4-7",
    ]);
    expect(
      derived.spend.days[0]?.segments
        .filter((segment) => segment.value > 0)
        .map((segment) => [segment.series, segment.value]),
    ).toEqual([
      ["claude-opus-4-8", 20],
      ["claude-opus-4-7", 10],
    ]);
  });

  it("sums monthly tokens by model across years and fills months without usage", () => {
    const range: DailyRange = { firstDate: "2025-12-01", lastDate: "2026-02-28" };
    const rows: DailyRow[] = [
      { ...dailyRow({ spendUsd: 10, key: "a", totalTokens: 100 }), date: "2025-12-01" },
      { ...dailyRow({ spendUsd: 20, key: "a", totalTokens: 200 }), date: "2025-12-31" },
      { ...dailyRow({ spendUsd: 5, key: "b", totalTokens: 400 }), date: "2025-12-31" },
      { ...dailyRow({ spendUsd: 1, key: "b", totalTokens: 50 }), date: "2026-02-01" },
    ];

    const derived = deriveProfileCharts(rows, range);

    expect(derived.heatmap.first).toBe("2025-12-01");
    expect(derived.monthlyTokens.map((month) => [month.month, month.value])).toEqual([
      ["2025-12", 700],
      ["2026-01", 0],
      ["2026-02", 50],
    ]);
    expect(
      derived.monthlyTokens.map((month) =>
        month.segments.map((segment) => [segment.series, segment.value]),
      ),
    ).toEqual([
      [
        ["b", 400],
        ["a", 300],
      ],
      [
        ["b", 0],
        ["a", 0],
      ],
      [
        ["b", 50],
        ["a", 0],
      ],
    ]);
  });

  it("colors models by identity, the same as /stats, across every chart", () => {
    const range: DailyRange = { firstDate: "2026-06-21", lastDate: "2026-06-21" };
    const rows: DailyRow[] = [
      dailyRow({ spendUsd: 20, key: "claude-opus-5", totalTokens: 100 }),
      dailyRow({ spendUsd: 10, key: "gpt-5.6-sol", totalTokens: 300 }),
    ];

    const derived = deriveProfileCharts(rows, range);
    const segments = [
      ...derived.spend.legend,
      ...derived.tokens.legend,
      ...(derived.segmentsByDate.get("2026-06-21") ?? []),
      ...(derived.monthlySpend[0]?.segments ?? []),
      ...(derived.monthlyTokens[0]?.segments ?? []),
    ];

    expect(segments).toHaveLength(10);
    for (const segment of segments) {
      expect(segment.color, segment.series).toBe(modelColor(segment.series));
    }
  });

  it("collapses only models below the chart limit into Other", () => {
    const range: DailyRange = {
      firstDate: "2026-06-21",
      lastDate: "2026-06-21",
    };
    const rows = Array.from({ length: 11 }, (_, index) =>
      dailyRow({
        spendUsd: 11 - index,
        key: `model-${String(index + 1).padStart(2, "0")}`,
        totalTokens: (index + 1) * 10,
      }),
    );

    const derived = deriveProfileCharts(rows, range);

    expect(derived.spend.legend.map((entry) => entry.series)).toEqual([
      "model-01",
      "model-02",
      "model-03",
      "model-04",
      "model-05",
      "model-06",
      "model-07",
      "model-08",
      "model-09",
      "Other",
    ]);
    expect(
      derived.spend.days[0]?.segments.find((segment) => segment.series === "Other")?.value,
    ).toBe(3);
    expect(derived.monthlyTokens[0]?.value).toBe(660);
    expect(derived.monthlyTokens[0]?.segments.map((segment) => segment.series)).toEqual([
      "model-11",
      "model-10",
      "model-09",
      "model-08",
      "model-07",
      "model-06",
      "model-05",
      "model-04",
      "model-03",
      "Other",
    ]);
    expect(
      derived.monthlyTokens[0]?.segments.find((segment) => segment.series === "Other")?.value,
    ).toBe(30);
  });

  it("buckets spend by Monday-first weekday from the opaque date key", () => {
    const range: DailyRange = { firstDate: "2026-06-15", lastDate: "2026-06-21" };
    const rows: DailyRow[] = [
      { ...dailyRow({ spendUsd: 5, key: "a", totalTokens: 1 }), date: "2026-06-15" }, // Monday
      { ...dailyRow({ spendUsd: 7, key: "a", totalTokens: 1 }), date: "2026-06-21" }, // Sunday
    ];

    expect(deriveProfileCharts(rows, range).spendByWeekday).toEqual([5, 0, 0, 0, 0, 0, 7]);
  });

  it("builds heatmap tooltip segments only for days with usage", () => {
    const range: DailyRange = { firstDate: "2026-06-20", lastDate: "2026-06-21" };
    const rows = [dailyRow({ spendUsd: 4, key: "claude-opus-4-8", totalTokens: 10 })];

    const derived = deriveProfileCharts(rows, range);

    expect([...derived.segmentsByDate.keys()]).toEqual(["2026-06-21"]);
    expect(derived.segmentsByDate.get("2026-06-21")).toEqual([
      { color: expect.any(String), series: "claude-opus-4-8", value: 4 },
    ]);
    expect(derived.spendByDate.get("2026-06-21")).toBe(4);
  });
});

describe("deriveProfileTrendCharts", () => {
  const range: DailyRange = { firstDate: "2026-01-01", lastDate: "2026-11-03" };

  it("keeps short timeframes daily", () => {
    const month = deriveProfileTrendCharts([], range, "1m");
    expect(month.bucketDays).toBe(1);
    expect(month.spend.days).toHaveLength(30);

    const trends = deriveProfileTrendCharts([], range, "2m");
    expect(trends.bucketDays).toBe(1);
    expect(trends.spend.days).toHaveLength(60);
    expect(trends.spend.days.at(-1)).toMatchObject({ date: "2026-11-03", endDate: "2026-11-03" });
  });

  it("sums long timeframes into equal N-day bars ending on the last day", () => {
    const rows = [
      { ...dailyRow({ key: "claude-opus-5-5", spendUsd: 2, totalTokens: 20 }), date: "2026-11-03" },
      { ...dailyRow({ key: "claude-opus-5-5", spendUsd: 3, totalTokens: 30 }), date: "2026-10-30" },
      { ...dailyRow({ key: "gpt-5.5", spendUsd: 5, totalTokens: 50 }), date: "2026-10-29" },
      { ...dailyRow({ key: "gpt-5.5", spendUsd: 100, totalTokens: 1 }), date: "2025-12-31" },
    ];

    const trends = deriveProfileTrendCharts(rows, range, "ytd");

    // 307 days in at most 62 bars: 5-day bars, the oldest one partial.
    expect(trends.bucketDays).toBe(5);
    expect(trends.spend.days).toHaveLength(62);
    expect(trends.spend.days.at(0)).toMatchObject({ date: "2026-01-01", endDate: "2026-01-02" });
    expect(trends.spend.days.at(-1)).toMatchObject({
      date: "2026-10-30",
      endDate: "2026-11-03",
      total: 5,
    });
    expect(trends.spend.days.at(-2)).toMatchObject({
      date: "2026-10-25",
      endDate: "2026-10-29",
      total: 5,
    });
    // Rows outside the window never reach the bars or the legend.
    expect(trends.spend.legend.map((entry) => [entry.series, entry.percent])).toEqual([
      ["claude-opus-5-5", 50],
      ["gpt-5.5", 50],
    ]);
  });
});

describe("deriveWindowStats", () => {
  it("sums only the window's rows and ranks the top model by spend", () => {
    const rows = [
      { ...dailyRow({ key: "gpt-5.5", spendUsd: 100, totalTokens: 1_000 }), date: "2026-10-01" },
      { ...dailyRow({ key: "claude-opus-5-5", spendUsd: 3, totalTokens: 30 }), date: "2026-11-02" },
      { ...dailyRow({ key: "gpt-5.5", spendUsd: 2, totalTokens: 20 }), date: "2026-11-02" },
      { ...dailyRow({ key: "gpt-5.5", spendUsd: 0, totalTokens: 0 }), date: "2026-11-03" },
    ];

    expect(deriveWindowStats(rows, { firstDate: "2026-11-01", lastDate: "2026-11-03" })).toEqual({
      activeDays: 2,
      spendUsd: 5,
      topModel: "claude-opus-5-5",
      totalTokens: 50,
    });
  });

  it("reports no top model for a window without usage", () => {
    expect(deriveWindowStats([], { firstDate: "2026-11-01", lastDate: "2026-11-03" })).toEqual({
      activeDays: 0,
      spendUsd: 0,
      topModel: null,
      totalTokens: 0,
    });
  });
});

function dailyRow({
  spendUsd,
  key,
  totalTokens,
}: {
  spendUsd: number;
  key: string;
  totalTokens: number;
}): DailyRow {
  return {
    spendUsd,
    date: "2026-06-21",
    key,
    outputTokens: 0,
    totalTokens,
  };
}
