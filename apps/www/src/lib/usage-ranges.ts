import {
  usageRangeWindow,
  type ProfileDailyRange as DayWindow,
  type UsageRangeId,
} from "@tokenmaxxing/api-contract";

import type { SegmentedOption } from "../components/ui/segmented-control";

/** Shared by profiles, private leaderboards and /stats. */
const DEFAULT_USAGE_RANGE: UsageRangeId = "2m";

const USAGE_RANGE_OPTIONS = [
  { label: "2W", value: "2w" },
  { label: "1M", value: "1m" },
  { label: "2M", value: "2m" },
  { label: "3M", value: "3m" },
  { label: "6M", value: "6m" },
  { label: "YTD", value: "ytd" },
] as const satisfies readonly SegmentedOption<UsageRangeId>[];

/** The same ranges spelled out, for menus that have room for words. */
const USAGE_RANGE_MENU_OPTIONS = [
  { label: "Last 2 weeks", value: "2w" },
  { label: "Last month", value: "1m" },
  { label: "Last 2 months", value: "2m" },
  { label: "Last 3 months", value: "3m" },
  { label: "Last 6 months", value: "6m" },
  { label: "Year to date", value: "ytd" },
] as const satisfies readonly SegmentedOption<UsageRangeId>[];

export { DEFAULT_USAGE_RANGE, USAGE_RANGE_MENU_OPTIONS, USAGE_RANGE_OPTIONS, usageRangeWindow };

export type { DayWindow };
