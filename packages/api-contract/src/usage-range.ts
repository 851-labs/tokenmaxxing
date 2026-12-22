import { shiftDayKey } from "./date-key";
import { USAGE_RANGE_DAYS, type ProfileDailyRange, type UsageRangeId } from "./schemas";

/**
 * The range's trailing window ending on `loaded.lastDate`, clamped to the
 * loaded days; `ytd` is everything loaded (which starts on Jan 1).
 */
function usageRangeWindow(loaded: ProfileDailyRange, range: UsageRangeId): ProfileDailyRange {
  const days = USAGE_RANGE_DAYS[range];
  if (days === null) {
    return loaded;
  }
  const first = shiftDayKey(loaded.lastDate, -(days - 1));

  return {
    firstDate: first > loaded.firstDate ? first : loaded.firstDate,
    lastDate: loaded.lastDate,
  };
}

export { usageRangeWindow };
