import type { ProfileDailyResponse, ProfileIdentityResponse } from "@tokenmaxxing/api-contract";

import { assignModelColors } from "../components/charts/model-colors";
import { agentLabel } from "./agents";
import { dayNumber, weekdaySundayFirst } from "./dates";

const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const WEEKDAYS_SUNDAY_FIRST = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

interface MonthComparison {
  peak: number;
  from: number;
  to: number;
  tokens: number;
}

interface ModelRun {
  model: string;
  from: number;
  to: number;
}

interface Streak {
  start: string;
  end: string;
  days: number;
  tokens: number;
}

interface RecapModelRow {
  color: string;
  model: string;
  sharePct: number;
  spendUsd: number;
  totalTokens: number;
}

interface RecapAgentRow {
  label: string;
  sharePct: number;
  source: string;
  totalTokens: number;
}

interface RecapDailyPoint {
  date: string;
  totalTokens: number;
  totalUsd: number;
}

interface RecapSummary {
  activeDays: number;
  agents: RecapAgentRow[];
  avatarUrl: string | null;
  monthComparison: MonthComparison | null;
  monthlyTokens: number[];
  monthlySpend: number[];
  peakSpendMonths: number[];
  modelCount: number;
  modelRuns: (ModelRun & { color: string })[];
  topModelChanges: number;
  multiAgentDays: number;
  halfwayDate: string | null;
  streak: Streak | null;
  dailySeries: RecapDailyPoint[];
  daysInYear: number;
  inputAndCacheTokens: number;
  leaderboardRank: number | null;
  login: string;
  longestStreakDays: number;
  models: RecapModelRow[];
  outputTokens: number;
  topSpendDays: RecapDailyPoint[];
  totalSpendUsd: number;
  totalTokens: number;
  year: number;
}

/** Deterministic 5x5 mirrored identicon fallback when a user has no avatarUrl. */
function getIdenticonGrid(handle: string): boolean[][] {
  let hash = 2_166_136_261;
  for (let index = 0; index < handle.length; index += 1) {
    hash ^= handle.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  const bits = hash >>> 0;
  const grid: boolean[][] = [];
  for (let row = 0; row < 5; row += 1) {
    const line: boolean[] = [];
    for (let col = 0; col < 5; col += 1) {
      const mirrored = col < 3 ? col : 4 - col;
      const bitIndex = (row * 3 + mirrored) % 24;
      line.push(((bits >>> bitIndex) & 1) === 1);
    }
    grid.push(line);
  }
  if (grid.every((row) => row.every((cell) => !cell))) {
    const centerRow = grid[2];
    if (centerRow !== undefined) {
      centerRow[2] = true;
    }
  }

  return grid;
}

/** Formats an opaque YYYY-MM-DD key as "Sunday, July 26" without Date timezone drift. */
function formatFullDayLabel(date: string): string {
  const monthIdx = Number(date.slice(5, 7)) - 1;
  const day = Number(date.slice(8, 10));
  const weekday = WEEKDAYS_SUNDAY_FIRST[weekdaySundayFirst(date)] ?? "";
  const month = MONTHS_LONG[monthIdx] ?? "";

  return `${weekday}, ${month} ${day}`;
}

/** Keep the earliest run on a tie, even if the later one used more tokens. */
function longestStreak(series: readonly RecapDailyPoint[]): Streak | null {
  let best: Streak | null = null;
  let run: Streak | null = null;
  for (const { date, totalTokens } of series) {
    if (!run || dayNumber(date) !== dayNumber(run.end) + 1) {
      run = { start: date, end: date, days: 0, tokens: 0 };
    }
    run.end = date;
    run.days++;
    run.tokens += totalTokens;
    if (!best || run.days > best.days) best = run;
  }
  return best;
}

/** Compare the peak with the longest opening stretch it beat, or the runner-up. */
function compareMonths(totals: readonly number[]): MonthComparison | null {
  const active = totals.flatMap((value, i) => (value > 0 ? [i] : []));
  const [peak, second] = [...active].sort((a, b) => totals[b]! - totals[a]!);
  if (peak === undefined || second === undefined) return null;
  const from = active[0]!;
  let tokens = 0;
  let to = from;
  for (const index of active) {
    const sum = tokens + totals[index]!;
    if (index === peak || sum >= totals[peak]!) break;
    tokens = sum;
    to = index;
  }
  return to > from
    ? { peak, from, to, tokens }
    : { peak, from: second, to: second, tokens: totals[second]! };
}

/** A missing month interrupts a run. Break ties by model name. */
function monthlyLeaders(months: readonly Map<string, number>[]) {
  const runs: ModelRun[] = [];
  months.forEach((counts, index) => {
    const winner = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0];
    if (!winner) return;
    const model = winner[0];
    const previous = runs.at(-1);
    if (previous?.model === model && previous.to === index - 1) previous.to = index;
    else runs.push({ model, from: index, to: index });
  });
  return runs;
}

