import {
  ArrowCounterClockwise,
  CaretLeft,
  CaretRight,
  DownloadSimple,
  CircleNotch,
  Pause,
  Play,
  X,
} from "@phosphor-icons/react/ssr";
import { useQuery } from "@tanstack/react-query";
import type { CSSProperties, HTMLAttributes, PointerEvent, KeyboardEvent } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { DEFAULT_FAVICON_URL } from "../../lib/favicon";

import { formatInteger, formatMonthDay, formatTokens, formatUsd } from "../../lib/format";
import { profileDailyQueryOptions } from "../../lib/queries";
import { SITE_NAME } from "../../lib/site";
import {
  buildRecapSummary,
  getIdenticonGrid,
  MONTHS_LONG,
  type RecapSummary,
} from "../../lib/recap";
import { AGENT_ICONS } from "../../routes/(home)/-components/agent-icons";
import { RecapCard } from "./recap-card";
import { MonthlyBars, StreakCalendar, TokenCurve } from "./recap-charts";
import { RecapDailyChart } from "./recap-daily-chart";

type CardId =
  | "agents"
  | "cadence"
  | "dailyPulse"
  | "intro"
  | "models"
  | "timeline"
  | "peakMonth"
  | "spendMonth"
  | "spend"
  | "total"
  | "yourCard";

interface CardSpec {
  id: CardId;
  label: string;
  ms: number;
}

const ALL_CARDS: readonly CardSpec[] = [
  { id: "intro", label: "Intro", ms: 5400 },
  { id: "total", label: "Total tokens", ms: 6800 },
  { id: "peakMonth", label: "Most tokens in a month", ms: 6600 },
  { id: "spend", label: "Total spend", ms: 6400 },
  { id: "spendMonth", label: "Most expensive month", ms: 6800 },
  { id: "dailyPulse", label: "Most expensive days", ms: 7200 },
  { id: "models", label: "Top models", ms: 6800 },
  { id: "timeline", label: "Monthly leaders", ms: 8100 },
  { id: "agents", label: "Coding agents", ms: 6600 },
  { id: "cadence", label: "Longest streak", ms: 6800 },
  { id: "yourCard", label: "Year in review", ms: 0 },
];

const MONTHS_SHORT = MONTHS_LONG.map((month) => month.slice(0, 3));
const HOLD_MS = 220;
const EXIT_MS = 180;
const CLOSE_MS = 180;

