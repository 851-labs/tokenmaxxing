import { useMemo, useState } from "react";

import { formatDay, formatTokens, formatUsd } from "../../lib/format";
import { getSeriesLegendModels, type WrappedDailyPoint } from "../../lib/wrapped";

function WrappedDailyChart({ series }: { series: readonly WrappedDailyPoint[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const sampled = useMemo(() => {
    const cap = 120;
    if (series.length <= cap) {
      return series;
    }
    const stride = series.length / cap;
    return Array.from({ length: cap }, (_, i) => {
      const idx = Math.min(series.length - 1, Math.floor(i * stride));
      return series[idx]!;
    });
  }, [series]);

  const maxUsd = useMemo(() => {
    const raw = Math.max(...sampled.map((day) => day.totalUsd), 10);
    const step = raw > 1000 ? 500 : raw > 500 ? 250 : raw > 100 ? 100 : 25;
    return Math.ceil(raw / step) * step;
  }, [sampled]);

  const peakIdx = useMemo(() => {
    let best = 0;
    for (let idx = 1; idx < sampled.length; idx += 1) {
      if ((sampled[idx]?.totalUsd ?? 0) > (sampled[best]?.totalUsd ?? 0)) {
        best = idx;
      }
    }
    return best;
  }, [sampled]);

  const legendModels = useMemo(() => getSeriesLegendModels(sampled).slice(0, 6), [sampled]);

  const activeIdx = hoveredIdx ?? peakIdx;
  const activeDay = sampled[activeIdx];

  const width = 760;
  const height = 216;
  const padLeft = 50;
  const padRight = 10;
  const padTop = 14;
  const padBottom = 26;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const slot = sampled.length > 0 ? plotW / sampled.length : plotW;
  const barW = Math.max(2.4, Math.min(12, slot * 0.68));

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const monthTicks = useMemo(() => {
    const seen = new Set<string>();
    const out: { label: string; x: number }[] = [];
    sampled.forEach((day, idx) => {
      if (!seen.has(day.month)) {
        seen.add(day.month);
        out.push({ label: day.month, x: padLeft + idx * slot });
      }
    });
    return out;
  }, [sampled, slot]);

  if (sampled.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-3">
      <div
        aria-live="polite"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5 text-xs"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-medium text-white/55">
            {hoveredIdx === null ? "Peak day" : "Selected day"}
          </span>
          <span className="font-medium text-white tabular-nums">
            {activeDay === undefined ? "" : formatDay(activeDay.date)}
          </span>
          <span className="font-semibold text-white tabular-nums">
            {formatUsd(activeDay?.totalUsd ?? 0)}
          </span>
          <span className="hidden text-white/55 tabular-nums sm:inline">
            {formatTokens(activeDay?.totalTokens ?? 0)} tokens
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {(activeDay?.segments ?? []).slice(0, 3).map((seg) => (
            <span
              key={seg.model}
              className="inline-flex items-center gap-1.5 text-xs text-white/65"
            >
              <span className="size-2 shrink-0" style={{ backgroundColor: seg.color }} />
              <span className="text-white">{seg.model}</span>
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
                  stroke="rgba(255,255,255,0.12)"
                  strokeOpacity={t === 0 ? 1 : 0.55}
                  strokeWidth={1}
                />
                <text
                  x={padLeft - 8}
                  y={y + 3}
                  textAnchor="end"
                  fill="rgba(255,255,255,0.5)"
                  className="text-[10px] tabular-nums"
                >
                  {formatUsd(maxUsd * t)}
                </text>
              </g>
            );
          })}

          <line
            x1={padLeft + activeIdx * slot + barW / 2}
            x2={padLeft + activeIdx * slot + barW / 2}
            y1={padTop}
            y2={padTop + plotH}
            stroke="rgba(255,255,255,0.35)"
            strokeWidth={1}
            strokeDasharray="2 2"
          />

          {sampled.map((day, idx) => {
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
                <rect x={x - 1} y={padTop} width={slot + 1} height={plotH} fill="transparent" />
                {day.segments.map((seg, sIdx) => {
                  const segH = Math.max(1.5, (seg.usd / maxUsd) * plotH);
                  const y = yCursor - segH;
                  yCursor = y;
                  return (
                    <rect
                      key={`${day.date}-${sIdx}`}
                      x={x}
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
              y={height - 6}
              fill="rgba(255,255,255,0.5)"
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
          className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-white/10 pt-2.5 text-xs text-white/60"
        >
          {legendModels.map((entry) => (
            <span key={entry.model} className="inline-flex items-center gap-1.5">
              <span className="size-2 shrink-0" style={{ backgroundColor: entry.color }} />
              <span>{entry.model}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export { WrappedDailyChart };
