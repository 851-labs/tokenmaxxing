import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { addDays } from "../../lib/dates";
import { buildRecapSummary } from "../../lib/recap";
import { RecapDailyChart } from "./recap-daily-chart";

describe("RecapDailyChart", () => {
  it("shows the three costliest days including a peak at the end of a full year", () => {
    const days = Array.from({ length: 365 }, (_, i) => ({
      date: addDays("2026-01-01", i),
      key: "codex",
      source: "codex",
      outputTokens: 0,
      totalTokens: 100,
      spendUsd: i === 364 ? 14619 : i + 1,
    }));
    const summary = buildRecapSummary(
      { login: "alice", avatarUrl: null },
      { days, leaderboardRank: null, range: { firstDate: "2026-01-01", lastDate: "2026-12-31" } },
      2026,
    );
    const html = renderToStaticMarkup(<RecapDailyChart days={summary.topSpendDays} />);
    expect(html).toContain("Thursday, December 31");
    expect(html).toContain("$14,619");
    expect(html).toContain("100 tokens");
    expect(html.match(/<time /g)).toHaveLength(3);
    expect(html.indexOf("$14,619")).toBeLessThan(html.indexOf("$364"));
  });
});
