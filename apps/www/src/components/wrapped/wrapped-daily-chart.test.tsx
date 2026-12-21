import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { addDays } from "../../lib/dates";
import { formatDay, formatUsd } from "../../lib/format";
import { WrappedDailyChart } from "./wrapped-daily-chart";

describe("WrappedDailyChart", () => {
  it("includes the last active day and its peak even with more than 120 active days", () => {
    const series = Array.from({ length: 365 }, (_, i) => {
      const date = addDays("2026-01-01", i);
      const totalUsd = i === 364 ? 14619 : 12;
      return {
        date,
        month: date.slice(5, 7),
        segments: [{ model: "codex", color: "#fff", usd: totalUsd }],
        totalTokens: 100,
        totalUsd,
      };
    });
    const html = renderToStaticMarkup(<WrappedDailyChart series={series} />);
    expect(html).toContain(formatDay("2026-12-31"));
    expect(html).toContain(formatUsd(14619));
    expect(html.match(/<g /g)).toHaveLength(365);
  });
});