/** The signed-in viewer and their daily rows and rank for the Recap year. */
function buildRecapSummary(
  viewer: ProfileIdentityResponse,
  daily: ProfileDailyResponse,
  year: number,
): RecapSummary {
  const yearPrefix = `${year}-`;
  const rows = daily.days.filter((row) => row.date.startsWith(yearPrefix) && row.totalTokens > 0);

  let totalSpendUsd = 0;
  let totalTokens = 0;
  let outputTokens = 0;

  const monthlyTokens = Array<number>(12).fill(0);
  const monthlySpend = Array<number>(12).fill(0);
  const monthlyModels = Array.from({ length: 12 }, () => new Map<string, number>());

  const byModel = new Map<string, { spendUsd: number; totalTokens: number }>();
  const byAgent = new Map<string, number>();
  const byDate = new Map<string, { agents: Set<string>; totalTokens: number; totalUsd: number }>();

  for (const row of rows) {
    totalSpendUsd += row.spendUsd;
    totalTokens += row.totalTokens;
    outputTokens += row.outputTokens;

    const monthIdx = Number(row.date.slice(5, 7)) - 1;
    if (monthIdx >= 0 && monthIdx < 12) {
      monthlyTokens[monthIdx] = monthlyTokens[monthIdx]! + row.totalTokens;
      monthlySpend[monthIdx] = monthlySpend[monthIdx]! + row.spendUsd;
      const counts = monthlyModels[monthIdx]!;
      counts.set(row.key, (counts.get(row.key) ?? 0) + row.totalTokens);
    }

    const modelEntry = byModel.get(row.key) ?? { spendUsd: 0, totalTokens: 0 };
    modelEntry.spendUsd += row.spendUsd;
    modelEntry.totalTokens += row.totalTokens;
    byModel.set(row.key, modelEntry);

    const source = row.source ?? "unknown";
    byAgent.set(source, (byAgent.get(source) ?? 0) + row.totalTokens);

    const dayEntry = byDate.get(row.date) ?? {
      agents: new Set<string>(),
      totalTokens: 0,
      totalUsd: 0,
    };
    dayEntry.agents.add(source);
    dayEntry.totalUsd += row.spendUsd;
    dayEntry.totalTokens += row.totalTokens;
    byDate.set(row.date, dayEntry);
  }

  const sortedModels = [...byModel.entries()].sort(
    (a, b) => b[1].spendUsd - a[1].spendUsd || b[1].totalTokens - a[1].totalTokens,
  );
  const topModelNames = sortedModels.slice(0, 9).map(([name]) => name);
  const leaders = monthlyLeaders(monthlyModels);
  // The recap shows the monthly winners together with the top model by spend.
  const colorMap = assignModelColors([
    topModelNames,
    [...leaders.map((run) => run.model), ...topModelNames.slice(0, 1)],
  ]);
  const modelRuns = leaders.map((run) => ({ ...run, color: colorMap.get(run.model) ?? "#8b919c" }));

  const models: RecapModelRow[] = sortedModels.slice(0, 5).map(([model, stats]) => ({
    color: colorMap.get(model) ?? "#8b919c",
    model,
    sharePct: totalSpendUsd > 0 ? (stats.spendUsd / totalSpendUsd) * 100 : 0,
    spendUsd: stats.spendUsd,
    totalTokens: stats.totalTokens,
  }));

  const agents: RecapAgentRow[] = [...byAgent.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([source, tokens]) => ({
      label: agentLabel(source),
      sharePct: (tokens / totalTokens) * 100,
      source,
      totalTokens: tokens,
    }));

  const sortedDates = [...byDate.keys()].sort();
  const dailySeries: RecapDailyPoint[] = sortedDates.map((date) => {
    const entry = byDate.get(date)!;
    return {
      date,
      totalTokens: entry.totalTokens,
      totalUsd: entry.totalUsd,
    };
  });

  // The daily series stays chronological for the streak and cumulative chart.
  const topSpendDays = dailySeries
    .filter((day) => day.totalUsd > 0)
    .sort((a, b) => b.totalUsd - a.totalUsd)
    .slice(0, 3);
  const peakSpend = Math.max(...monthlySpend);
  const peakSpendMonths = monthlySpend.flatMap((spend, index) =>
    spend > 0 && spend === peakSpend ? [index] : [],
  );

  const streak = longestStreak(dailySeries);
  // A gap breaks a run, but only a different winner counts as a change.
  const topModelChanges = modelRuns.filter(
    (run, i) => i > 0 && run.model !== modelRuns[i - 1]?.model,
  ).length;
  let cumulative = 0;
  const halfwayDate =
    dailySeries.find((day) => {
      cumulative += day.totalTokens;
      return cumulative >= totalTokens / 2;
    })?.date ?? null;

  return {
    activeDays: sortedDates.length,
    agents,
    avatarUrl: viewer.avatarUrl,
    monthComparison: compareMonths(monthlyTokens),
    monthlyTokens,
    monthlySpend,
    peakSpendMonths,
    modelCount: byModel.size,
    modelRuns,
    topModelChanges,
    multiAgentDays: [...byDate.values()].filter((day) => day.agents.size > 1).length,
    halfwayDate,
    streak,
    dailySeries,
    daysInYear: dayNumber(`${year + 1}-01-01`) - dayNumber(`${year}-01-01`),
    inputAndCacheTokens: Math.max(0, totalTokens - outputTokens),
    leaderboardRank: daily.leaderboardRank ?? null,
    login: viewer.login,
    longestStreakDays: streak?.days ?? 0,
    models,
    outputTokens,
    topSpendDays,
    totalSpendUsd,
    totalTokens,
    year,
  };
}

export { buildRecapSummary, formatFullDayLabel, getIdenticonGrid, MONTHS_LONG };

export type { RecapAgentRow, RecapDailyPoint, RecapModelRow, RecapSummary };
