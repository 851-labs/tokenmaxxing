import {
  STATS_OTHER_MODEL_KEY,
  type ProfileDailyRow,
  type StatsResponse,
} from "@tokenmaxxing/api-contract";

import { agentLabel } from "./agents";
import { addDays, weekdayMondayFirst } from "./dates";
import { formatInteger, formatUsd } from "./format";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

type Usage = { date: string; totalTokens: number; spendUsd: number };
type WrappedBar = { label: string; value: number };

type WrappedRecap = ReturnType<typeof summarizeUsage> & {
  agents: WrappedBar[];
  models: WrappedBar[];
  monthlyModels: Map<string, number>[];
  users?: number;
  lifetimeSessions?: number;
};

function decemberYear(now: Date): number | null {
  return now.getUTCMonth() === 11 ? now.getUTCFullYear() : null;
}

function inYear(date: string, year: number): boolean {
  return Number(date.slice(0, 4)) === year;
}

function addTokens(totals: Map<string, number>, key: string, tokens: number) {
  totals.set(key, (totals.get(key) ?? 0) + tokens);
}

function topBars(
  totals: Map<string, number>,
  limit: number,
  labelOf = (key: string) => key,
): WrappedBar[] {
  return Array.from(totals, ([key, value]) => ({ label: labelOf(key), value }))
    .filter((entry) => entry.value > 0)
    .sort((left, right) => right.value - left.value || left.label.localeCompare(right.label, "en"))
    .slice(0, limit);
}

function summarizeUsage(rows: readonly Usage[], year: number) {
  const months = MONTHS.map((label) => ({ label, value: 0 }));
  const weekdays = WEEKDAYS.map((label) => ({ label, value: 0 }));
  const tokensByDay = new Map<string, number>();
  let totalTokens = 0;
  let spendUsd = 0;
  for (const row of rows) {
    if (!inYear(row.date, year)) continue;
    totalTokens += row.totalTokens;
    spendUsd += row.spendUsd;
    if (row.totalTokens <= 0) continue;
    addTokens(tokensByDay, row.date, row.totalTokens);
    months[Number(row.date.slice(5, 7)) - 1]!.value += row.totalTokens;
    weekdays[weekdayMondayFirst(row.date)]!.value += row.totalTokens;
  }

  const busiestDay = Array.from(tokensByDay).reduce<WrappedBar | null>((best, [date, value]) => {
    return best === null || value > best.value || (value === best.value && date < best.label)
      ? { label: date, value }
      : best;
  }, null);
  let longestStreak = 0;
  let streak = 0;
  let previous = "";
  for (const date of Array.from(tokensByDay.keys()).sort()) {
    streak = previous && addDays(previous, 1) === date ? streak + 1 : 1;
    longestStreak = Math.max(longestStreak, streak);
    previous = date;
  }
  return {
    activeDays: tokensByDay.size,
    longestStreak,
    busiestDay,
    months,
    spendUsd,
    totalTokens,
    weekdays,
    year,
  };
}

const wrappedDayFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

function formatWrappedDay(date: string): string {
  return wrappedDayFormat.format(new Date(date + "T00:00:00Z"));
}

function monthlyModels(rows: readonly (Usage & { key: string })[], year: number) {
  const months = MONTHS.map(() => new Map<string, number>());
  for (const row of rows) {
    if (inYear(row.date, year)) {
      const month = months[Number(row.date.slice(5, 7)) - 1];
      if (month) addTokens(month, row.key, row.totalTokens);
    }
  }
  return months;
}

function profileWrapped(rows: readonly ProfileDailyRow[], year: number): WrappedRecap {
  const models = new Map<string, number>();
  const agents = new Map<string, number>();
  for (const row of rows) {
    if (!inYear(row.date, year)) continue;
    addTokens(models, row.key, row.totalTokens);
    if (row.source !== undefined) addTokens(agents, row.source, row.totalTokens);
  }
  return {
    ...summarizeUsage(rows, year),
    monthlyModels: monthlyModels(rows, year),
    models: topBars(models, 5),
    agents: topBars(agents, 3, agentLabel),
  };
}

function communityWrapped(data: StatsResponse, year: number): WrappedRecap {
  const models = new Map<string, number>();
  const agents = new Map<string, number>();
  for (const row of data.dailyByModel) {
    if (inYear(row.date, year) && row.key !== STATS_OTHER_MODEL_KEY) {
      addTokens(models, row.key, row.totalTokens);
    }
  }
  for (const row of data.dailyBySource) {
    if (inYear(row.date, year) && row.key !== STATS_OTHER_MODEL_KEY) {
      addTokens(agents, row.key, row.totalTokens);
    }
  }
  const range = data.ranges.ytd;
  // The range's distinct user count can include the next local day at New Year.
  const exactYear = range.since === `${year}-01-01` && inYear(data.until, year);
  return {
    ...summarizeUsage(data.daily, year),
    monthlyModels: monthlyModels(data.dailyByModel, year),
    models: topBars(models, 5),
    agents: topBars(agents, 3, agentLabel),
    users: exactYear ? range.totals.userCount : undefined,
  };
}

const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

function wrappedWeekdayName(bars: readonly WrappedBar[], bar: WrappedBar): string {
  return WEEKDAY_NAMES[bars.indexOf(bar)] ?? bar.label;
}

function peakBar(bars: readonly WrappedBar[]): WrappedBar | null {
  return bars.reduce<WrappedBar | null>(
    (peak, bar) => (bar.value > (peak?.value ?? 0) ? bar : peak),
    null,
  );
}

function summaryFacts(recap: WrappedRecap) {
  return [
    { label: "Spend", value: formatUsd(recap.spendUsd) },
    { label: "Active days", value: formatInteger(recap.activeDays) },
    { label: "Top month", value: peakBar(recap.months)?.label ?? "—" },
    {
      label: "Busiest day",
      value: recap.busiestDay ? formatWrappedDay(recap.busiestDay.label) : "—",
    },
    { label: "Top model", value: recap.models[0]?.label ?? "—" },
    { label: "Top agent", value: recap.agents[0]?.label ?? "—" },
  ];
}

function barPercent(bar: WrappedBar, peak: number): number {
  return peak > 0 ? (bar.value / peak) * 100 : 0;
}

export {
  barPercent,
  communityWrapped,
  decemberYear,
  formatWrappedDay,
  peakBar,
  profileWrapped,
  summaryFacts,
  wrappedWeekdayName,
};
export type { WrappedBar, WrappedRecap };
