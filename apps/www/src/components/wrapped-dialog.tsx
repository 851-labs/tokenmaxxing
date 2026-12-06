import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, DownloadSimple, Gift } from "@phosphor-icons/react/ssr";

import { cn } from "../lib/cn";
import { formatInteger, formatPercent, formatTokens } from "../lib/format";
import {
  barPercent,
  decemberYear,
  formatWrappedDay,
  wrappedWeekdayName,
  peakBar,
  summaryFacts,
  type WrappedBar,
  type WrappedRecap,
} from "../lib/wrapped";
import { AnimatedNumber } from "./animated-value";
import { Avatar } from "./ui/avatar";
import { Button, buttonClassName } from "./ui/button";
import { Dialog } from "./ui/dialog";

const DAY_MS = 86_400_000;

function useWrappedYear() {
  const [year, setYear] = useState<number | null>(null);
  useEffect(() => {
    let timer: number;
    const update = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setYear(decemberYear(now));
      timer = window.setTimeout(update, DAY_MS - (now.getTime() % DAY_MS));
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return year;
}

const SLIDES = [
  "Total tokens",
  "By month",
  "By weekday",
  "Activity",
  "Models and agents",
  "Year in review",
];

function WrappedDialog({
  avatarUrl = null,
  community = false,
  getRecap,
  label,
  slug,
}: {
  avatarUrl?: string | null;
  community?: boolean;
  getRecap: (year: number) => WrappedRecap;
  label: string;
  slug: string;
}) {
  const year = useWrappedYear();
  if (year === null) return null;
  return (
    <Dialog key={year}>
      <Dialog.Trigger
        className={cn(
          buttonClassName({ size: community ? "md" : "sm", variant: "outline" }),
          community ? "w-full whitespace-nowrap sm:w-auto" : "shrink-0 max-sm:p-2",
        )}
      >
        <Gift aria-hidden className="size-4" />
        <span className={community ? undefined : "max-sm:sr-only"}>
          {community ? `${year} Wrapped` : "Wrapped"}
        </span>
      </Dialog.Trigger>
      <Dialog.Content className="sm:w-[42rem]" title={`Wrapped ${year}`}>
        <WrappedStory
          avatarUrl={avatarUrl}
          getRecap={() => getRecap(year)}
          label={label}
          slug={slug}
        />
      </Dialog.Content>
    </Dialog>
  );
}

function WrappedStory({
  avatarUrl,
  getRecap,
  label,
  slug,
}: {
  avatarUrl: string | null;
  getRecap: () => WrappedRecap;
  label: string;
  slug: string;
}) {
  const [recap] = useState(getRecap);
  const [slide, setSlide] = useState(0);
  const [exportState, setExportState] = useState<"idle" | "saving" | "failed">("idle");

  if (recap.totalTokens === 0) {
    return (
      <p className="border border-border bg-background p-6 text-muted-foreground">
        No token usage recorded in {recap.year} yet.
      </p>
    );
  }

  const last = SLIDES.length - 1;
  const move = (offset: number) =>
    setSlide((current) => Math.min(last, Math.max(0, current + offset)));
  const save = async () => {
    setExportState("saving");
    try {
      const { downloadWrappedPng } = await import("../lib/wrapped-png");
      await downloadWrappedPng(recap, label, slug, avatarUrl);
      setExportState("idle");
    } catch {
      setExportState("failed");
    }
  };

  return (
    <div
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          move(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <div aria-hidden className="mb-4 flex gap-1">
        {SLIDES.map((title, index) => (
          <span
            className={cn(
              "h-1 flex-1",
              index === slide ? "bg-accent" : index < slide ? "bg-foreground" : "bg-border",
            )}
            key={title}
          />
        ))}
      </div>
      <p aria-live="polite" className="sr-only">
        Slide {slide + 1} of {SLIDES.length}, {SLIDES[slide]}
      </p>
      <div className="min-h-[22rem] border border-border bg-background">
        <div className="flex items-center gap-3 border-b border-border bg-muted px-4 py-3 sm:px-6">
          {avatarUrl ? (
            <Avatar src={avatarUrl} priority size={36} />
          ) : (
            <span className="grid size-9 shrink-0 place-items-center border border-border bg-card text-accent">
              <Gift aria-hidden className="size-5" />
            </span>
          )}
          <span className="min-w-0 truncate font-mono text-sm">{label}</span>
        </div>
        <div className="min-w-0 p-4 motion-safe:animate-value-swap sm:p-6" key={slide}>
          <h3 className="mb-4 font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase">
            {SLIDES[slide]}
          </h3>
          <WrappedSlide recap={recap} slide={slide} />
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <Button
          aria-label="Previous slide"
          className="min-h-11"
          disabled={slide === 0}
          onClick={() => move(-1)}
          size="md"
          variant="outline"
        >
          <ArrowLeft aria-hidden className="size-4" />
          Back
        </Button>
        <span aria-hidden className="font-mono text-xs text-muted-foreground tabular-nums">
          {slide + 1} / {SLIDES.length}
        </span>
        {slide === last ? (
          <Dialog.Close className={cn(buttonClassName({ size: "md" }), "min-h-11")}>
            Done
          </Dialog.Close>
        ) : (
          <Button className="min-h-11" onClick={() => move(1)} size="md">
            Next
            <ArrowRight aria-hidden className="size-4" />
          </Button>
        )}
      </div>
      {slide === last ? (
        <Button
          className="mt-4 min-h-11 border-accent bg-accent/10"
          fullWidth
          variant="outline"
          disabled={exportState === "saving"}
          onClick={() => void save()}
          size="md"
        >
          <DownloadSimple aria-hidden className="size-4" />
          {exportState === "saving" ? "Saving…" : "Export PNG"}
        </Button>
      ) : null}
      {exportState === "failed" && slide === last ? (
        <p className="mt-2 text-sm text-muted-foreground" role="alert">
          Couldn’t export the image. Try again.
        </p>
      ) : null}
    </div>
  );
}

function WrappedSlide({ recap, slide }: { recap: WrappedRecap; slide: number }) {
  switch (slide) {
    case 0:
      return (
        <>
          <TokenCounter value={recap.totalTokens} />
          <div className="mt-6 grid grid-cols-2 gap-px border border-border bg-border">
            <WrappedFact label="Active days">{formatInteger(recap.activeDays)}</WrappedFact>
            <WrappedFact label="Spend">
              <AnimatedNumber kind="usd" value={recap.spendUsd} />
            </WrappedFact>
            {recap.users === undefined ? null : (
              <WrappedFact label="Active users">{formatInteger(recap.users)}</WrappedFact>
            )}
            <WrappedFact label="Longest streak">
              {formatInteger(recap.longestStreak)} days
            </WrappedFact>
            {recap.users === undefined ? (
              <WrappedFact label="Tokens per active day">
                {formatTokens(recap.totalTokens / recap.activeDays)}
              </WrappedFact>
            ) : null}
          </div>
        </>
      );
    case 1: {
      const peak = peakBar(recap.months);
      if (peak === null) return null;
      const month = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(
        Date.UTC(recap.year, recap.months.indexOf(peak), 1),
      );
      return (
        <>
          <PeakHeading bar={{ ...peak, label: month }} />
          <ColumnChart bars={recap.months} label="Tokens by month" />
          <p className="mt-4 border-t border-border pt-3 text-muted-foreground">
            {month} accounted for {formatPercent((peak.value / recap.totalTokens) * 100)} of the
            year’s tokens. Usage was recorded in{" "}
            {recap.months.filter((month) => month.value > 0).length} of 12 months.
          </p>
        </>
      );
    }
    case 2: {
      const peak = peakBar(recap.weekdays);
      return (
        <>
          <PeakHeading bar={peak && { ...peak, label: wrappedWeekdayName(recap.weekdays, peak) }} />
          <ColumnChart bars={recap.weekdays} label="Tokens by weekday" />
          {recap.busiestDay === null ? null : (
            <p className="mt-5 border-t border-border pt-3 text-muted-foreground">
              Busiest day{" "}
              <span className="text-foreground">{formatWrappedDay(recap.busiestDay.label)}</span>
              {" · "}
              {formatTokens(recap.busiestDay.value)} tokens
            </p>
          )}
        </>
      );
    }
    case 3:
      return (
        <>
          <p className="text-4xl font-semibold tracking-tight">
            <CountUp kind="integer" value={recap.longestStreak} /> days in a row
          </p>
          <p className="mt-2 text-muted-foreground">
            The longest run of consecutive days with token activity this year.
          </p>
          <div className="mt-5 grid grid-cols-2 gap-px border border-border bg-border">
            <WrappedFact label="Active days">{formatInteger(recap.activeDays)}</WrappedFact>
            <WrappedFact label="Tokens per active day">
              {formatTokens(recap.totalTokens / recap.activeDays)}
            </WrappedFact>
            <WrappedFact label="Tokens on record day">
              {formatTokens(recap.busiestDay?.value ?? 0)}
            </WrappedFact>
            {recap.lifetimeSessions === undefined ? (
              <WrappedFact label="Active weekdays">
                {recap.weekdays.filter((day) => day.value > 0).length} of 7
              </WrappedFact>
            ) : (
              <WrappedFact label="Sessions · all time">
                {formatInteger(recap.lifetimeSessions)}
              </WrappedFact>
            )}
          </div>
        </>
      );
    case 4: {
      const other =
        recap.totalTokens - recap.models.reduce((total, model) => total + model.value, 0);
      const models = other > 0 ? [...recap.models, { label: "Other", value: other }] : recap.models;
      return (
        <div className="grid gap-6 sm:grid-cols-2">
          <Ranking bars={models} label="Top models" />
          <Ranking bars={recap.agents} label="Top agents" />
        </div>
      );
    }
    default:
      return (
        <>
          <p className="text-4xl font-semibold tracking-tight">
            {formatTokens(recap.totalTokens)}{" "}
            <span className="text-base font-normal text-muted-foreground">tokens</span>
          </p>
          <div className="mt-5 grid grid-cols-2 gap-px border border-border bg-border">
            {summaryFacts(recap).map(({ label, value }) => (
              <WrappedFact key={label} label={label}>
                {value}
              </WrappedFact>
            ))}
          </div>
        </>
      );
  }
}

function CountUp({ kind, value }: { kind: "integer" | "tokens"; value: number }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setCount(value));
    return () => window.cancelAnimationFrame(frame);
  }, [value]);
  return <AnimatedNumber kind={kind} value={count} />;
}

