import { useMemo, useState } from "react";

import { formatDay, formatTokens, formatUsd } from "../../lib/format";
import { getSeriesLegendModels, type RecapDailyPoint } from "../../lib/recap";

function RecapDailyChart({ series }: { series: readonly RecapDailyPoint[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  // Every active day must remain selectable, including the true peak.
  const maxUsd = useMemo(() => {
    const raw = Math.max(...series.map((day) => day.totalUsd), 10);
    const step = raw > 1000 ? 500 : raw > 500 ? 250 : raw > 100 ? 100 : 25;
    return Math.ceil(raw / step) * step;
  }, [series]);

  const peakIdx = useMemo(() => {
    let best = 0;
    for (let idx = 1; idx < series.length; idx += 1) {
      if ((series[idx]?.totalUsd ?? 0) > (series[best]?.totalUsd ?? 0)) {
        best = idx;
      }
    }
    return best;
  }, [series]);

  const legendModels = useMemo(() => getSeriesLegendModels(series).slice(0, 6), [series]);

  const activeIdx = hoveredIdx ?? peakIdx;
  const activeDay = series[activeIdx];

  const width = 760;
  const height = 216;
  const padLeft = 58;
  const padRight = 10;
  const padTop = 14;
  const padBottom = 26;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const slot = series.length > 0 ? plotW / series.length : plotW;
  const barW = Math.min(24, slot * 0.82);

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const monthTicks = useMemo(() => {
    const seen = new Set<string>();
    const out: { label: string; x: number }[] = [];
    series.forEach((day, idx) => {
      if (!seen.has(day.month)) {
        seen.add(day.month);
        const x = padLeft + (idx + 0.5) * slot;
        if (x - (out.at(-1)?.x ?? 0) >= 36 && x <= width - 14) out.push({ label: day.month, x });
      }
    });
    return out;
  }, [series, slot]);

  if (series.length === 0) {
    return null;
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 wrap-anywhere">
      <div
        aria-live="polite"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5 text-xs"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-medium text-foreground/70">
            {hoveredIdx === null ? "Peak day" : "Selected day"}
          </span>
          <span className="font-medium text-foreground tabular-nums">
            {activeDay === undefined ? "" : formatDay(activeDay.date)}
          </span>
          <span className="font-semibold text-foreground tabular-nums">
            {formatUsd(activeDay?.totalUsd ?? 0)}
          </span>
          <span className="hidden text-foreground/70 tabular-nums sm:inline">
            {formatTokens(activeDay?.totalTokens ?? 0)} tokens
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {(activeDay?.segments ?? []).slice(0, 3).map((seg) => (
            <span
              key={seg.model}
              className="inline-flex min-w-0 items-center gap-1.5 text-xs text-foreground/75"
            >
              <span className="size-2 shrink-0" style={{ backgroundColor: seg.color }} />
              <span className="text-foreground">{seg.model}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="tm-chart-sweep relative w-full">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="block h-auto w-full select-none"
          role="img"
          aria-label="Daily spend stacked by model"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          {yTicks.map((t) => {
            const y = padTop + plotH * (1 - t);
            return (
              <g key={t}>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={y}
                  y2={y}
                  stroke="var(--border)"
                  strokeOpacity={t === 0 ? 1 : 0.55}
                  strokeWidth={1}
                />
                <text
                  x={padLeft - 8}
                  y={y + 3}
                  textAnchor="end"
                  fill="var(--muted-foreground)"
                  className="text-[10px] tabular-nums"
                >
                  {formatUsd(maxUsd * t)}
                </text>
              </g>
            );
          })}

          <line
            x1={padLeft + (activeIdx + 0.5) * slot}
            x2={padLeft + (activeIdx + 0.5) * slot}
            y1={padTop}
            y2={padTop + plotH}
            stroke="currentColor"
            strokeOpacity={0.45}
            strokeWidth={1}
            strokeDasharray="2 2"
          />

          {series.map((day, idx) => {
            const x = padLeft + idx * slot;
            const isActive = idx === activeIdx;
            const dimmed = hoveredIdx !== null && !isActive;
            let yCursor = padTop + plotH;

            return (
              <g
                key={`${day.date}-${idx}`}
                onMouseEnter={() => setHoveredIdx(idx)}
                onClick={() => setHoveredIdx(idx)}
                className="cursor-crosshair"
              >
                <rect x={x} y={padTop} width={slot} height={plotH} fill="transparent" />
                {day.segments.map((seg, sIdx) => {
                  const segH = (seg.usd / maxUsd) * plotH;
                  const y = yCursor - segH;
                  yCursor = y;
                  return (
                    <rect
                      key={`${day.date}-${sIdx}`}
                      x={x + (slot - barW) / 2}
                      y={y}
                      width={barW}
                      height={segH}
                      fill={seg.color}
                      opacity={dimmed ? 0.28 : 1}
                      style={{ transition: "opacity 140ms ease" }}
                    />
                  );
                })}
              </g>
            );
          })}

          {monthTicks.map((m) => (
            <text
              key={m.label}
              x={m.x}
              textAnchor="middle"
              y={height - 6}
              fill="var(--muted-foreground)"
              className="text-[10px]"
            >
              {m.label}
            </text>
          ))}
        </svg>
      </div>

      {legendModels.length > 0 ? (
        <div
          aria-label="Chart models"
          className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-border pt-2.5 text-xs text-foreground/70"
        >
          {legendModels.map((entry) => (
            <span key={entry.model} className="inline-flex min-w-0 items-center gap-1.5">
              <span className="size-2 shrink-0" style={{ backgroundColor: entry.color }} />
              <span>{entry.model}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export { RecapDailyChart };
