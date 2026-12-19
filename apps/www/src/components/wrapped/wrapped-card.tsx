import { useMemo, useRef } from "react";

import { DEFAULT_FAVICON_URL } from "../../lib/favicon";
import { formatInteger, formatTokens, formatUsd } from "../../lib/format";
import { SITE_NAME } from "../../lib/site";
import { getIdenticonGrid, getSeriesLegendModels, type WrappedSummary } from "../../lib/wrapped";
import type { CardFinish, CardFormat } from "./export-card";

interface WrappedCardProps {
  finish: CardFinish;
  format: CardFormat;
  summary: WrappedSummary;
}

const FINISH_STYLES: Record<
  CardFinish,
  {
    border: string;
    cell: string;
    gridGap: string;
    muted: string;
    root: string;
  }
> = {
  dark: {
    border: "border-[#282a34]",
    cell: "bg-[#101116]",
    gridGap: "#282a34",
    muted: "text-[#8b8d98]",
    root: "bg-[#101116] text-[#ecece8]",
  },
  light: {
    border: "border-[#e2e1dc]",
    cell: "bg-[#fcfcfa]",
    gridGap: "#e2e1dc",
    muted: "text-[#6b6d76]",
    root: "bg-[#fcfcfa] text-[#1a1b20]",
  },
};

function ProfileIdenticon({
  borderClass,
  finish,
  login,
}: {
  borderClass: string;
  finish: CardFinish;
  login: string;
}) {
  const grid = useMemo(() => getIdenticonGrid(login), [login]);

  return (
    <div
      aria-hidden="true"
      className={`flex size-10 shrink-0 items-center justify-center border p-1.5 ${borderClass}`}
      style={{ backgroundColor: finish === "light" ? "#f5f4f0" : "#15161d" }}
    >
      <svg viewBox="0 0 5 5" className="size-full" shapeRendering="crispEdges">
        {grid.map((row, rowIdx) =>
          row.map((on, colIdx) =>
            on ? (
              <rect
                key={`${rowIdx}-${colIdx}`}
                x={colIdx}
                y={rowIdx}
                width={1}
                height={1}
                fill={finish === "light" ? "#e55d00" : "#f06400"}
              />
            ) : null,
          ),
        )}
      </svg>
    </div>
  );
}

