import type { CSSProperties } from "react";

import { formatTokens, formatUsd } from "../../lib/format";
import { formatFullDayLabel, type RecapDailyPoint } from "../../lib/recap";

function RecapDailyChart({ days }: { days: readonly RecapDailyPoint[] }) {
  const peak = days[0]?.totalUsd;
  if (!peak) return null;
  return (
    <ol aria-label="Most expensive days" className="space-y-6 sm:space-y-8">
      {days.map((day, i) => (
        <li key={day.date} className="tm-in" style={{ "--i": i + 3 } as CSSProperties}>
          <div className="flex items-center justify-between gap-3">
            <div>
              <time
                className="text-base font-semibold tracking-tight sm:text-lg"
                dateTime={day.date}
              >
                {formatFullDayLabel(day.date)}
              </time>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {formatTokens(day.totalTokens)} tokens
              </p>
            </div>
            <span className="shrink-0 text-xl font-semibold tracking-tight tabular-nums sm:text-2xl">
              {formatUsd(day.totalUsd)}
            </span>
          </div>
          <div className="mt-2.5 h-3 bg-foreground/[0.08]" aria-hidden>
            <div
              className={`tm-grow-x h-full ${day.totalUsd === peak ? "bg-accent" : "bg-foreground/45"}`}
              style={{ width: `${(100 * day.totalUsd) / peak}%`, minWidth: 2 }}
            />
          </div>
        </li>
      ))}
    </ol>
  );
}

export { RecapDailyChart };
