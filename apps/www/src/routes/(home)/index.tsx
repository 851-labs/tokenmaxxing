import { Collapsible } from "@base-ui/react/collapsible";
import { LockSimple } from "@phosphor-icons/react/ssr";
import { Link, createFileRoute, stripSearchParams, useNavigate } from "@tanstack/react-router";
import {
  DEFAULT_LEADERBOARD_METRIC,
  DEFAULT_LEADERBOARD_WINDOW,
  LeaderboardMetric,
  LeaderboardWindow,
} from "@tokenmaxxing/api-contract";
import * as Schema from "effect/Schema";

import { AGENT_ICONS } from "./-components/agent-icons";
import { BootstrapCommand } from "./-components/bootstrap-command";
import { FAQ_ITEMS } from "./-components/faq-items";
import { Leaderboard } from "./-components/leaderboard";
import { SegmentedControl, type SegmentedOption } from "../../components/ui/segmented-control";
import { SUPPORTED_AGENTS } from "../../lib/agents";
import { faqPageSchema, jsonLdScript, softwareApplicationSchema } from "../../lib/jsonld";
import { leaderboardQueryOptions } from "../../lib/queries";
import { searchParam } from "../../lib/search";
import { pageHead } from "../../lib/seo";
import { SITE_NAME } from "../../lib/site";

const leaderboardSearchSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    metric: searchParam(LeaderboardMetric, DEFAULT_LEADERBOARD_METRIC),
    window: searchParam(LeaderboardWindow, DEFAULT_LEADERBOARD_WINDOW),
  }),
);

type LeaderboardSearch = typeof leaderboardSearchSchema.Type;

const DEFAULT_LEADERBOARD_SEARCH = {
  metric: DEFAULT_LEADERBOARD_METRIC,
  window: DEFAULT_LEADERBOARD_WINDOW,
} as const satisfies LeaderboardSearch;

const WINDOW_OPTIONS = [
  { label: "7 days", value: "7d" },
  { label: "30 days", value: "30d" },
  { label: "All time", value: "all" },
] as const satisfies readonly SegmentedOption<typeof LeaderboardWindow.Type>[];

const METRIC_OPTIONS = [
  { label: "Spend", value: "spend" },
  { label: "Tokens", value: "tokens" },
] as const satisfies readonly SegmentedOption<typeof LeaderboardMetric.Type>[];

/**
 * The home page's search listing. The site name alone says nothing about
 * what the page is, and the tagline is too short to be used as a snippet, so
 * both name the leaderboard and what it ranks. Metadata only: the page's own
 * heading and copy are unchanged.
 */
const HOME_TITLE = `${SITE_NAME} — AI coding agent token usage leaderboard`;
const HOME_DESCRIPTION =
  "The public leaderboard for AI coding agent token usage. Sync Claude Code, Codex and other agents with one CLI, then compare tokens and spend with others.";

const AGENTS_WITH_ICONS = SUPPORTED_AGENTS.flatMap((agent) => {
  const Icon = AGENT_ICONS[agent.source];
  return Icon === undefined ? [] : [{ Icon, label: agent.label }];
});

const Route = createFileRoute("/(home)/")({
  validateSearch: leaderboardSearchSchema,
  search: {
    middlewares: [stripSearchParams<LeaderboardSearch>(DEFAULT_LEADERBOARD_SEARCH)],
  },
  loaderDeps: ({ search }) => search,
  loader: async ({ context, deps }) => {
    await context.queryClient.ensureInfiniteQueryData(
      leaderboardQueryOptions(deps.metric, deps.window),
    );
  },
  head: () => ({
    ...pageHead({ description: HOME_DESCRIPTION, path: "/", title: HOME_TITLE }),
    scripts: [jsonLdScript(softwareApplicationSchema()), jsonLdScript(faqPageSchema(FAQ_ITEMS))],
  }),
  component: LeaderboardPage,
});

function LeaderboardPage() {
  const { metric, window } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });

  return (
    <>
      <HeroSection />

      <section
        className="scroll-mt-14"
        id="leaderboard"
        aria-labelledby="homepage-leaderboard-title"
      >
        <header className="px-4 pt-8 pb-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex items-center gap-4">
              <h2 className="text-lg font-semibold tracking-tight" id="homepage-leaderboard-title">
                Leaderboard
              </h2>
              <Link
                className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
                to="/leaderboard/private"
              >
                <LockSimple aria-hidden="true" className="size-4" /> Private boards
              </Link>
            </div>
            <div className="flex flex-wrap gap-2">
              <SegmentedControl
                label="Rank by"
                onChange={(value) =>
                  navigate({
                    resetScroll: false,
                    search: (prev) => ({ ...prev, metric: value }),
                  })
                }
                options={METRIC_OPTIONS}
                value={metric}
              />
              <SegmentedControl
                label="Time window"
                onChange={(value) =>
                  navigate({
                    resetScroll: false,
                    search: (prev) => ({ ...prev, window: value }),
                  })
                }
                options={WINDOW_OPTIONS}
                value={window}
              />
            </div>
          </div>
        </header>

        <Leaderboard metric={metric} window={window} />
      </section>

      <FaqSection />
    </>
  );
}

function HeroSection() {
  return (
    <section className="border-b border-border px-4 py-10 sm:py-14" aria-labelledby="hero-title">
      <h1 className="max-w-3xl text-2xl font-semibold tracking-tight" id="hero-title">
        The best place to track token usage
      </h1>
      <p className="mt-3 max-w-2xl text-sm leading-6 text-muted-foreground">
        A local CLI, built on ccusage, that syncs your token usage with everyone else.
      </p>
      <div className="mt-6 max-w-3xl">
        <BootstrapCommand />
        <ul
          className="mt-4 flex flex-wrap items-center gap-2 text-muted-foreground"
          aria-label="Supported agents"
        >
          {AGENTS_WITH_ICONS.map(({ Icon, label }) => (
            <li key={label}>
              <span
                aria-label={label}
                className="inline-flex size-8 items-center justify-center"
                role="img"
                title={label}
              >
                <Icon />
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function FaqSection() {
  return (
    <section className="scroll-mt-14 pt-14" id="faq" aria-labelledby="homepage-faq-title">
      <h2 id="homepage-faq-title" className="px-4 text-lg font-semibold tracking-tight">
        FAQ
      </h2>
      <div className="mt-4 divide-y divide-border border-y border-border">
        {FAQ_ITEMS.map((item) => (
          <Collapsible.Root className="px-4 py-4" key={item.question}>
            <Collapsible.Trigger className="group flex w-full cursor-pointer items-center gap-2 bg-transparent p-0 text-left text-sm font-medium">
              <span
                aria-hidden="true"
                className="w-4 shrink-0 text-center font-mono text-muted-foreground transition-transform group-data-panel-open:rotate-45"
              >
                +
              </span>
              <span>{item.question}</span>
            </Collapsible.Trigger>
            <Collapsible.Panel
              className="h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-200 ease-out data-ending-style:h-0 data-ending-style:opacity-0 data-starting-style:h-0 data-starting-style:opacity-0"
              hiddenUntilFound
            >
              <div className="ml-6 max-w-2xl pt-3 text-sm leading-6 text-muted-foreground">
                {item.answer ?? item.answerText}
              </div>
            </Collapsible.Panel>
          </Collapsible.Root>
        ))}
      </div>
    </section>
  );
}

export { HOME_DESCRIPTION, HOME_TITLE, Route };
