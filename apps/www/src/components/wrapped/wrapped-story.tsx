import {
  ArrowCounterClockwise,
  CaretLeft,
  CaretRight,
  DownloadSimple,
  Link as LinkIcon,
  Pause,
  Play,
  X,
} from "@phosphor-icons/react/ssr";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { CSSProperties, HTMLAttributes, PointerEvent, KeyboardEvent } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { DEFAULT_FAVICON_URL } from "../../lib/favicon";
import { formatInteger, formatTokens, formatUsd } from "../../lib/format";
import { profileDailyQueryOptions, profileQueryOptions } from "../../lib/queries";
import { SITE_NAME, siteUrl } from "../../lib/site";
import { buildWrappedSummary, type WrappedSummary } from "../../lib/wrapped";
import { AGENT_ICONS } from "../../routes/(home)/-components/agent-icons";
import { exportWrappedCardPng, type CardFinish, type CardFormat } from "./export-card";
import { WrappedCard } from "./wrapped-card";
import { WrappedDailyChart } from "./wrapped-daily-chart";

type CardId =
  | "agents"
  | "cadence"
  | "dailyPulse"
  | "intro"
  | "models"
  | "peakMonth"
  | "spend"
  | "total"
  | "yourCard";

interface CardSpec {
  beamOpacity: number;
  id: CardId;
  label: string;
  ms: number;
}

const ALL_CARDS: readonly CardSpec[] = [
  { beamOpacity: 0.9, id: "intro", label: "Intro", ms: 5400 },
  { beamOpacity: 0.85, id: "total", label: "Total tokens", ms: 6800 },
  { beamOpacity: 0.82, id: "spend", label: "Total spend", ms: 6400 },
  { beamOpacity: 0.85, id: "peakMonth", label: "Biggest month", ms: 6600 },
  { beamOpacity: 0.5, id: "dailyPulse", label: "Daily spend", ms: 7200 },
  { beamOpacity: 0.72, id: "models", label: "Top models", ms: 6800 },
  { beamOpacity: 0.74, id: "agents", label: "Coding agents", ms: 6600 },
  { beamOpacity: 0.72, id: "cadence", label: "Consistency", ms: 6800 },
  { beamOpacity: 0.65, id: "yourCard", label: "Your card", ms: 0 },
];

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const WEEKDAYS_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const HOLD_MS = 220;
const EXIT_MS = 180;
const CLOSE_MS = 180;

const GLYPH_EM: Record<string, number> = {
  " ": 0.22,
  $: 0.59,
  "+": 0.53,
  ",": 0.26,
  ".": 0.26,
};

