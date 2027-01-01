import { describe, expect, it } from "vite-plus/test";

import { USAGE_RANGE_OPTIONS, usageRangeWindow } from "./usage-ranges";

describe("usageRangeWindow", () => {
  const loaded = { firstDate: "2026-01-01", lastDate: "2026-11-03" };

  it("ends every range on the last loaded day", () => {
    expect(usageRangeWindow(loaded, "2w")).toEqual({
      firstDate: "2026-10-21",
      lastDate: "2026-11-03",
    });
    expect(usageRangeWindow(loaded, "2m").firstDate).toBe("2026-09-05");
  });

  it("keeps trailing days across New Year and resets only year to date", () => {
    const january = { firstDate: "2026-07-04", lastDate: "2027-01-01" };
    expect(usageRangeWindow(january, "6m")).toEqual(january);
    expect(usageRangeWindow(january, "2m").firstDate).toBe("2026-11-03");
    expect(usageRangeWindow(january, "ytd").firstDate).toBe("2027-01-01");
  });

  it("clamps ranges to the loaded days", () => {
    expect(usageRangeWindow(loaded, "ytd")).toEqual(loaded);
    expect(usageRangeWindow({ firstDate: "2026-01-01", lastDate: "2026-01-10" }, "3m")).toEqual({
      firstDate: "2026-01-01",
      lastDate: "2026-01-10",
    });
  });

  it("offers every range the API aggregates, shortest first", () => {
    expect(USAGE_RANGE_OPTIONS.map((option) => option.value)).toEqual([
      "2w",
      "1m",
      "2m",
      "3m",
      "6m",
      "ytd",
    ]);
  });
});
