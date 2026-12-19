import type { ProfileDailyResponse, ProfileResponse } from "@tokenmaxxing/api-contract";

import { assignModelColors } from "../components/charts/model-colors";
import { agentLabel } from "./agents";
import { dayNumber, weekdayMondayFirst, weekdaySundayFirst } from "./dates";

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

const WEEKDAYS_MONDAY_FIRST = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

interface WrappedModelRow {
  color: string;
  model: string;
  sharePct: number;
  spendUsd: number;
  totalTokens: number;
}

interface WrappedAgentRow {
  activeDays: number;
  label: string;
  sharePct: number;
  source: string;
  spendUsd: number;
  totalTokens: number;
}

interface WrappedDailySegment {
  color: string;
  model: string;
  usd: number;
}

interface WrappedDailyPoint {
  date: string;
  month: string;
  segments: WrappedDailySegment[];
  totalTokens: number;
  totalUsd: number;
}

interface WrappedSummary {
  activeDays: number;
  agents: WrappedAgentRow[];
  avatarUrl: string | null;
  busiestMonth: {
    index: number;
    name: string;
    spendUsd: number;
  };
  dailySeries: WrappedDailyPoint[];
  inputAndCacheTokens: number;
  leaderboardRank: number | null;
  login: string;
  longestStreakDays: number;
  models: WrappedModelRow[];
  monthlySpend: number[];
  outputTokens: number;
  peakDay: {
    date: string;
    fullDateLabel: string;
    spendUsd: number;
    topModel: string | null;
    totalTokens: number;
  } | null;
  peakWeekday: {
    index: number;
    name: string;
    sharePct: number;
    spendUsd: number;
  };
  sessionCount: number;
  totalSpendUsd: number;
  totalTokens: number;
  weekdaySpend: number[];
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

/** Longest consecutive run of active YYYY-MM-DD keys using integer day arithmetic. */
function longestStreakFromDates(sortedDates: readonly string[]): number {
  if (sortedDates.length === 0) {
    return 0;
  }
  let best = 1;
  let current = 1;
  let prevDay = dayNumber(sortedDates[0]!);
  for (let index = 1; index < sortedDates.length; index += 1) {
    const nextDay = dayNumber(sortedDates[index]!);
    if (nextDay === prevDay + 1) {
      current += 1;
      if (current > best) {
        best = current;
      }
    } else if (nextDay > prevDay + 1) {
      current = 1;
    }
    prevDay = nextDay;
  }

  return best;
}

/**
 * Resolves the target Wrapped year: explicit year if given, otherwise the
 * latest calendar year with recorded daily usage, or the current UTC year.
 */
function resolveWrappedYear(daily: ProfileDailyResponse, preferredYear?: number): number {
  if (preferredYear !== undefined) {
    return preferredYear;
  }
  let latest = 0;
  for (const row of daily.days) {
    const year = Number(row.date.slice(0, 4));
    if (year > latest) {
      latest = year;
    }
  }

  return latest > 0 ? latest : new Date().getUTCFullYear();
}

/**
 * Derives the complete Wrapped summary from real ProfileResponse +
 * ProfileDailyResponse (`groupBy=sourceModel`) payloads.
 */
function buildWrappedSummary(
  profile: ProfileResponse,
  daily: ProfileDailyResponse,
  preferredYear?: number,
): WrappedSummary {
  const year = resolveWrappedYear(daily, preferredYear);
  const yearPrefix = `${year}-`;
  const rows = daily.days.filter((row) => row.date.startsWith(yearPrefix));

  let totalSpendUsd = 0;
  let totalTokens = 0;
  let outputTokens = 0;

  const monthlySpend = Array.from({ length: 12 }, () => 0);
  const weekdaySpend = Array.from({ length: 7 }, () => 0);

  const byModel = new Map<string, { spendUsd: number; totalTokens: number }>();
  const byAgent = new Map<string, { dates: Set<string>; spendUsd: number; totalTokens: number }>();
  const byDate = new Map<
    string,
    { byModelUsd: Map<string, number>; totalTokens: number; totalUsd: number }
  >();

  for (const row of rows) {
    totalSpendUsd += row.spendUsd;
    totalTokens += row.totalTokens;
    outputTokens += row.outputTokens;

    const monthIdx = Number(row.date.slice(5, 7)) - 1;
    if (monthIdx >= 0 && monthIdx < 12) {
      monthlySpend[monthIdx] = (monthlySpend[monthIdx] ?? 0) + row.spendUsd;
    }
    const dow = weekdayMondayFirst(row.date);
    weekdaySpend[dow] = (weekdaySpend[dow] ?? 0) + row.spendUsd;

    const modelEntry = byModel.get(row.key) ?? { spendUsd: 0, totalTokens: 0 };
    modelEntry.spendUsd += row.spendUsd;
    modelEntry.totalTokens += row.totalTokens;
    byModel.set(row.key, modelEntry);

    const source = row.source ?? "unknown";
    const agentEntry = byAgent.get(source) ?? {
      dates: new Set<string>(),
      spendUsd: 0,
      totalTokens: 0,
    };
    agentEntry.spendUsd += row.spendUsd;
    agentEntry.totalTokens += row.totalTokens;
    agentEntry.dates.add(row.date);
    byAgent.set(source, agentEntry);

    const dayEntry = byDate.get(row.date) ?? {
      byModelUsd: new Map<string, number>(),
      totalTokens: 0,
      totalUsd: 0,
    };
    dayEntry.totalUsd += row.spendUsd;
    dayEntry.totalTokens += row.totalTokens;
    dayEntry.byModelUsd.set(row.key, (dayEntry.byModelUsd.get(row.key) ?? 0) + row.spendUsd);
    byDate.set(row.date, dayEntry);
  }

  const sortedModels = [...byModel.entries()].sort((a, b) => b[1].spendUsd - a[1].spendUsd);
  const topModelNames = sortedModels.slice(0, 9).map(([name]) => name);
  const colorMap = assignModelColors([topModelNames]);

  const models: WrappedModelRow[] = sortedModels.slice(0, 5).map(([model, stats]) => ({
    color: colorMap.get(model) ?? "#8b919c",
    model,
    sharePct: totalSpendUsd > 0 ? (stats.spendUsd / totalSpendUsd) * 100 : 0,
    spendUsd: stats.spendUsd,
    totalTokens: stats.totalTokens,
  }));

  const agents: WrappedAgentRow[] = [...byAgent.entries()]
    .sort((a, b) => b[1].spendUsd - a[1].spendUsd)
    .slice(0, 6)
    .map(([source, stats]) => ({
      activeDays: stats.dates.size,
      label: agentLabel(source),
      sharePct: totalSpendUsd > 0 ? (stats.spendUsd / totalSpendUsd) * 100 : 0,
      source,
      spendUsd: stats.spendUsd,
      totalTokens: stats.totalTokens,
    }));

  const sortedDates = [...byDate.keys()].sort();
  let peakDate: string | null = null;
  let peakUsd = -1;
  for (const date of sortedDates) {
    const entry = byDate.get(date)!;
    if (entry.totalUsd > peakUsd) {
      peakUsd = entry.totalUsd;
      peakDate = date;
    }
  }

  let peakDay: WrappedSummary["peakDay"] = null;
  if (peakDate !== null) {
    const entry = byDate.get(peakDate)!;
    const topModelEntry = [...entry.byModelUsd.entries()].sort((a, b) => b[1] - a[1])[0];
    peakDay = {
      date: peakDate,
      fullDateLabel: formatFullDayLabel(peakDate),
      spendUsd: entry.totalUsd,
      topModel: topModelEntry?.[0] ?? null,
      totalTokens: entry.totalTokens,
    };
  }

  const dailySeries: WrappedDailyPoint[] = sortedDates.map((date) => {
    const entry = byDate.get(date)!;
    const monthIdx = Number(date.slice(5, 7)) - 1;
    const segments: WrappedDailySegment[] = [...entry.byModelUsd.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([model, usd]) => ({
        color: colorMap.get(model) ?? "#8b919c",
        model,
        usd,
      }));
    return {
      date,
      month: (MONTHS_LONG[monthIdx] ?? "").slice(0, 3),
      segments,
      totalTokens: entry.totalTokens,
      totalUsd: entry.totalUsd,
    };
  });

  let busiestMonthIdx = 0;
  for (let index = 1; index < monthlySpend.length; index += 1) {
    if ((monthlySpend[index] ?? 0) > (monthlySpend[busiestMonthIdx] ?? 0)) {
      busiestMonthIdx = index;
    }
  }

  let peakWeekdayIdx = 0;
  for (let index = 1; index < weekdaySpend.length; index += 1) {
    if ((weekdaySpend[index] ?? 0) > (weekdaySpend[peakWeekdayIdx] ?? 0)) {
      peakWeekdayIdx = index;
    }
  }

  const longestStreakDays =
    sortedDates.length > 0 ? longestStreakFromDates(sortedDates) : profile.stats.longestStreakDays;

  return {
    activeDays: sortedDates.length,
    agents,
    avatarUrl: profile.user.avatarUrl,
    busiestMonth: {
      index: busiestMonthIdx,
      name: MONTHS_LONG[busiestMonthIdx] ?? "January",
      spendUsd: monthlySpend[busiestMonthIdx] ?? 0,
    },
    dailySeries,
    inputAndCacheTokens: Math.max(0, totalTokens - outputTokens),
    leaderboardRank: profile.stats.leaderboardRank,
    login: profile.user.login,
    longestStreakDays,
    models,
    monthlySpend,
    outputTokens,
    peakDay,
    peakWeekday: {
      index: peakWeekdayIdx,
      name: WEEKDAYS_MONDAY_FIRST[peakWeekdayIdx] ?? "Monday",
      sharePct: totalSpendUsd > 0 ? ((weekdaySpend[peakWeekdayIdx] ?? 0) / totalSpendUsd) * 100 : 0,
      spendUsd: weekdaySpend[peakWeekdayIdx] ?? 0,
    },
    sessionCount: profile.stats.sessionCount,
    totalSpendUsd,
    totalTokens,
    weekdaySpend,
    year,
  };
}

/** Models that actually appear in `series`, ordered by total spend descending. */
function getSeriesLegendModels(
  series: readonly WrappedDailyPoint[],
): { color: string; model: string; usd: number }[] {
  const totals = new Map<string, { color: string; usd: number }>();
  for (const day of series) {
    for (const seg of day.segments) {
      const existing = totals.get(seg.model);
      if (existing === undefined) {
        totals.set(seg.model, { color: seg.color, usd: seg.usd });
      } else {
        existing.usd += seg.usd;
      }
    }
  }

  return [...totals.entries()]
    .map(([model, info]) => ({ color: info.color, model, usd: info.usd }))
    .sort((a, b) => b.usd - a.usd);
}

export {
  buildWrappedSummary,
  formatFullDayLabel,
  getIdenticonGrid,
  getSeriesLegendModels,
  longestStreakFromDates,
  resolveWrappedYear,
};

export type {
  WrappedAgentRow,
  WrappedDailyPoint,
  WrappedDailySegment,
  WrappedModelRow,
  WrappedSummary,
};