function numberEm(text: string): string {
  let sum = 0.04;
  for (const glyph of text) {
    sum += GLYPH_EM[glyph] ?? (/\d/.test(glyph) ? 0.575 : 0.61);
  }
  return sum.toFixed(2);
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

function CountUp({
  className = "",
  delay = 160,
  duration = 920,
  prefix = "",
  suffix = "",
  value,
}: {
  className?: string;
  delay?: number;
  duration?: number;
  prefix?: string;
  suffix?: string;
  value: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);

  const fmt = useCallback(
    (num: number) => `${prefix}${formatInteger(Math.floor(num))}${suffix}`,
    [prefix, suffix],
  );

  const finalText = fmt(value);

  useEffect(() => {
    const node = ref.current;
    if (node === null) {
      return undefined;
    }
    const reduce = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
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
  error,
  loading,
  login,
  summary,
}: {
  error: boolean;
  loading: boolean;
  login: string;
  summary: WrappedSummary | null;
}) {
  const year = summary?.year ?? new Date().getUTCFullYear();
  const agentCount = summary?.agents.length ?? 0;

  return (
    <div className="tm-duo">
      <div className="flex flex-col items-start gap-4">
        <In i={0}>
          <p className="text-sm font-semibold text-white/60">Tokenmaxxing Wrapped {year}</p>
        </In>
        <In i={1} className="tm-scrim">
          <h2 className="text-balance text-4xl font-semibold leading-[1.04] tracking-[-0.04em] text-white sm:text-5xl lg:text-[3.5rem]">
            <span className="text-[#f06400]">@{login},</span>
            <span className="block">your {year} in tokens.</span>
          </h2>
        </In>
        <In i={2}>
          <p className="max-w-md text-base leading-relaxed text-white/65 tabular-nums">
            {loading
              ? "Loading your usage…"
              : error || summary === null
                ? "Could not load usage data right now. Close and try again."
                : `${formatInteger(summary.sessionCount)} sessions across ${agentCount} ${
                    agentCount === 1 ? "coding agent" : "coding agents"
                  }, counted together.`}
          </p>
        </In>
        {!loading && !error && summary !== null ? (
          <In i={3} className="mt-3">
            <span className="text-sm font-medium text-white/50">Click to continue</span>
          </In>
        ) : null}
      </div>

      <In i={1} className="flex items-center justify-center">
        <div
          data-focal=""
          className="flex size-44 items-center justify-center border border-white/12 bg-[#111218] sm:size-56"
        >
          <img
            alt=""
            className="size-24 sm:size-32"
            height={128}
            src={DEFAULT_FAVICON_URL}
            width={128}
          />
        </div>
      </In>
    </div>
  );
}

function TotalCard({ summary }: { summary: WrappedSummary }) {
  const parts = [
    { color: "#f06400", label: "Input & cache", value: summary.inputAndCacheTokens },
    { color: "#ffffff", label: "Output", value: summary.outputTokens },
  ];
  const total = Math.max(summary.totalTokens, 1);
  const heroText = formatInteger(summary.totalTokens);

  return (
    <div className="tm-duo">
      <div className="flex min-w-0 flex-col items-start">
        <In i={0}>
          <p className="text-sm font-semibold text-[#f06400]">Total tokens</p>
        </In>
        <In i={1} className="tm-scrim mt-3 w-full" data-focal="">
          <p
            className="tm-hero tm-fit font-bold tracking-[-0.05em] text-white"
            data-one={heroText.startsWith("1") ? "" : undefined}
            style={{ "--em": numberEm(heroText) } as CSSProperties}
          >
            <CountUp delay={160} duration={1050} value={summary.totalTokens} />
          </p>
        </In>
        <In i={2}>
          <p className="mt-3 text-lg font-medium text-white/65 sm:text-xl">
            tokens processed in {summary.year}
          </p>
        </In>
        <In i={3}>
          <p className="mt-3 max-w-md text-sm leading-relaxed text-white/50 tabular-nums">
            {formatTokens(summary.inputAndCacheTokens)} input and cached tokens alongside{" "}
            {formatTokens(summary.outputTokens)} generated output tokens.
          </p>
        </In>
      </div>

      <In i={3} className="border-t border-white/10 pt-5">
        <div className="mb-3 flex items-baseline justify-between text-sm">
          <span className="font-semibold text-white/65">Token breakdown</span>
          <span className="text-white/50 tabular-nums">
            {formatTokens(summary.totalTokens)} total
          </span>
        </div>
        <div
          className="tm-grow-x flex h-2.5 w-full gap-0.5 overflow-hidden bg-white/[0.06]"
          style={{ "--i": 3 } as CSSProperties}
        >
          {parts.map((part) => (
            <span
              key={part.label}
              className="block h-full"
              style={{
                backgroundColor: part.color,
                flex: `${Math.max(part.value / total, 0.03)} 1 0`,
              }}
            />
          ))}
        </div>
        <ol className="mt-5 divide-y divide-white/10 border-t border-white/10">
          {parts.map((part, idx) => (
            <In
              i={4 + idx}
              key={part.label}
              className="flex items-center justify-between py-3 text-sm"
            >
              <span className="flex items-center gap-2.5 text-white/65">
                <span className="size-2.5 shrink-0" style={{ backgroundColor: part.color }} />
                <span>{part.label}</span>
              </span>
              <span className="font-semibold text-white tabular-nums">
                {formatTokens(part.value)}{" "}
                <span className="ml-2 font-normal text-white/50">
                  {((part.value / total) * 100).toFixed(1)}%
                </span>
              </span>
            </In>
          ))}
        </ol>
      </In>
    </div>
  );
}

function SpendCard({ summary }: { summary: WrappedSummary }) {
  const roundedSpend = Math.round(summary.totalSpendUsd);
  const heroText = `$${formatInteger(roundedSpend)}`;
  const avgPerDay = formatUsd(summary.totalSpendUsd / Math.max(summary.activeDays, 1));
  const stats = [
    { label: "Sessions", value: formatInteger(summary.sessionCount) },
    { label: "Active days", value: `${summary.activeDays} of 365` },
    { label: "Average per active day", value: avgPerDay },
    {
      label: "Leaderboard rank",
      value: summary.leaderboardRank === null ? "—" : `#${formatInteger(summary.leaderboardRank)}`,
    },
  ];

  return (
    <div className="flex flex-1 flex-col justify-center">
      <div className="flex flex-col items-start">
        <In i={0}>
          <p className="text-sm font-semibold text-[#f06400]">Total spend</p>
        </In>
        <In i={1} className="tm-scrim mt-3 w-full" data-focal="">
          <p
            className="tm-hero tm-fit font-bold tracking-[-0.05em] text-white"
            style={{ "--em": numberEm(heroText), "--fw": 78 } as CSSProperties}
          >
            <CountUp delay={160} duration={950} prefix="$" value={roundedSpend} />
          </p>
        </In>
        <In i={2}>
          <p className="mt-3 text-lg font-medium text-white/65 sm:text-xl">
            in API-equivalent compute spend
          </p>
        </In>
        <In i={3}>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-white/50 tabular-nums">
            Calculated locally from model token pricing across {summary.activeDays} active days in{" "}
            {summary.year}.
          </p>
        </In>
      </div>

      <dl className="mt-10 grid grid-cols-2 border-y border-white/10 sm:grid-cols-4 sm:divide-x sm:divide-white/10">
        {stats.map((stat, idx) => (
          <In
            i={4 + idx}
            key={stat.label}
            className="flex flex-col gap-1.5 py-4 pr-4 sm:px-5 sm:first:pl-0 sm:last:pr-0"
          >
            <dt className="text-xs font-medium text-white/50">{stat.label}</dt>
            <dd className="text-xl font-semibold tracking-[-0.02em] text-white tabular-nums sm:text-2xl">
              {stat.value}
            </dd>
          </In>
        ))}
      </dl>
    </div>
  );
}

function PeakMonthCard({ summary }: { summary: WrappedSummary }) {
  const maxVal = Math.max(...summary.monthlySpend, 1);
  const peakIdx = summary.busiestMonth.index;

  return (
    <div className="tm-duo">
      <div className="flex min-w-0 flex-col items-start">
        <In i={0}>
          <p className="text-sm font-semibold text-[#f06400]">Biggest month</p>
        </In>
        <In i={1} className="tm-scrim mt-3 w-full" data-focal="">
          <p
            className="tm-hero tm-fit font-bold tracking-[-0.05em] text-white"
            data-word=""
            style={{ "--em": (summary.busiestMonth.name.length * 0.6).toFixed(2) } as CSSProperties}
          >
            {summary.busiestMonth.name}
          </p>
        </In>
        <In i={2}>
          <p className="mt-3 text-lg font-medium text-white/65 tabular-nums sm:text-xl">
            {formatUsd(summary.busiestMonth.spendUsd)} in API-equivalent spend
          </p>
        </In>
        {summary.peakDay !== null ? (
          <In i={3}>
            <p className="mt-3 max-w-md text-sm leading-relaxed text-white/50 tabular-nums">
              Your most expensive day was {summary.peakDay.fullDateLabel}:{" "}
              {formatUsd(summary.peakDay.spendUsd)}.
            </p>
          </In>
        ) : null}
      </div>

      <In i={3} className="border-t border-white/10 pt-5">
        <div className="mb-4 flex items-baseline justify-between text-sm">
          <span className="font-semibold text-white/65">Monthly spend</span>
          <span className="text-white/50 tabular-nums">Peak {formatUsd(maxVal)}</span>
        </div>
        <div className="flex h-48 items-end gap-1.5 border-b border-white/10 pb-3 sm:h-56 sm:gap-2">
          {summary.monthlySpend.map((val, idx) => {
            const isPeak = idx === peakIdx;
            const hPct = val > 0 ? Math.max(4, (val / maxVal) * 100) : 1.5;
            return (
              <div
                key={MONTHS_SHORT[idx]}
                className="flex h-full flex-1 flex-col items-center justify-end gap-2"
              >
                <div className="relative flex h-full w-full items-end">
                  <span
                    className="tm-grow-y block w-full"
                    style={
                      {
                        "--i": idx,
                        backgroundColor: isPeak ? "#f06400" : "rgba(255, 255, 255, 0.16)",
                        height: `${hPct}%`,
                      } as CSSProperties
                    }
                  />
                </div>
                <span
                  className={`text-[11px] font-medium ${isPeak ? "text-white" : "text-white/50"}`}
                >
                  <span className="hidden sm:inline">{MONTHS_SHORT[idx]}</span>
                  <span className="sm:hidden">{MONTHS_SHORT[idx]?.slice(0, 1)}</span>
                </span>
              </div>
            );
          })}
        </div>
      </In>
    </div>
  );
}

function DailyPulseCard({ summary }: { summary: WrappedSummary }) {
  return (
    <div className="flex flex-1 flex-col justify-center gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <In i={0}>
            <p className="text-sm font-semibold text-[#f06400]">Daily spend</p>
          </In>
          {summary.peakDay !== null ? (
            <In i={1} className="mt-2" data-focal="">
              <h2 className="text-2xl font-semibold tracking-[-0.035em] text-white tabular-nums sm:text-4xl">
                {formatUsd(summary.peakDay.spendUsd)} on {summary.peakDay.fullDateLabel}.
              </h2>
            </In>
          ) : null}
        </div>
        <In i={2} className="text-sm text-white/50">
          Hover any bar to inspect a day
        </In>
      </div>

      <In i={2} className="border-y border-white/10 py-4 sm:py-5" data-interactive="">
        <WrappedDailyChart series={summary.dailySeries} />
      </In>
    </div>
  );
}

function ModelsCard({ summary }: { summary: WrappedSummary }) {
  const models = summary.models.slice(0, 5);
  const top = models[0];
  if (top === undefined) {
    return null;
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center">
      <In i={0}>
        <p className="text-sm font-semibold text-[#f06400]">Top models in {summary.year}</p>
      </In>

      <ol className="mt-5 divide-y divide-white/10 border-y border-white/10">
        {models.map((m, idx) => {
          const isLead = idx === 0;
          const pct = Math.max(6, (m.sharePct / Math.max(top.sharePct, 1)) * 100);

          return (
            <In
              i={1 + idx}
              key={m.model}
              data-focal={isLead ? "" : undefined}
              className={isLead ? "py-5 sm:py-6" : "py-3.5"}
            >
              <div className="flex items-baseline justify-between gap-4">
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className={`w-5 shrink-0 tabular-nums ${
                      isLead
                        ? "text-base font-semibold text-[#f06400]"
                        : "text-sm font-medium text-white/50"
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <span
                    className={`${isLead ? "size-3.5" : "size-2.5"} shrink-0`}
                    style={{ backgroundColor: m.color }}
                  />
                  <span
                    className={`truncate tracking-[-0.03em] text-white ${
                      isLead
                        ? "text-2xl font-bold sm:text-4xl"
                        : "text-base font-semibold sm:text-lg"
                    }`}
                  >
                    {m.model}
                  </span>
                </div>

                <div className="flex shrink-0 items-baseline gap-3 tabular-nums">
                  <span
                    className={
                      isLead
                        ? "text-sm font-medium text-white/65 sm:text-base"
                        : "text-sm text-white/50"
                    }
                  >
                    {formatUsd(m.spendUsd)}
                  </span>
                  <span
                    className={
                      isLead
                        ? "w-16 text-right text-xl font-bold text-white sm:text-2xl"
                        : "w-16 text-right text-sm font-semibold text-white"
                    }
                  >
                    {m.sharePct.toFixed(1)}%
                  </span>
                </div>
              </div>

              <div
                className={`${isLead ? "mt-3.5 h-2" : "mt-2 h-1.5"} w-full overflow-hidden bg-white/[0.08]`}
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
      </ol>
    </div>
  );
}

function AgentsCard({ summary }: { summary: WrappedSummary }) {
  const maxShare = Math.max(...summary.agents.map((agent) => agent.sharePct), 1);
  const lead = summary.agents[0];
  const heroText = formatInteger(summary.sessionCount);

  return (
    <div className="tm-duo">
      <div className="flex min-w-0 flex-col items-start">
        <In i={0}>
          <p className="text-sm font-semibold text-[#f06400]">Coding agents</p>
        </In>
        <In i={1} className="tm-scrim mt-3 w-full" data-focal="">
          <p
            className="tm-hero tm-fit font-bold tracking-[-0.05em] text-white"
            data-one={heroText.startsWith("1") ? "" : undefined}
            style={{ "--em": numberEm(heroText) } as CSSProperties}
          >
            <CountUp delay={160} duration={900} value={summary.sessionCount} />
          </p>
        </In>
        <In i={2}>
          <p className="mt-3 text-lg font-medium text-white/65 sm:text-xl">
            sessions across {summary.agents.length}{" "}
            {summary.agents.length === 1 ? "coding agent" : "coding agents"}
          </p>
        </In>
        {lead !== undefined ? (
          <In i={3}>
            <p className="mt-3 max-w-md text-sm leading-relaxed text-white/50 tabular-nums">
              {lead.label} accounted for {lead.sharePct.toFixed(0)}% of your spend across{" "}
              {lead.activeDays} active days.
            </p>
          </In>
        ) : null}
      </div>

      <ol className="divide-y divide-white/10 border-y border-white/10">
        {summary.agents.map((agent, idx) => {
          const isLead = idx === 0;
          const pct = Math.max(6, (agent.sharePct / maxShare) * 100);
          const Icon = AGENT_ICONS[agent.source as keyof typeof AGENT_ICONS];
          return (
            <In i={3 + idx} key={agent.source} className="flex flex-col gap-2.5 py-4">
              <div className="flex items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-3">
                  {Icon === undefined ? null : (
                    <span className={isLead ? "text-white" : "text-white/65"}>
                      <Icon />
                    </span>
                  )}
                  <span className="truncate text-sm font-semibold text-white">{agent.label}</span>
                </span>
                <span className="flex shrink-0 items-baseline gap-3 text-sm tabular-nums">
                  <span className="text-white/50">{agent.activeDays} days</span>
                  <span className="font-semibold text-white">{formatUsd(agent.spendUsd)}</span>
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden bg-white/[0.08]">
                <span
                  className="tm-grow-x block h-full"
                  style={
                    {
                      "--i": 4 + idx,
                      backgroundColor: isLead ? "#ffffff" : "rgba(255, 255, 255, 0.38)",
                      width: `${pct}%`,
                    } as CSSProperties
                  }
                />
              </div>
            </In>
          );
        })}
      </ol>
    </div>
  );
}

function CadenceCard({ summary }: { summary: WrappedSummary }) {
  const maxW = Math.max(...summary.weekdaySpend, 1);
  const peakW = summary.peakWeekday.index;
  const heroText = `${summary.longestStreakDays} days`;

  return (
    <div className="tm-duo">
      <div className="flex min-w-0 flex-col items-start">
        <In i={0}>
          <p className="text-sm font-semibold text-[#f06400]">Consistency</p>
        </In>
        <In i={1} className="tm-scrim mt-3 w-full" data-focal="">
          <p
            className="tm-hero tm-fit font-bold tracking-[-0.05em] text-white"
            data-one={heroText.startsWith("1") ? "" : undefined}
            style={{ "--em": numberEm(heroText) } as CSSProperties}
          >
            <CountUp delay={160} duration={850} suffix=" days" value={summary.longestStreakDays} />
          </p>
        </In>
        <In i={2}>
          <p className="mt-3 text-lg font-medium text-white/65 sm:text-xl">
            longest unbroken streak
          </p>
        </In>
        <In i={3}>
          <p className="mt-3 max-w-md text-sm leading-relaxed text-white/50 tabular-nums">
            Active on {summary.activeDays} of 365 days. {summary.peakWeekday.name}s accounted for{" "}
            {summary.peakWeekday.sharePct.toFixed(1)}% of spend.
          </p>
        </In>
      </div>

      <In i={3} className="border-t border-white/10 pt-5">
        <div className="mb-4 flex items-baseline justify-between text-sm">
          <span className="font-semibold text-white/65">Spend by weekday</span>
          <span className="text-white/50">{summary.peakWeekday.name} peak</span>
        </div>
        <div className="grid h-44 grid-cols-7 items-end gap-2.5 border-b border-white/10 pb-3 sm:h-52">
          {summary.weekdaySpend.map((val, idx) => {
            const isPeak = idx === peakW;
            return (
              <div
                key={WEEKDAYS_SHORT[idx]}
                className="flex h-full flex-col items-center justify-end gap-2"
              >
                <div className="flex h-full w-full items-end">
                  <span
                    className="tm-grow-y block w-full"
                    style={
                      {
                        "--i": idx,
                        backgroundColor: isPeak ? "#f06400" : "rgba(255, 255, 255, 0.18)",
                        height: `${val > 0 ? Math.max(8, (val / maxW) * 100) : 2}%`,
                      } as CSSProperties
                    }
                  />
                </div>
                <span
                  className={`text-[11px] font-medium ${isPeak ? "text-white" : "text-white/50"}`}
                >
                  {WEEKDAYS_SHORT[idx]}
                </span>
              </div>
            );
          })}
        </div>
      </In>
    </div>
  );
}

const CARD_FORMATS: readonly { id: CardFormat; label: string }[] = [
  { id: "story", label: "Story" },
  { id: "square", label: "Square" },
  { id: "og", label: "Link preview" },
];

const CARD_FINISHES: readonly { dot: string; id: CardFinish; label: string }[] = [
  { dot: "#101116", id: "dark", label: "Dark" },
  { dot: "#fcfcfa", id: "light", label: "Light" },
];

function YourCard({
  isPreview,
  onClose,
  onReplay,
  summary,
}: {
  isPreview: boolean;
  onClose: () => void;
  onReplay: () => void;
  summary: WrappedSummary;
}) {
  const [finish, setFinish] = useState<CardFinish>("dark");
  const [format, setFormat] = useState<CardFormat>("og");
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  const shareUrl = siteUrl(`/${encodeURIComponent(summary.login)}`);

  const handleSave = async () => {
    setSaving(true);
    await exportWrappedCardPng(summary, finish, format);
    window.setTimeout(() => setSaving(false), 350);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="tm-duo">
      <div className="flex flex-col items-start gap-5" data-interactive="">
        <In i={0}>
          <h2 className="text-3xl font-semibold tracking-[-0.04em] text-white sm:text-4xl">
            That&apos;s {isPreview ? `@${summary.login}'s` : "your"} {summary.year}. Share it.
          </h2>
        </In>

        <In i={1} className="flex flex-wrap items-center gap-2.5">
          <div
            className="inline-flex border border-white/15 bg-white/[0.04] p-0.5 text-xs"
            role="group"
            aria-label="Card size"
          >
            {CARD_FORMATS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={format === entry.id}
                onClick={() => setFormat(entry.id)}
                className={`tm-btn-press px-3 py-1.5 font-medium ${
                  format === entry.id ? "bg-white text-[#111217]" : "text-white/65 hover:text-white"
                }`}
              >
                {entry.label}
              </button>
            ))}
          </div>

          <div
            className="inline-flex border border-white/15 bg-white/[0.04] p-0.5 text-xs"
            role="group"
            aria-label="Card appearance"
          >
            {CARD_FINISHES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={finish === entry.id}
                onClick={() => setFinish(entry.id)}
                className={`tm-btn-press inline-flex items-center gap-1.5 px-3 py-1.5 font-medium ${
                  finish === entry.id ? "bg-white text-[#111217]" : "text-white/65 hover:text-white"
                }`}
              >
                <span
                  className="size-2.5 border border-black/25"
                  style={{ backgroundColor: entry.dot }}
                />
                <span>{entry.label}</span>
              </button>
            ))}
          </div>
        </In>

        <In i={2} className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="tm-btn-press inline-flex h-10 items-center gap-2 bg-white px-5 text-sm font-semibold text-[#111217] hover:bg-white/90 disabled:opacity-55"
          >
            <DownloadSimple className="size-4" weight="bold" aria-hidden="true" />
            <span>{saving ? "Saving…" : "Save image"}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="tm-btn-press inline-flex h-10 items-center gap-2 border border-white/15 bg-white/[0.05] px-4 text-sm font-medium text-white hover:bg-white/10"
          >
            <LinkIcon className="size-4" weight="bold" aria-hidden="true" />
            <span className="tm-swap">
              <span data-off={copied ? "true" : undefined}>Copy link</span>
              <span data-off={!copied ? "true" : undefined}>Link copied</span>
            </span>
          </button>
        </In>

        <In i={3} className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={onReplay}
            className="tm-btn-press inline-flex items-center gap-1.5 text-sm font-medium text-white/55 hover:text-white"
          >
            <ArrowCounterClockwise className="size-3.5" weight="bold" aria-hidden="true" />
            <span>Replay</span>
          </button>
          {isPreview ? (
            <Link
              to="/login"
              onClick={onClose}
              className="text-sm font-medium text-[#f06400] hover:underline"
            >
              Sign in to see yours
            </Link>
          ) : null}
        </In>
      </div>

      <In i={1} className="flex items-center justify-center" data-focal="" data-interactive="">
        <WrappedCard finish={finish} format={format} summary={summary} />
      </In>
    </div>
  );
}

interface WrappedStoryProps {
  isPreview?: boolean;
  login: string;
  onClose: () => void;
  open: boolean;
}

function WrappedStory({ isPreview = false, login, onClose, open }: WrappedStoryProps) {
  const profileQuery = useQuery({
    ...profileQueryOptions(login),
    enabled: open && login.length > 0,
  });
  const dailyQuery = useQuery({
    ...profileDailyQueryOptions(login),
    enabled: open && login.length > 0,
  });

  const loading = profileQuery.isPending || dailyQuery.isPending;
  const error = profileQuery.isError || dailyQuery.isError;

  const summary = useMemo(() => {
    if (profileQuery.data === undefined || dailyQuery.data === undefined) {
      return null;
    }
    return buildWrappedSummary(profileQuery.data, dailyQuery.data);
  }, [dailyQuery.data, profileQuery.data]);

  const cards = useMemo(() => {
    if (summary === null) {
      return [ALL_CARDS[0]!];
    }
    return ALL_CARDS.filter((spec) => {
      if (spec.id === "dailyPulse") {
        return summary.dailySeries.length > 0;
      }
      if (spec.id === "models") {
        return summary.models.length > 0;
      }
      if (spec.id === "agents") {
        return summary.agents.length > 0;
      }
      return true;
    });
  }, [summary]);

  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [closing, setClosing] = useState(false);
  const [replayKey, setReplayKey] = useState(0);
  const [leaving, setLeaving] = useState<{ id: CardId; key: string } | null>(null);
  const [focal, setFocal] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.45 });

  const overlayRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const shownRef = useRef<{ id: CardId; key: string } | null>(null);
  const pressRef = useRef({ at: 0, timer: 0, x: 0, y: 0 });

  const safeIndex = Math.min(index, cards.length - 1);
  const card = cards[safeIndex] ?? ALL_CARDS[0]!;
  const isLast = card.id === "yourCard";
  const effectivelyPaused = paused || held || loading || error || isLast;
  const activeKey = `${login}-${card.id}-${safeIndex}-${replayKey}`;

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    setIndex(0);
    setPaused(false);
    setClosing(false);
    setLeaving(null);
    shownRef.current = null;
    const raf = window.requestAnimationFrame(() =>
      overlayRef.current?.focus({ preventScroll: true }),
    );
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.cancelAnimationFrame(raf);
      document.body.style.overflow = prevOverflow;
    };
  }, [login, open]);

  useEffect(() => {
    const prev = shownRef.current;
    shownRef.current = { id: card.id, key: activeKey };
    if (prev !== null && prev.key !== activeKey && open) {
      setLeaving(prev);
      const timer = window.setTimeout(() => setLeaving(null), EXIT_MS);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [activeKey, card.id, open]);

  useLayoutEffect(() => {
    if (!open) {
      return undefined;
    }
    const stage = stageRef.current;
    const activeEl = stage?.querySelector(`.tm-card[data-card="${card.id}"]:not([data-leaving])`);
    if (stage === null || activeEl === null || activeEl === undefined) {
      return undefined;
    }

    const measure = () => {
      const target = activeEl.querySelector("[data-focal]");
      if (target === null) {
        setFocal({ x: 0.5, y: 0.45 });
        return;
      }
      const sBox = stage.getBoundingClientRect();
      const tBox = target.getBoundingClientRect();
      if (sBox.width > 0 && sBox.height > 0) {
        setFocal({
          x: (tBox.left + tBox.width / 2 - sBox.left) / sBox.width,
          y: (tBox.top + tBox.height / 2 - sBox.top) / sBox.height,
        });
      }
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [activeKey, card.id, open]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const onVisibility = () => {
      if (document.hidden) {
        setPaused(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [open]);

  const close = useCallback(() => {
    if (closing) {
      return;
    }
    setClosing(true);
    window.setTimeout(() => {
      setClosing(false);
      onClose();
    }, CLOSE_MS);
  }, [closing, onClose]);

  const go = useCallback(
    (delta: number) => {
      setIndex((curr) => Math.max(0, Math.min(cards.length - 1, curr + delta)));
    },
    [cards.length],
  );

  const replay = useCallback(() => {
    setIndex(0);
    setPaused(false);
    setReplayKey((key) => key + 1);
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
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
    if (event.button !== 0) {
      return;
    }
    pressRef.current = {
      at: Date.now(),
      timer: window.setTimeout(() => setHeld(true), HOLD_MS),
      x: event.clientX,
      y: event.clientY,
    };
  };

  const onTapUp = (delta: number) => (event: PointerEvent) => {
    window.clearTimeout(pressRef.current.timer);
    const { at, x, y } = pressRef.current;
    const wasHold = Date.now() - at >= HOLD_MS;
    setHeld(false);
    if (!wasHold && Math.hypot(event.clientX - x, event.clientY - y) < 14) {
      go(delta);
    }
  };

  const onTapCancel = () => {
    window.clearTimeout(pressRef.current.timer);
    setHeld(false);
  };

  if (!open) {
    return null;
  }

  const renderCardBody = (id: CardId) => {
    if (id === "intro" || summary === null) {
      return <IntroCard error={error} loading={loading} login={login} summary={summary} />;
    }
    switch (id) {
      case "total":
        return <TotalCard summary={summary} />;
      case "spend":
        return <SpendCard summary={summary} />;
      case "peakMonth":
        return <PeakMonthCard summary={summary} />;
      case "dailyPulse":
        return <DailyPulseCard summary={summary} />;
      case "models":
        return <ModelsCard summary={summary} />;
      case "agents":
        return <AgentsCard summary={summary} />;
      case "cadence":
        return <CadenceCard summary={summary} />;
      case "yourCard":
        return (
          <YourCard isPreview={isPreview} onClose={close} onReplay={replay} summary={summary} />
        );
    }
  };

  const entries = [
    ...(leaving !== null && leaving.key !== activeKey ? [{ ...leaving, active: false }] : []),
    { active: true, id: card.id, key: activeKey },
  ];

  return (
    <div
      ref={overlayRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Tokenmaxxing Wrapped for ${login}`}
      data-closing={closing ? "true" : "false"}
      onKeyDown={onKeyDown}
      className="tm-overlay outline-none"
    >
      <div className="absolute inset-0" aria-hidden="true" onClick={close} />

      <div className="tm-frame">
        <div
          ref={stageRef}
          className="tm-stage"
          style={
            {
              "--tm-beam-o": card.beamOpacity,
              "--tm-card-ms": `${card.ms || 6500}ms`,
              "--tm-focal-x": focal.x,
              "--tm-focal-y": focal.y,
            } as CSSProperties
          }
        >
          <div className="tm-beam-track" aria-hidden="true">
            <div key={replayKey} className="tm-beam-core">
              <span className="tm-lobe tm-lobe-l" />
              <span className="tm-lobe tm-lobe-r" />
            </div>
          </div>

          <div className="tm-chrome">
            <div className="tm-progress" role="tablist" aria-label="Wrapped slides">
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
                    role="tab"
                    aria-selected={idx === safeIndex}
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

            <div className="mt-2 flex h-10 items-center justify-between">
              <div className="flex items-center gap-2">
                <img alt="" className="size-5" height={20} src={DEFAULT_FAVICON_URL} width={20} />
                <span className="text-xs font-semibold text-white/90">{SITE_NAME}</span>
                <span className="text-xs text-white/35">/</span>
                <span className="font-mono text-xs text-white/65">@{login}</span>
              </div>

              <div className="flex items-center gap-1">
                {!isLast && !loading && !error ? (
                  <button
                    type="button"
                    onClick={() => setPaused((prev) => !prev)}
                    aria-label={paused ? "Resume story" : "Pause story"}
                    title={paused ? "Play (Space)" : "Pause (Space)"}
                    className="tm-btn-press flex size-9 items-center justify-center text-white/75 hover:bg-white/10 hover:text-white"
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
                  aria-label="Close Wrapped"
                  title="Close (Esc)"
                  className="tm-btn-press flex size-9 items-center justify-center text-white/75 hover:bg-white/10 hover:text-white"
                >
                  <X className="size-4" weight="bold" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>

          {!isLast && !loading && !error ? (
            <>
              <div
                className="absolute inset-y-0 left-0 z-[2] w-[28%] cursor-pointer"
                aria-hidden="true"
                onPointerDown={onTapDown}
                onPointerUp={onTapUp(-1)}
                onPointerLeave={onTapCancel}
                onPointerCancel={onTapCancel}
              />
              <div
                className="absolute inset-y-0 right-0 z-[2] w-[72%] cursor-pointer"
                aria-hidden="true"
                onPointerDown={onTapDown}
                onPointerUp={onTapUp(1)}
                onPointerLeave={onTapCancel}
                onPointerCancel={onTapCancel}
              />
            </>
          ) : null}

          {entries.map((entry) => (
            <section
              key={entry.key}
              className="tm-card"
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
          disabled={isLast || loading || error}
          aria-label="Next slide"
        >
          <CaretRight className="size-5" weight="bold" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export { WrappedStory };
export type { WrappedStoryProps };