function WrappedCard({ finish, format, summary }: WrappedCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);

  const handleMove = (event: React.MouseEvent<HTMLDivElement>) => {
    const el = cardRef.current;
    if (el === null || globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    const rect = el.getBoundingClientRect();
    const rx = ((event.clientY - rect.top) / rect.height - 0.5) * -7;
    const ry = ((event.clientX - rect.left) / rect.width - 0.5) * 9;
    el.style.transform = `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
  };

  const handleLeave = () => {
    if (cardRef.current !== null) {
      cardRef.current.style.transform = "rotateX(0deg) rotateY(0deg)";
    }
  };

  const styles = FINISH_STYLES[finish];
  const isOg = format === "og";
  const isStory = format === "story";

  const sampledDays = useMemo(() => {
    const maxBars = 56;
    if (summary.dailySeries.length <= maxBars) {
      return summary.dailySeries;
    }
    const stride = summary.dailySeries.length / maxBars;
    return Array.from({ length: maxBars }, (_, i) => {
      const idx = Math.min(summary.dailySeries.length - 1, Math.floor(i * stride));
      return summary.dailySeries[idx]!;
    });
  }, [summary.dailySeries]);

  const maxUsd = useMemo(
    () => Math.max(...sampledDays.map((day) => day.totalUsd), 1),
    [sampledDays],
  );
  const legendModels = useMemo(() => getSeriesLegendModels(sampledDays).slice(0, 4), [sampledDays]);

  const metrics = [
    { label: "Total spend", value: formatUsd(summary.totalSpendUsd) },
    { label: "Total tokens", value: formatTokens(summary.totalTokens) },
    { label: "Sessions", value: formatInteger(summary.sessionCount) },
    { label: "Top spend model", value: summary.models[0]?.model ?? "—" },
    { label: "Longest streak", value: `${summary.longestStreakDays} days` },
    { label: "Active days", value: formatInteger(summary.activeDays) },
  ];

  return (
    <div style={{ perspective: 1100 }} className="w-full">
      <div
        ref={cardRef}
        onMouseMove={handleMove}
        onMouseLeave={handleLeave}
        style={{
          transformStyle: "preserve-3d",
          transition: "transform 180ms cubic-bezier(0.23, 1, 0.32, 1)",
        }}
        className={`relative mx-auto overflow-hidden border shadow-2xl ${styles.root} ${styles.border} ${
          isOg ? "w-full max-w-[520px]" : isStory ? "w-full max-w-[300px]" : "w-full max-w-[380px]"
        }`}
      >
        <div className={`flex items-center justify-between border-b px-4 py-3 ${styles.border}`}>
          <div className="flex items-center gap-2">
            <img
              alt=""
              className="size-5 shrink-0"
              height={20}
              src={DEFAULT_FAVICON_URL}
              width={20}
            />
            <span className="text-xs font-semibold tracking-tight">{SITE_NAME}</span>
          </div>
          <span className={`text-[11px] font-medium ${styles.muted}`}>{summary.year} Wrapped</span>
        </div>

        <div className={`flex items-center gap-3 border-b px-4 py-4 ${styles.border}`}>
          {summary.avatarUrl === null ? (
            <ProfileIdenticon borderClass={styles.border} finish={finish} login={summary.login} />
          ) : (
            <img
              alt=""
              className={`size-10 shrink-0 border object-cover ${styles.border}`}
              height={40}
              src={summary.avatarUrl}
              width={40}
            />
          )}
          <div className="min-w-0">
            <div className="truncate text-lg font-semibold tracking-tight">{summary.login}</div>
            <div className={`truncate text-xs ${styles.muted}`}>
              {summary.leaderboardRank === null
                ? String(summary.year)
                : `Rank #${formatInteger(summary.leaderboardRank)} · ${summary.year}`}
            </div>
          </div>
        </div>

        <div
          className={`grid gap-px border-b ${styles.border} ${isOg ? "grid-cols-3" : "grid-cols-2"}`}
          style={{ backgroundColor: styles.gridGap }}
        >
          {metrics.map((metric) => (
            <div key={metric.label} className={`px-4 py-3.5 ${styles.cell}`}>
              <div className={`text-[10px] font-medium uppercase tracking-wider ${styles.muted}`}>
                {metric.label}
              </div>
              <div className="mt-1 truncate text-base font-semibold tracking-tight tabular-nums sm:text-lg">
                {metric.value}
              </div>
            </div>
          ))}
        </div>

        {sampledDays.length > 0 ? (
          <div className={`border-b px-4 py-3.5 ${styles.border}`}>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium">Daily spend</span>
              <span className={`text-[10px] tabular-nums ${styles.muted}`}>{summary.year}</span>
            </div>
            <div className="flex h-12 items-end gap-[2px]">
              {sampledDays.map((day, idx) => {
                const hPct = day.totalUsd > 0 ? Math.max(6, (day.totalUsd / maxUsd) * 100) : 0;
                return (
                  <div
                    key={`${day.date}-${idx}`}
                    className="flex h-full flex-1 flex-col justify-end"
                  >
                    {day.totalUsd > 0 ? (
                      <div
                        className="flex w-full flex-col-reverse overflow-hidden"
                        style={{ height: `${hPct}%` }}
                      >
                        {day.segments.map((seg, sIdx) => (
                          <span
                            key={sIdx}
                            style={{ backgroundColor: seg.color, flexGrow: seg.usd }}
                          />
                        ))}
                      </div>
                    ) : (
                      <span
                        className="h-px w-full opacity-20"
                        style={{ backgroundColor: "currentColor" }}
                      />
                    )}
                  </div>
                );
              })}
            </div>
            {legendModels.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                {legendModels.map((entry) => (
                  <span
                    key={entry.model}
                    className={`inline-flex items-center gap-1 whitespace-nowrap text-[10px] ${styles.muted}`}
                  >
                    <span className="size-1.5 shrink-0" style={{ backgroundColor: entry.color }} />
                    <span>{entry.model}</span>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <div
          className={`flex items-center justify-between px-4 py-2.5 text-[11px] ${styles.muted}`}
        >
          <span className="font-mono">
            {SITE_NAME}/{summary.login}
          </span>
          <span>
            {summary.leaderboardRank === null
              ? String(summary.year)
              : `Rank #${formatInteger(summary.leaderboardRank)}`}
          </span>
        </div>
      </div>
    </div>
  );
}

export { WrappedCard };
export type { WrappedCardProps };
