import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { buildRecapSummary } from "../../lib/recap";
import { RecapCard } from "./recap-card";

function renderSummary(leaderboardRank: number | null) {
  const summary = buildRecapSummary(
    { login: "alice", avatarUrl: null },
    {
      days: [
        {
          date: "2026-01-01",
          key: "my-model",
          outputTokens: 10,
          spendUsd: 500,
          totalTokens: 4000000,
        },
      ],
      leaderboardRank,
      range: { firstDate: "2026-01-01", lastDate: "2026-12-31" },
    },
    2026,
  );
  return renderToStaticMarkup(<RecapCard summary={summary} />);
}

it("renders the recap as a readable slide without a separate image preview or controls", () => {
  const html = renderSummary(58);
  for (const value of ["2026 Recap", "4.0M", "$500", "#58", "1 day", "my-model"])
    expect(html).toContain(value);
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<button");
});

it("uses the agent count when a spend rank is unavailable", () => {
  const html = renderSummary(null);
  expect(html).toContain("Coding agents");
  expect(html).not.toContain("Spend rank");
});

it("labels total monthly volume with the model leading by tokens, independently of spend", () => {
  const days = [
    { date: "2026-01-02", key: "alpha", totalTokens: 4_000_000, outputTokens: 0, spendUsd: 1 },
    { date: "2026-01-02", key: "beta", totalTokens: 2_000_000, outputTokens: 0, spendUsd: 10 },
    { date: "2026-03-15", key: "beta", totalTokens: 3_000_000, outputTokens: 0, spendUsd: 10 },
  ];
  const summary = buildRecapSummary(
    { login: "alice", avatarUrl: null },
    { days, leaderboardRank: null, range: { firstDate: "2026-01-02", lastDate: "2026-03-15" } },
    2026,
  );
  const html = renderToStaticMarkup(<RecapCard summary={summary} />);
  const compact = html.split("<table")[0]!;
  expect(compact.match(/tm-grow-y/g)).toHaveLength(12);
  expect(compact).toContain("6.0M");
  expect(compact).not.toContain("3.0M");
  expect(compact).toContain(`background-color:${summary.modelRuns[0]!.color};height:100%`);
  expect(compact).toContain(`background-color:${summary.modelRuns[1]!.color};height:50%`);

  const rows = html.split("<tbody")[1]!.split("</tbody>")[0]!.split("</tr>");
  expect(rows[0]).toContain("Jan");
  expect(rows[0]).toContain("alpha");
  expect(rows[0]).toContain("6.0M");
  expect(rows[0]).toContain("width:100%");
  expect(rows[1]).toContain("Feb");
  expect(rows[1]).not.toContain("tm-grow-x");
  expect(rows[2]).toContain("Mar");
  expect(rows[2]).toContain("beta");
  expect(rows[2]).toContain("3.0M");
  expect(rows[2]).toContain("width:50%");
  expect(rows[2]).toContain(summary.models[0]!.color);
  expect(summary.modelRuns[0]!.color).not.toBe(summary.modelRuns[1]!.color);
});
