import { shiftDayKey } from "./date-key";
import { USAGE_RANGE_DAYS, UsageRangeId, type ProfileDailyRange } from "./schemas";

function usageRangeStart(lastDate: string, range: UsageRangeId): string {
  const days = USAGE_RANGE_DAYS[range];
  return days === null ? `${lastDate.slice(0, 4)}-01-01` : shiftDayKey(lastDate, -(days - 1));
}

/** A single read must cover both YTD and trailing windows that cross Jan 1. */
function usageHistoryStart(today: string): string {
  let first = today;
  for (const range of UsageRangeId.literals) {
    const start = usageRangeStart(today, range);
    if (start < first) first = start;
  }
  return first;
}

/** The selected window ending on the last loaded day, clamped to the loaded days. */
function usageRangeWindow(loaded: ProfileDailyRange, range: UsageRangeId): ProfileDailyRange {
  const first = usageRangeStart(loaded.lastDate, range);
  return {
    firstDate: first > loaded.firstDate ? first : loaded.firstDate,
    lastDate: loaded.lastDate,
  };
}

export { usageHistoryStart, usageRangeWindow };