function prefersReducedMotion() {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

function CountUp({
  className = "",
  delay = 160,
  duration = 920,
  format = formatInteger,
  suffix = "",
  value,
}: {
  className?: string;
  delay?: number;
  duration?: number;
  format?: (value: number) => string;
  suffix?: string;
  value: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);

  const fmt = useCallback((num: number) => `${format(Math.floor(num))}${suffix}`, [format, suffix]);

  const finalText = fmt(value);

  useEffect(() => {
    const node = ref.current;
    if (node === null) {
      return undefined;
    }
    const reduce = prefersReducedMotion();
    if (reduce || value <= 0) {
      node.textContent = finalText;
      return undefined;
    }

    node.textContent = fmt(0);
    let raf = 0;
    let start = 0;
    const timer = window.setTimeout(() => {
      const tick = (now: number) => {
        if (start === 0) {
          start = now;
        }
        const progress = Math.min(1, (now - start) / duration);
        node.textContent = progress < 1 ? fmt(value * easeOutCubic(progress)) : finalText;
        if (progress < 1) {
          raf = window.requestAnimationFrame(tick);
        }
      };
      raf = window.requestAnimationFrame(tick);
    }, delay);

    return () => {
      window.clearTimeout(timer);
      window.cancelAnimationFrame(raf);
    };
  }, [delay, duration, finalText, fmt, value]);

  return (
    <span
      data-count={finalText}
      className={`tabular-nums ${className}`}
      style={{ display: "inline-grid", whiteSpace: "nowrap" }}
    >
      <span className="sr-only">{finalText}</span>
      <span aria-hidden="true" style={{ gridArea: "1 / 1", visibility: "hidden" }}>
        {finalText}
      </span>
      <span ref={ref} aria-hidden="true" style={{ gridArea: "1 / 1" }}>
        {finalText}
      </span>
    </span>
  );
}

function In({
  children,
  className = "",
  i = 0,
  style,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { i?: number }) {
  return (
    <div className={`tm-in ${className}`} style={{ "--i": i, ...style } as CSSProperties} {...rest}>
      {children}
    </div>
  );
}

function IntroCard({
  avatarUrl,
  error,
  loading,
  login,
  summary,
  year,
}: {
  avatarUrl: string | null;
  year: number;
  error: boolean;
  loading: boolean;
  login: string;
  summary: RecapSummary | null;
}) {
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null);

  return (
    <div className="tm-duo">
      <div className="flex flex-col items-start gap-4">
        <In i={1}>
          <h2 className="wrap-anywhere text-balance text-4xl font-semibold leading-[1.04] tracking-[-0.04em] text-foreground sm:text-5xl lg:text-[3.5rem]">
            <span className="text-recap-accent">@{login},</span>
            <span className="block">here’s your {year} in tokens.</span>
          </h2>
        </In>
        <In i={2}>
          <p className="max-w-md text-base leading-relaxed text-foreground/75 tabular-nums">
            {loading
              ? "Loading your usage…"
              : error || summary === null
                ? "Could not load usage data right now. Close and try again."
                : summary.activeDays === 0
                  ? `No usage recorded for ${year}.`
                  : summary.activeDays === summary.longestStreakDays
                    ? null
                    : `You were active on ${formatInteger(summary.activeDays)} days.`}
          </p>
        </In>
      </div>

      <In i={1} className="flex items-center justify-center">
        <div className="flex size-44 items-center justify-center border border-border bg-card sm:size-56">
          {avatarUrl && avatarUrl !== failedAvatar ? (
            <img
              alt=""
              className="size-full object-cover"
              draggable={false}
              height={224}
              onError={() => setFailedAvatar(avatarUrl)}
              src={avatarUrl}
              width={224}
            />
          ) : (
            <svg aria-hidden="true" className="size-2/3 fill-recap-accent" viewBox="0 0 5 5">
              {getIdenticonGrid(login).map((row, y) =>
                row.map((filled, x) =>
                  filled ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" /> : null,
                ),
              )}
            </svg>
          )}
        </div>
      </In>
    </div>
  );
}

function TotalCard({ summary }: { summary: RecapSummary }) {
  const parts = [
    { label: "Input & cache", value: summary.inputAndCacheTokens },
    { label: "Output", value: summary.outputTokens },
  ];
  const total = Math.max(summary.totalTokens, 1);
  return (
    <div className="tm-duo">
      <div>
        <In i={0}>
          <h2 className="tm-story-line">
            You used{" "}
            <strong>
              <CountUp value={summary.totalTokens} format={formatTokens} duration={1050} />{" "}
              {summary.totalTokens === 1 ? "token" : "tokens"}
            </strong>{" "}
            this year.
          </h2>
        </In>
        {summary.halfwayDate && summary.activeDays > 1 && (
          <In i={1} className="tm-story-detail">
            You reached the halfway mark on{" "}
            <span className="font-medium text-foreground">
              {formatMonthDay(summary.halfwayDate)}
            </span>
            .
          </In>
        )}
      </div>

      <In i={3}>
        <TokenCurve summary={summary} />
        <div className="mt-3 divide-y divide-border border-t border-border">
          {parts.map((part, idx) => (
            <In
              i={4 + idx}
              key={part.label}
              className="flex items-center justify-between py-3 text-sm"
            >
              <span className="text-foreground/75">{part.label}</span>
              <span className="font-semibold text-foreground tabular-nums">
                {formatTokens(part.value)}{" "}
                <span className="ml-2 font-normal text-muted-foreground">
                  {((part.value / total) * 100).toFixed(1)}%
                </span>
              </span>
            </In>
          ))}
        </div>
      </In>
    </div>
  );
}

function SpendCard({ summary }: { summary: RecapSummary }) {
  const heroText = formatUsd(summary.totalSpendUsd);
  const avgPerDay = formatUsd(summary.totalSpendUsd / Math.max(summary.activeDays, 1));
  const stats = [
    ...(summary.leaderboardRank === null
      ? []
      : [{ label: "Spend rank", value: `#${formatInteger(summary.leaderboardRank)}` }]),
    ...(summary.activeDays > 1 ? [{ label: "Per active day", value: avgPerDay }] : []),
    {
      label: "Per million tokens",
      value: formatUsd((summary.totalSpendUsd * 1e6) / summary.totalTokens),
    },
  ];

  return (
    <div className="flex flex-1 flex-col justify-center">
      <In i={0} className="text-sm font-semibold text-recap-accent">
        Total spend
      </In>
      <In i={1} className="mt-3">
        <h2
          className="tm-spend font-bold tracking-[-0.055em] tabular-nums"
          style={{ "--digits": heroText.length } as CSSProperties}
        >
          {summary.totalSpendUsd < 100 || summary.totalSpendUsd >= 1e6 ? (
            heroText
          ) : (
            <CountUp duration={950} value={Math.round(summary.totalSpendUsd)} format={formatUsd} />
          )}
        </h2>
      </In>
      <In i={2} className="mt-3 text-lg font-medium text-foreground/75 sm:text-xl">
        in API-equivalent compute spend
      </In>
      <dl className="mt-10 grid grid-flow-col auto-cols-fr divide-x divide-border border-y border-border">
        {stats.map((stat, idx) => (
          <In
            i={4 + idx}
            key={stat.label}
            className="flex flex-col justify-between gap-1.5 px-2 py-4 first:pl-0 last:pr-0 sm:px-5"
          >
            <dt className="text-xs font-medium text-muted-foreground">{stat.label}</dt>
            <dd className="text-xl font-semibold tracking-[-0.02em] text-foreground tabular-nums sm:text-2xl">
              {stat.value}
            </dd>
          </In>
        ))}
      </dl>
    </div>
  );
}

function PeakMonthCard({ summary }: { summary: RecapSummary }) {
  const comparison = summary.monthComparison;
  if (!comparison) return null;
  const { peak, from, to, tokens } = comparison;
  const peakTokens = summary.monthlyTokens[peak]!;
  const name = MONTHS_LONG[peak]!;
  const combined = from !== to;
  const label = combined ? `${MONTHS_SHORT[from]} – ${MONTHS_SHORT[to]}` : MONTHS_LONG[from]!;
  const ratio = peakTokens / tokens;
  const first = summary.monthlyTokens.findIndex(Boolean);
  const last = summary.monthlyTokens.findLastIndex(Boolean);
  const compact = last - first < 6;
  const start = compact ? first : 0;
  const months = compact ? summary.monthlyTokens.slice(first, last + 1) : summary.monthlyTokens;
  const description = combined
    ? `That’s more than you used from ${MONTHS_LONG[from]} through ${MONTHS_LONG[to]} combined.`
    : ratio === 1
      ? null
      : ratio < 1.05
        ? `It was just ahead of ${label}.`
        : ratio < 2
          ? `That’s ${Math.round((ratio - 1) * 100)}% more than in ${label}, your next busiest month.`
          : `That’s ${ratio.toLocaleString("en-US", { maximumFractionDigits: 1 })}× as many as in ${label}, your next busiest month.`;
  return (
    <div className="tm-duo">
      <div>
        <In i={0}>
          <h2 className="tm-story-line">
            {ratio === 1 ? (
              <>
                <strong>{name}</strong> and <strong>{label}</strong> tied for the most tokens.
              </>
            ) : (
              <>
                You used the most tokens in <strong>{name}.</strong>
              </>
            )}
          </h2>
        </In>
        {description && (
          <In i={1} className="tm-story-detail">
            {description}
          </In>
        )}
      </div>
      <In i={3}>
        <div className="border-b border-border pb-3">
          <MonthlyBars
            values={months}
            first={start}
            highlight={peak}
            compareFrom={from}
            compareTo={to}
          />
        </div>
        <dl className="mt-4 grid grid-cols-2 divide-x divide-border">
          {(
            [
              [name, peakTokens],
              [label, tokens],
            ] as const
          ).map(([period, value], index) => (
            <div className="last:pl-5" key={period}>
              <dt className="flex items-center gap-2 text-sm text-foreground/75">
                <span className={`size-2.5 ${index === 0 ? "bg-accent" : "bg-foreground/60"}`} />
                {period}
              </dt>
              <dd className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">
                {formatTokens(value)}
              </dd>
            </div>
          ))}
        </dl>
      </In>
    </div>
  );
}

function SpendMonthCard({ summary }: { summary: RecapSummary }) {
  const { monthlySpend, peakSpendMonths, totalSpendUsd } = summary;
  const peak = peakSpendMonths[0];
  if (peak === undefined) return null;
  const amount = monthlySpend[peak]!;
  const share = Number(((100 * amount) / totalSpendUsd).toFixed(1));
  const tied = peakSpendMonths.length > 1;
  const first = monthlySpend.findIndex(Boolean);
  const last = monthlySpend.findLastIndex(Boolean);
  const compact = last - first < 6;
  const start = compact ? first : 0;
  const months = compact ? monthlySpend.slice(first, last + 1) : monthlySpend;
  return (
    <div className="tm-duo">
      <div>
        <In i={0}>
          <h2 className="tm-story-line">
            {tied ? (
              <>
                <strong>{peakSpendMonths.length} months</strong> tied for your highest spend.
              </>
            ) : (
              <>
                Your spending peaked in <strong>{MONTHS_LONG[peak]}.</strong>
              </>
            )}
          </h2>
        </In>
        <In i={1} className="tm-story-detail">
          {tied ? "Each accounted for" : "It accounted for"}{" "}
          <strong>{share === 100 ? "over 99" : share}%</strong> of your annual spend.
        </In>
      </div>
      <dl
        className={`grid gap-1.5 ${months.length === 2 || months.length === 4 ? "grid-cols-2" : "grid-cols-3"}`}
      >
        {months.map((value, i) => {
          const isPeak = value === amount;
          return (
            <In
              key={i}
              i={i + 2}
              className={`relative isolate px-2.5 py-3 sm:px-4 sm:py-4 ${isPeak ? "bg-recap-accent text-background" : "bg-foreground/[0.04]"}`}
            >
              {!isPeak && (
                <span
                  aria-hidden
                  className="absolute inset-0 -z-10 bg-accent"
                  style={{ opacity: (value / amount) * 0.33 }}
                />
              )}
              <dt className="text-xs font-medium sm:text-sm">{MONTHS_SHORT[start + i]}</dt>
              <dd className="mt-1 text-base font-semibold tracking-tight tabular-nums sm:text-xl">
                {value > 0 ? formatUsd(value) : "—"}
              </dd>
            </In>
          );
        })}
      </dl>
    </div>
  );
}

function ModelTimelineCard({ summary }: { summary: RecapSummary }) {
  const runs = summary.modelRuns;
  const changes = summary.topModelChanges;
  const longest = runs.reduce((best, run) =>
    run.to - run.from > best.to - best.from ? run : best,
  );
  const length = longest.to - longest.from + 1;
  return (
    <div className="tm-duo">
      <div>
        <In i={0}>
          <h2 className="tm-story-line">
            Your top model changed{" "}
            <strong>{changes === 1 ? "once" : `${changes}\u00a0times`}</strong> this year.
          </h2>
        </In>
        <In i={1} className="tm-story-detail">
          {length > 1 ? (
            <>
              <strong className="wrap-anywhere">{longest.model}</strong> led by token count for{" "}
              {length} months straight.
            </>
          ) : (
            "No model led by token count two months in a row."
          )}
        </In>
      </div>
      <div role="list" className="divide-y divide-border border-y border-border">
        {runs.map(({ model, from, to }, i) => (
          <In
            key={from}
            role="listitem"
            i={i + 2}
            className="tm-leader grid grid-cols-[4.4rem_minmax(0,1fr)_30%] items-center gap-2 py-2 text-sm sm:grid-cols-[5rem_minmax(0,1fr)_32%] sm:gap-3"
          >
            <span className="text-xs text-muted-foreground sm:text-sm">
              {MONTHS_SHORT[from]}
              {to !== from ? `–${MONTHS_SHORT[to]}` : ""}
            </span>
            <span className="truncate font-medium tracking-tight sm:text-base" title={model}>
              {model}
            </span>
            <span aria-hidden className="grid grid-cols-12 gap-0.5">
              {MONTHS_SHORT.map((month, j) => (
                <span
                  key={month}
                  className={`h-3 ${j >= from && j <= to ? "bg-accent" : "bg-foreground/10"}`}
                />
              ))}
            </span>
          </In>
        ))}
      </div>
    </div>
  );
}

function DailyPulseCard({ summary }: { summary: RecapSummary }) {
  const days = summary.topSpendDays;
  const peak = days[0];
  if (!peak) return null;
  const ratio = (peak.totalUsd * summary.activeDays) / summary.totalSpendUsd;
  return (
    <div className="tm-duo">
      <In i={0}>
        <h2 className="tm-story-line">
          {ratio >= 1.05 ? (
            <>
              On your most expensive day, you spent <strong>{Number(ratio.toFixed(1))}×</strong>{" "}
              your daily average.
            </>
          ) : (
            <>
              These were your <strong>most expensive days.</strong>
            </>
          )}
        </h2>
      </In>
      <RecapDailyChart days={days} />
    </div>
  );
}

function ModelsCard({ summary }: { summary: RecapSummary }) {
  const models = summary.models.slice(0, 5);
  const top = models[0];
  if (top === undefined) {
    return null;
  }

  return (
    <div className="tm-duo">
      <div>
        <In i={0}>
          <h2 className="tm-story-line">
            You used <strong>{summary.modelCount}&nbsp;models</strong> this year.
          </h2>
        </In>
        <In i={1} className="tm-story-detail">
          {summary.modelCount > models.length ? (
            <>
              Your top five accounted for{" "}
              <strong>{Number(models.reduce((sum, m) => sum + m.sharePct, 0).toFixed(1))}%</strong>{" "}
              of your spend.
            </>
          ) : (
            "Here’s how your spend was split between them."
          )}
        </In>
      </div>
      <div role="list" className="divide-y divide-border border-y border-border">
        {models.map((m, idx) => {
          const isLead = idx === 0;
          const pct = (m.sharePct / Math.max(top.sharePct, 1)) * 100;

          return (
            <In
              i={2 + idx}
              role="listitem"
              key={m.model}
              className={isLead ? "tm-model py-5 sm:py-6" : "tm-model py-3.5"}
            >
              <div className="tm-model-row flex items-baseline justify-between gap-4">
                <div className="tm-model-name flex min-w-0 items-center gap-3">
                  <span
                    className={`w-3 shrink-0 tabular-nums ${
                      isLead
                        ? "text-base font-semibold text-recap-accent"
                        : "text-sm font-medium text-muted-foreground"
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <span
                    className={`${isLead ? "size-3.5" : "size-2.5"} shrink-0`}
                    style={{ backgroundColor: m.color }}
                  />
                  <span
                    className={`wrap-anywhere tracking-[-0.03em] text-foreground ${
                      isLead
                        ? "text-base font-bold sm:text-2xl"
                        : "text-base font-semibold sm:text-lg"
                    }`}
                  >
                    {m.model}
                  </span>
                </div>

                <div className="tm-model-cost flex shrink-0 items-baseline gap-3 tabular-nums">
                  <span
                    className={
                      isLead
                        ? "text-sm font-medium text-foreground/75 sm:text-base"
                        : "text-sm text-muted-foreground"
                    }
                  >
                    {formatUsd(m.spendUsd)}
                  </span>
                  <span
                    className={
                      isLead
                        ? "w-16 text-right text-xl font-bold text-foreground sm:text-2xl"
                        : "w-16 text-right text-sm font-semibold text-foreground"
                    }
                  >
                    {m.sharePct.toFixed(1)}%
                  </span>
                </div>
              </div>

              <div
                className={`${isLead ? "mt-3.5 h-2" : "mt-2 h-1.5"} w-full overflow-hidden bg-foreground/[0.08]`}
              >
                <span
                  className="tm-grow-x block h-full"
                  style={
                    {
                      "--i": 2 + idx,
                      backgroundColor: m.color,
                      width: `${pct}%`,
                    } as CSSProperties
                  }
                />
              </div>
            </In>
          );
        })}
      </div>
    </div>
  );
}

function AgentsCard({ summary }: { summary: RecapSummary }) {
  const maxShare = Math.max(...summary.agents.map((agent) => agent.sharePct), 1);
  return (
    <div className="tm-duo">
      <div>
        <In i={0}>
          <h2 className="tm-story-line">
            You split your tokens across{" "}
            <strong>
              <CountUp value={summary.agents.length} />
              &nbsp;coding agents.
            </strong>
          </h2>
        </In>
        {summary.multiAgentDays > 0 && (
          <In i={1} className="tm-story-detail">
            On{" "}
            <strong>
              {summary.multiAgentDays} {summary.multiAgentDays === 1 ? "day" : "days"}
            </strong>
            , you used more than one.
          </In>
        )}
      </div>
      <div role="list" className="divide-y divide-border border-y border-border">
        {summary.agents.slice(0, 6).map((agent, idx) => {
          const isLead = idx === 0;
          const pct = (agent.sharePct / maxShare) * 100;
          const Icon = Object.hasOwn(AGENT_ICONS, agent.source)
            ? AGENT_ICONS[agent.source as keyof typeof AGENT_ICONS]
            : undefined;
          return (
            <In
              i={3 + idx}
              role="listitem"
              key={agent.source}
              className="tm-agent flex flex-col gap-2.5 py-4"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-3">
                  {Icon === undefined ? null : (
                    <span className={isLead ? "text-foreground" : "text-foreground/75"}>
                      <Icon />
                    </span>
                  )}
                  <span className="truncate text-sm font-semibold text-foreground">
                    {agent.label}
                  </span>
                </span>
                <span className="flex shrink-0 items-baseline gap-3 text-sm tabular-nums">
                  <span className="text-muted-foreground">
                    {agent.sharePct > 0 && agent.sharePct < 0.1
                      ? "<0.1"
                      : Number(agent.sharePct.toFixed(1))}
                    %
                  </span>
                  <span className="font-semibold text-foreground">
                    {formatTokens(agent.totalTokens)}
                  </span>
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden bg-foreground/[0.08]">
                <span
                  className={`tm-grow-x block h-full ${isLead ? "bg-foreground" : "bg-foreground/55"}`}
                  style={
                    {
                      "--i": 4 + idx,
                      width: `${pct}%`,
                    } as CSSProperties
                  }
                />
              </div>
            </In>
          );
        })}
      </div>
    </div>
  );
}

function CadenceCard({ summary }: { summary: RecapSummary }) {
  const { streak } = summary;
  if (!streak) return null;

  const share = (100 * streak.tokens) / summary.totalTokens;
  const fullRun = streak.days === summary.activeDays;
  return (
    <div className="tm-duo">
      <div>
        <In i={0}>
          <h2 className="tm-story-line">
            Your longest streak lasted{" "}
            <strong>
              <CountUp value={streak.days} suffix=" days" duration={850} />.
            </strong>
          </h2>
        </In>
        <In i={1} className="tm-story-detail">
          From {formatMonthDay(streak.start)} to {formatMonthDay(streak.end)}, you used{" "}
          <strong>
            {fullRun
              ? "all"
              : `${share < 1 ? "less than 1" : share > 99 ? "over 99" : Math.round(share)}%`}
          </strong>{" "}
          of your year’s tokens.
        </In>
      </div>
      <In i={3}>
        <StreakCalendar summary={summary} />
      </In>
    </div>
  );
}

interface RecapStoryProps {
  avatarUrl: string | null;
  login: string;
  onClose: () => void;
  year: number;
}

function RecapStory({ avatarUrl, login, onClose, year }: RecapStoryProps) {
  const dailyQuery = useQuery(profileDailyQueryOptions(login, year));

  const loading = dailyQuery.isPending;
  const error = dailyQuery.isError && !dailyQuery.data;

  const summary = useMemo(() => {
    if (dailyQuery.data === undefined) {
      return null;
    }
    return buildRecapSummary({ avatarUrl, login }, dailyQuery.data, year);
  }, [avatarUrl, dailyQuery.data, login, year]);

  const cards = useMemo(() => {
    if (summary === null || summary.activeDays === 0) {
      return [ALL_CARDS[0]!];
    }
    return ALL_CARDS.filter((spec) => {
      if (spec.id === "peakMonth") return summary.monthComparison !== null;
      if (spec.id === "spendMonth") return summary.monthlySpend.filter(Boolean).length > 1;
      if (spec.id === "spend") return summary.totalSpendUsd > 0;
      if (spec.id === "dailyPulse") return summary.topSpendDays.length > 1;
      if (spec.id === "models") return summary.models.filter((m) => m.spendUsd > 0).length > 1;
      if (spec.id === "agents") return summary.agents.length > 1;
      if (spec.id === "timeline") return summary.topModelChanges > 0;
      if (spec.id === "cadence") return summary.longestStreakDays > 1;
      return true;
    });
  }, [summary]);

  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(prefersReducedMotion);
  const [held, setHeld] = useState(false);
  const [closing, setClosing] = useState(false);
  const [replayKey, setReplayKey] = useState(0);
  const [leaving, setLeaving] = useState<{ id: CardId; key: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const overlayRef = useRef<HTMLDialogElement>(null);
  const slideRef = useRef<HTMLElement>(null);
  const shownRef = useRef<{ id: CardId; key: string } | null>(null);
  const pressRef = useRef({ at: 0, timer: 0, x: 0, y: 0 });

  const safeIndex = Math.min(index, cards.length - 1);
  const card = cards[safeIndex] ?? ALL_CARDS[0]!;
  const isLast = card.id === "yourCard";
  const playable = cards.length > 1;
  const effectivelyPaused = paused || held || saving || !playable || isLast || closing;
  const activeKey = `${login}-${card.id}-${safeIndex}-${replayKey}`;

  useLayoutEffect(() => {
    const dialog = overlayRef.current!;
    const previousOverflow = document.body.style.overflow;
    dialog.showModal();
    dialog.focus({ preventScroll: true });
    document.body.style.overflow = "hidden";
    return () => {
      window.clearTimeout(pressRef.current.timer);
      dialog.close();
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    // Moving on with the keyboard while holding a card must not pause its successor.
    window.clearTimeout(pressRef.current.timer);
    pressRef.current.at = 0;
    setHeld(false);
    const prev = shownRef.current;
    shownRef.current = { id: card.id, key: activeKey };
    if (prev !== null && prev.key !== activeKey && !prefersReducedMotion()) {
      setLeaving(prev);
      const timer = window.setTimeout(() => setLeaving(null), EXIT_MS);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [activeKey, card.id]);

  useLayoutEffect(() => {
    // Replay and slide changes can remove or disable the focused control.
    const dialog = overlayRef.current;
    const focused = document.activeElement;
    if (dialog && (!dialog.contains(focused) || focused?.closest(":disabled, [inert]"))) {
      dialog.focus({ preventScroll: true });
    }

    setSaveFailed(false);
  }, [activeKey]);

  const save = async () => {
    const slide = slideRef.current;
    if (!slide || !summary || saving) return;
    setSaving(true);
    setSaveFailed(false);
    try {
      const { renderSlide, saveSlide } = await import("./export-card");
      const file = await renderSlide(slide, summary);
      if (slideRef.current !== slide) return;
      if (file) await saveSlide(file);
      else setSaveFailed(true);
    } catch {
      if (slideRef.current === slide) setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        setPaused(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const close = () => setClosing(true);
  useEffect(() => {
    if (!closing) return undefined;
    const timer = window.setTimeout(onClose, prefersReducedMotion() ? 0 : CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [closing, onClose]);

  const go = useCallback(
    (delta: number) => {
      setIndex((curr) => Math.max(0, Math.min(cards.length - 1, curr + delta)));
    },
    [cards.length],
  );

  const replay = useCallback(() => {
    setIndex(0);
    setPaused(prefersReducedMotion());
    setReplayKey((key) => key + 1);
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    } else if (event.key === " ") {
      const tag = (event.target as HTMLElement).tagName;
      if (tag !== "BUTTON" && tag !== "A") {
        event.preventDefault();
        setPaused((prev) => !prev);
      }
    } else if (event.key.toLowerCase() === "r") {
      event.preventDefault();
      replay();
    }
  };

  const onTapDown = (event: PointerEvent) => {
    if (
      !playable ||
      isLast ||
      event.button !== 0 ||
      !event.isPrimary ||
      (event.target instanceof Element && event.target.closest("[data-interactive],button,a"))
    ) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    pressRef.current = {
      at: Date.now(),
      timer: window.setTimeout(() => setHeld(true), HOLD_MS),
      x: event.clientX,
      y: event.clientY,
    };
  };

  const onTapUp = (event: PointerEvent) => {
    if (!event.isPrimary || !pressRef.current.at) return;
    const box = event.currentTarget.getBoundingClientRect();
    const delta = event.clientX < box.left + box.width * 0.28 ? -1 : 1;
    window.clearTimeout(pressRef.current.timer);
    const { at, x, y } = pressRef.current;
    pressRef.current.at = 0;
    const wasHold = Date.now() - at >= HOLD_MS;
    setHeld(false);
    if (!wasHold && Math.hypot(event.clientX - x, event.clientY - y) < 14) {
      go(delta);
    }
  };

  const onTapCancel = () => {
    pressRef.current.at = 0;
    window.clearTimeout(pressRef.current.timer);
    setHeld(false);
  };

  const renderCardBody = (id: CardId) => {
    if (id === "intro" || summary === null) {
      return (
        <IntroCard
          avatarUrl={avatarUrl}
          year={year}
          error={error}
          loading={loading}
          login={login}
          summary={summary}
        />
      );
    }
    switch (id) {
      case "total":
        return <TotalCard summary={summary} />;
      case "spend":
        return <SpendCard summary={summary} />;
      case "peakMonth":
        return <PeakMonthCard summary={summary} />;
      case "spendMonth":
        return <SpendMonthCard summary={summary} />;
      case "dailyPulse":
        return <DailyPulseCard summary={summary} />;
      case "models":
        return <ModelsCard summary={summary} />;
      case "timeline":
        return <ModelTimelineCard summary={summary} />;
      case "agents":
        return <AgentsCard summary={summary} />;
      case "cadence":
        return <CadenceCard summary={summary} />;
      case "yourCard":
        return <RecapCard summary={summary} />;
    }
  };

  const entries = [
    ...(leaving !== null && leaving.key !== activeKey ? [{ ...leaving, active: false }] : []),
    { active: true, id: card.id, key: activeKey },
  ];

  return (
    <dialog
      ref={overlayRef}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      aria-label={`Tokenmaxxing Recap for ${login}`}
      data-closing={closing ? "true" : "false"}
      onKeyDown={onKeyDown}
      className="tm-overlay outline-none"
    >
      <div className="absolute inset-0" aria-hidden="true" onClick={close} />

      <div className="tm-frame">
        <div
          className="tm-stage"
          style={{ "--tm-card-ms": `${card.ms || 6500}ms` } as CSSProperties}
        >
          <div className="tm-chrome">
            <span className="sr-only" aria-live="polite">
              {card.label}, slide {safeIndex + 1} of {cards.length}
            </span>
            <div className="tm-progress" role="group" aria-label="Recap slides">
              {cards.map((spec, idx) => {
                const state =
                  idx < safeIndex || (isLast && idx === safeIndex)
                    ? "done"
                    : idx === safeIndex
                      ? "active"
                      : "todo";
                return (
                  <button
                    key={`${spec.id}-${replayKey}`}
                    type="button"
                    aria-current={idx === safeIndex ? "step" : undefined}
                    aria-label={`${idx + 1}. ${spec.label}`}
                    onClick={() => setIndex(idx)}
                    className="tm-progress-seg"
                    data-state={state}
                    data-paused={effectivelyPaused ? "true" : "false"}
                  >
                    <span
                      key={idx === safeIndex ? activeKey : "idle"}
                      className="tm-progress-fill"
                      onAnimationEnd={
                        idx === safeIndex && !effectivelyPaused ? () => go(1) : undefined
                      }
                    />
                  </button>
                );
              })}
            </div>

            <div className="mt-2 flex h-10 items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <img alt="" className="size-5" height={20} src={DEFAULT_FAVICON_URL} width={20} />
                <span className="tm-site-name shrink-0 text-xs font-semibold text-foreground/90">
                  {SITE_NAME}
                </span>
                <span className="tm-site-name text-xs text-foreground/45">/</span>
                <span className="truncate font-mono text-xs text-foreground/75">@{login}</span>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {playable && (
                  <button
                    type="button"
                    onClick={save}
                    disabled={saving}
                    aria-label={`Save ${card.label} as PNG`}
                    aria-busy={saving}
                    className="tm-btn-press flex size-9 items-center justify-center text-foreground/75 hover:bg-foreground/10 hover:text-foreground"
                  >
                    {saving ? (
                      <CircleNotch
                        className="size-4 motion-safe:animate-spin"
                        weight="bold"
                        aria-hidden
                      />
                    ) : (
                      <DownloadSimple className="size-[18px]" weight="bold" aria-hidden />
                    )}
                  </button>
                )}
                {isLast ? (
                  <button
                    type="button"
                    onClick={replay}
                    aria-label="Replay"
                    className="tm-btn-press flex size-9 items-center justify-center text-foreground/75 hover:bg-foreground/10 hover:text-foreground"
                  >
                    <ArrowCounterClockwise className="size-4" weight="bold" aria-hidden />
                  </button>
                ) : playable ? (
                  <button
                    type="button"
                    onClick={() => setPaused((prev) => !prev)}
                    aria-label={paused ? "Resume story" : "Pause story"}
                    aria-keyshortcuts="Space"
                    className="tm-btn-press flex size-9 items-center justify-center text-foreground/75 hover:bg-foreground/10 hover:text-foreground"
                  >
                    {paused ? (
                      <Play className="size-4" weight="fill" aria-hidden="true" />
                    ) : (
                      <Pause className="size-4" weight="fill" aria-hidden="true" />
                    )}
                  </button>
                ) : null}

                <button
                  type="button"
                  onClick={close}
                  aria-label="Close Recap"
                  aria-keyshortcuts="Escape"
                  className="tm-btn-press flex size-9 items-center justify-center text-foreground/75 hover:bg-foreground/10 hover:text-foreground"
                >
                  <X className="size-4" weight="bold" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>

          {saveFailed && (
            <p
              role="alert"
              className="absolute inset-x-0 bottom-3 z-10 bg-background p-2 text-center text-sm"
            >
              Couldn’t save this slide. Try again.
            </p>
          )}
          {entries.map((entry) => (
            <section
              key={entry.key}
              ref={entry.active ? slideRef : undefined}
              className="tm-card"
              inert={!entry.active}
              onPointerDown={onTapDown}
              onPointerUp={onTapUp}
              onPointerCancel={onTapCancel}
              onLostPointerCapture={onTapCancel}
              data-card={entry.id}
              data-leaving={entry.active ? undefined : "true"}
              aria-hidden={entry.active ? undefined : "true"}
            >
              {renderCardBody(entry.id)}
            </section>
          ))}
        </div>

        <button
          type="button"
          className="tm-side-nav tm-side-prev"
          onClick={() => go(-1)}
          disabled={safeIndex === 0}
          aria-label="Previous slide"
        >
          <CaretLeft className="size-5" weight="bold" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="tm-side-nav tm-side-next"
          onClick={() => go(1)}
          disabled={isLast || !playable}
          aria-label="Next slide"
        >
          <CaretRight className="size-5" weight="bold" aria-hidden="true" />
        </button>
      </div>
    </dialog>
  );
}

export { RecapStory };
export type { RecapStoryProps };