function TokenCounter({ value }: { value: number }) {
  return (
    <p
      aria-label={`${formatTokens(value)} tokens`}
      className="font-mono text-5xl font-semibold tracking-tight tabular-nums sm:text-7xl"
    >
      <span aria-hidden>
        <CountUp kind="tokens" value={value} />
      </span>
    </p>
  );
}

function WrappedFact({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="min-w-0 bg-card p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-mono text-sm break-words">{children}</p>
    </div>
  );
}

function PeakHeading({ bar }: { bar: WrappedBar | null }) {
  if (bar === null) return null;
  return (
    <p className="text-4xl font-semibold tracking-tight">
      {bar.label}{" "}
      <span className="text-base font-normal text-muted-foreground">
        {formatTokens(bar.value)} tokens
      </span>
    </p>
  );
}

function ColumnChart({ bars, label }: { bars: readonly WrappedBar[]; label: string }) {
  const peak = peakBar(bars);
  return (
    <ul
      aria-label={label}
      className="mt-5 grid gap-1 sm:gap-2"
      style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }}
    >
      {bars.map((bar, index) => (
        <li
          className="min-w-0 text-center"
          key={bar.label}
          title={`${bar.label} · ${formatTokens(bar.value)} tokens`}
        >
          <div aria-hidden className="flex h-24 items-end bg-muted sm:h-32">
            <div
              className={cn(
                "w-full origin-bottom motion-safe:animate-wrapped-bar",
                bar === peak ? "bg-accent" : "bg-foreground/60",
              )}
              style={{
                height: `${barPercent(bar, peak?.value ?? 0)}%`,
                animationDelay: `${index * 28}ms`,
              }}
            />
          </div>
          <span className="mt-2 block font-mono text-[9px] text-muted-foreground sm:text-xs">
            {bar.label}
            <span className="sr-only">, {formatTokens(bar.value)} tokens</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function Ranking({ bars, label }: { bars: readonly WrappedBar[]; label: string }) {
  const peak = peakBar(bars)?.value ?? 0;
  return (
    <section className="min-w-0">
      <h4 className="mb-3 font-medium">{label}</h4>
      {bars.length === 0 ? (
        <p className="text-muted-foreground">No data</p>
      ) : (
        <ol className="space-y-3">
          {bars.map((bar, index) => (
            <li key={bar.label}>
              <div className="mb-1 flex justify-between gap-2 font-mono text-xs">
                <span className="min-w-0 break-words">{bar.label}</span>
                <span className="shrink-0 text-muted-foreground">
                  {formatTokens(bar.value)}
                  <span className="sr-only"> tokens</span>
                </span>
              </div>
              <div aria-hidden className="h-1.5 bg-muted">
                <div
                  className={cn(
                    "h-full origin-left motion-safe:animate-wrapped-rank",
                    index === 0 ? "bg-accent" : "bg-foreground/60",
                  )}
                  style={{ width: `${barPercent(bar, peak)}%`, animationDelay: `${index * 65}ms` }}
                />
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export { WrappedDialog };
