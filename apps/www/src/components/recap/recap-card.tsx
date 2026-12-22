import type { CSSProperties } from "react";

import { formatInteger, formatTokens, formatUsd } from "../../lib/format";
import { MONTHS_LONG, type RecapSummary } from "../../lib/recap";
import { MonthlyBars } from "./recap-charts";

function MonthlyTokens({ summary }: { summary: RecapSummary }) {
  const { monthlyTokens, modelRuns } = summary;
  const peak = Math.max(...monthlyTokens);
  const first = monthlyTokens.findIndex(Boolean);
  const last = monthlyTokens.findLastIndex(Boolean);
  const peakIndex = monthlyTokens.indexOf(peak);
  const leaderAt = (month: number) => modelRuns.find((run) => run.from <= month && run.to >= month);
  return (
    <>
      <div className="tm-overview-bars tm-in" aria-hidden>
        <MonthlyBars
          values={monthlyTokens}
          highlight={peakIndex}
          colors={monthlyTokens.map((_, month) => leaderAt(month)?.color)}
        />
      </div>
      <div className="tm-month-tokens tm-in">
        <table
          className="w-full table-fixed text-left text-[13px] sm:text-base"
          aria-label="Total tokens by month and leading model by token count"
        >
          <thead className="text-xs text-muted-foreground sm:text-sm">
            <tr>
              <th className="w-[14%] pb-1 font-medium">Month</th>
              <th className="w-[36%] pb-1 font-medium">Top model</th>
              <th className="pb-1 text-right font-medium">Total tokens</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/65 border-t border-border">
            {monthlyTokens.map((tokens, month) => {
              if (month < first || month > last) return null;
              const leader = leaderAt(month);
              return (
                <tr key={month}>
                  <th scope="row" className="font-medium text-muted-foreground">
                    {MONTHS_LONG[month]!.slice(0, 3)}
                  </th>
                  <td className="truncate pr-1.5 font-medium tracking-tight" title={leader?.model}>
                    {leader?.model ?? "—"}
                  </td>
                  <td>
                    <div className="grid grid-cols-[1fr_4.25em] items-center gap-1.5 text-right font-semibold tracking-tight tabular-nums">
                      <span aria-hidden>
                        {leader && (
                          <span
                            className="tm-grow-x block h-2.5 min-w-[2px] sm:h-3"
                            style={
                              {
                                "--i": month - first,
                                backgroundColor: leader.color,
                                width: `${(100 * tokens) / peak}%`,
                              } as CSSProperties
                            }
                          />
                        )}
                      </span>
                      {formatTokens(tokens)}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function RecapCard({ summary }: { summary: RecapSummary }) {
  const {
    year,
    totalTokens,
    totalSpendUsd,
    leaderboardRank,
    activeDays,
    longestStreakDays,
    models,
  } = summary;
  const metrics = [
    { label: "API-equivalent spend", value: formatUsd(totalSpendUsd) },
    leaderboardRank === null
      ? { label: "Coding agents", value: formatInteger(summary.agents.length) }
      : { label: "Spend rank", value: `#${formatInteger(leaderboardRank)}` },
    { label: "Active days", value: formatInteger(activeDays) },
    {
      label: "Longest streak",
      value: `${longestStreakDays} ${longestStreakDays === 1 ? "day" : "days"}`,
    },
  ];
  return (
    <div className="tm-duo tm-overview">
      <div className="tm-in">
        <h2 className="text-sm font-semibold text-recap-accent">{year} Recap</h2>
        <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-lg font-medium tracking-tight text-muted-foreground sm:text-2xl">
          <strong className="text-[min(14cqw,12cqh,76px)] leading-tight tracking-[-0.055em] text-foreground">
            {formatTokens(totalTokens)}
          </strong>
          {totalTokens === 1 ? "token" : "tokens"}
        </p>
      </div>
      <MonthlyTokens summary={summary} />
      <dl className="tm-in grid grid-cols-2 border-y border-border">
        {metrics.map(({ label, value }, i) => (
          <div
            key={label}
            className={`py-4 sm:py-5 ${i % 2 ? "pl-4 border-l border-border" : ""} ${i > 1 ? "border-t border-border" : ""}`}
          >
            <dt className="text-xs font-medium text-muted-foreground sm:text-sm">{label}</dt>
            <dd className="mt-1 text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl">
              {value}
            </dd>
          </div>
        ))}
        {models[0] && (
          <div className="col-span-2 border-t border-border py-4 sm:py-5">
            <dt className="text-xs font-medium text-muted-foreground sm:text-sm">
              Top model by {totalSpendUsd > 0 ? "spend" : "tokens"}
            </dt>
            <dd className="mt-1 flex items-center gap-2 text-xl font-semibold tracking-tight wrap-anywhere sm:text-2xl">
              <span className="size-3 shrink-0" style={{ background: models[0].color }} />
              {models[0].model}
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

export { RecapCard };
