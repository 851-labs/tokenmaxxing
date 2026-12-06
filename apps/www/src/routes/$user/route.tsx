import { useMemo, useRef, useState } from "react";
import { CaretDown, Check, Code as CodeIcon, LinkSimple } from "@phosphor-icons/react/ssr";
import { useQuery, useSuspenseQuery, type QueryClient } from "@tanstack/react-query";
import {
  createFileRoute,
  notFound,
  redirect,
  stripSearchParams,
  useNavigate,
} from "@tanstack/react-router";
import { UsageRangeId, UsageSource } from "@tokenmaxxing/api-contract";
import type { ProfileResponse } from "@tokenmaxxing/api-contract";
import * as Schema from "effect/Schema";

import { AnimatedNumber, AnimatedText } from "../../components/animated-value";
import { Heatmap } from "../../components/charts/heatmap";
import { MonthBars } from "../../components/charts/month-bars";
import { StackedChartPanel } from "../../components/charts/stacked-bars";
import { WeekdayBars } from "../../components/charts/weekday-bars";
import { StatCard } from "../../components/stat-card";
import { Avatar } from "../../components/ui/avatar";
import { buttonClassName } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Code } from "../../components/ui/code";
import { FilterBar } from "../../components/filter-bar";
import { GithubMark } from "../../components/github-mark";
import { ReadmeCardDialog } from "../../components/readme-card-dialog";
import { WrappedDialog } from "../../components/wrapped-dialog";
import { Menu } from "../../components/ui/menu";
import { useCopyToClipboard } from "../../hooks/use-copy-to-clipboard";
import { agentLabel } from "../../lib/agents";
import { isNotFoundApiError } from "../../lib/api";
import { cn } from "../../lib/cn";
import { formatDayRange, formatInteger, formatTokens, formatUsd } from "../../lib/format";
import { breadcrumbSchema, jsonLdScript, profilePageSchema } from "../../lib/jsonld";
import { LOGIN_REDIRECT_HEADERS } from "../../lib/login-redirect";
import {
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  profileOgDescription,
  profileOgImageUrl,
  profileOgTitle,
  profileUrl,
} from "../../lib/og";
import {
  agentsBySpend,
  deriveProfileCharts,
  deriveProfileTrendCharts,
  deriveWindowStats,
  rowsForAgent,
  type DailyRange,
  type DailyRow,
} from "./-lib/profile-charts";
import {
  meQueryOptions,
  profileDailyQueryOptions,
  profileQueryOptions,
  queryKeys,
} from "../../lib/queries";
import { optionalSearchParam, searchParam } from "../../lib/search";
import { pageHead } from "../../lib/seo";
import { githubProfileUrl } from "../../lib/site";
import { profileWrapped } from "../../lib/wrapped";
import {
  DEFAULT_USAGE_RANGE,
  USAGE_RANGE_MENU_OPTIONS,
  usageRangeWindow,
} from "../../lib/usage-ranges";

type Profile = typeof ProfileResponse.Type;
type ProfileStats = Profile["stats"];

/**
 * The dashboard's filters: the agent it is scoped to (missing means all
 * agents) and the time range of the stat cards and trend charts. They live in
 * the URL so a view can be linked, but the loader does not depend on them: the
 * daily rows carry every agent and the whole range and are filtered in the
 * browser, so changing a filter never refetches.
 */
const profileSearchSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    agent: optionalSearchParam(UsageSource),
    range: searchParam(UsageRangeId, DEFAULT_USAGE_RANGE),
  }),
);

type ProfileSearch = typeof profileSearchSchema.Type;

const DEFAULT_PROFILE_SEARCH = {
  agent: undefined,
  range: DEFAULT_USAGE_RANGE,
} as const satisfies ProfileSearch;

const ALL_AGENTS = "all";
type AgentFilterValue = UsageSource | typeof ALL_AGENTS;

const Route = createFileRoute("/$user")({
  validateSearch: profileSearchSchema,
  search: {
    middlewares: [stripSearchParams<ProfileSearch>(DEFAULT_PROFILE_SEARCH)],
  },
  // The search rides along only for the canonical-login redirect; it is not
  // a loader dependency.
  loader: ({ context, location, params }) =>
    loadProfile(context.queryClient, params.user, location.search),
  // No loader data means the loader threw (not found, a redirect, an error):
  // the root's head covers those.
  head: ({ loaderData }) => (loaderData === undefined ? {} : profileHead(loaderData.profile)),
  component: ProfilePage,
});

/**
 * A profile's head tags and structured data. Its canonical link is the bare
 * profile URL, so every `?agent=` and `?range=` view counts as that one page.
 *
 * A profile with no usage has nothing on it but the sync hint. It is kept out
 * of search results until its first sync (the sitemap leaves it out too, as
 * it lists only ranked users), so a few hundred identical pages are not what
 * a crawler first learns about the site.
 */
function profileHead(profile: Profile) {
  const image = profileOgImageUrl(profile);
  const url = profileUrl(profile);

  return {
    ...pageHead({
      description: profileOgDescription(profile),
      meta: [
        { content: image, property: "og:image" },
        { content: String(OG_IMAGE_WIDTH), property: "og:image:width" },
        { content: String(OG_IMAGE_HEIGHT), property: "og:image:height" },
        { content: "summary_large_image", name: "twitter:card" },
        { content: image, name: "twitter:image" },
      ],
      noindex: profile.stats.activeDays === 0,
      path: `/${encodeURIComponent(profile.user.login)}`,
      title: profileOgTitle(profile),
      type: "profile",
    }),
    scripts: [
      jsonLdScript(profilePageSchema(profile)),
      jsonLdScript(breadcrumbSchema(profile.user.login, url)),
    ],
  };
}

/**
 * Loads the profile summary and its daily rows in parallel, letting both
 * settle before answering: a daily read still pending when the summary 404s
 * would be dehydrated to the client and reject there, uncaught. Only the
 * (small) summary rides in loader data, for head tags and the favicon; the
 * daily rows reach the client once, via the dehydrated query cache.
 */
async function loadProfile(
  queryClient: QueryClient,
  login: string,
  search: Partial<ProfileSearch> = {},
) {
  const [profile, daily] = await Promise.allSettled([
    queryClient.ensureQueryData(profileQueryOptions(login)),
    queryClient.ensureQueryData(profileDailyQueryOptions(login)),
  ]);
  if (profile.status === "rejected") {
    // The daily read fails alongside it and nothing on the error page reads it.
    queryClient.removeQueries({ exact: true, queryKey: queryKeys.profileDaily(login) });
    if (isNotFoundApiError(profile.reason)) {
      throw notFound();
    }

    throw profile.reason;
  }
  if (daily.status === "rejected") {
    throw daily.reason;
  }

  // Lookups are case-insensitive and resolve old logins (renamed users);
  // every profile keeps one canonical URL.
  const canonicalLogin = profile.value.user.login;
  if (canonicalLogin !== login) {
    throw redirect({
      headers: LOGIN_REDIRECT_HEADERS,
      params: { user: canonicalLogin },
      // Keep the filters across the redirect.
      search,
      statusCode: 301,
      to: "/$user",
    });
  }

  return { profile: profile.value };
}

function ProfilePage() {
  const { user } = Route.useParams();
  const { agent, range: timeframe } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { data: profile } = useSuspenseQuery(profileQueryOptions(user));
  const { data: daily } = useSuspenseQuery(profileDailyQueryOptions(user));
  // Resolved by the root loader during SSR; `null` when signed out.
  const { data: viewer } = useQuery(meQueryOptions);
  const owner = profile.user;
  // Only agents the filter can select: a stored tag outside the current list
  // (older ingests accepted any) still counts toward "All agents".
  const agents = useMemo(
    () => agentsBySpend(daily.days).filter(Schema.is(UsageSource)),
    [daily.days],
  );
  const rows = useMemo(() => rowsForAgent(daily.days, agent), [agent, daily.days]);
  // A filter, not a page: no history entry, and the reader stays where they
  // scrolled to.
  const setSearch = (next: Partial<ProfileSearch>) =>
    void navigate({
      replace: true,
      resetScroll: false,
      search: { agent, range: timeframe, ...next },
    });

  return (
    <>
      <header className="flex items-center justify-between gap-4 px-4 py-8">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar alt={`${owner.login} avatar`} priority size={56} src={owner.avatarUrl} />
          <h1 className="min-w-0 truncate text-2xl font-semibold tracking-tight">{owner.login}</h1>
        </div>
        <div className="flex shrink-0 items-stretch gap-2">
          <ProfileGithubLink githubLogin={owner.githubLogin} />
          <WrappedDialog
            avatarUrl={owner.avatarUrl}
            getRecap={(year) => ({
              ...profileWrapped(daily.days, year),
              lifetimeSessions: profile.stats.sessionCount,
            })}
            label={`@${owner.login}`}
            slug={owner.login}
          />
          <ProfileShareMenu
            login={owner.login}
            ownProfile={viewer?.user.login === owner.login}
            // Shares the view on screen: active filters ride along.
            url={sharedProfileUrl(profileUrl(profile), agent, timeframe)}
          />
        </div>
      </header>

      {daily.days.length === 0 ? (
        <div className="px-4">
          <Card className="p-6 text-sm text-muted-foreground">
            No usage yet — run <Code>tokenmaxxing sync</Code> to fill this page.
          </Card>
        </div>
      ) : (
        // An agent with no rows in range (an old link) still gets the
        // dashboard, empty: the filter bar is the way back.
        <ProfileDashboard
          agent={agent}
          agents={agents}
          onAgentChange={(next) => setSearch({ agent: next })}
          onTimeframeChange={(next) => setSearch({ range: next })}
          range={daily.range}
          rows={rows}
          stats={profile.stats}
          timeframe={timeframe}
        />
      )}
    </>
  );
}

/** The profile URL with the filters that differ from the defaults. */
function sharedProfileUrl(url: string, agent: UsageSource | undefined, range: UsageRangeId) {
  const query = new URLSearchParams();
  if (agent !== undefined) {
    query.set("agent", agent);
  }
  if (range !== DEFAULT_USAGE_RANGE) {
    query.set("range", range);
  }

  return query.size === 0 ? url : `${url}?${query.toString()}`;
}

/**
 * One of the dashboard's filters as a dropdown: the current choice on the
 * trigger, every choice in the menu with a check on the current one.
 */
function FilterMenu<Value extends string>({
  label,
  onChange,
  options,
  value,
}: {
  /** Accessible name for the filter, e.g. "Agent". */
  label: string;
  onChange: (value: Value) => void;
  options: readonly { label: string; value: Value }[];
  value: Value;
}) {
  const selected = options.find((option) => option.value === value)?.label ?? value;

  return (
    <Menu>
      <Menu.Trigger
        aria-label={`${label}: ${selected}`}
        className={cn(buttonClassName({ size: "xs", variant: "outline" }), "h-[30px]")}
      >
        {selected}
        <CaretDown aria-hidden className="size-3.5 text-muted-foreground" />
      </Menu.Trigger>
      <Menu.Content className="max-h-(--available-height) overflow-y-auto">
        <Menu.RadioGroup onValueChange={(next: Value) => onChange(next)} value={value}>
          {options.map((option) => (
            <Menu.RadioItem key={option.value} value={option.value}>
              {option.label}
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </Menu.Content>
    </Menu>
  );
}

/**
 * The agent the dashboard is scoped to. A profile can have a dozen agents,
 * which is too many for an inline segmented control. Only agents with usage
 * in the charts' range are offered; one selected anyway (an old link) is
 * listed so the control shows it and can leave it.
 */
function AgentFilterMenu({
  agent,
  agents,
  onChange,
}: {
  agent: UsageSource | undefined;
  agents: readonly UsageSource[];
  onChange: (agent: UsageSource | undefined) => void;
}) {
  const offered = agent === undefined || agents.includes(agent) ? agents : [...agents, agent];
  const options: { label: string; value: AgentFilterValue }[] = [
    { label: "All agents", value: ALL_AGENTS },
    ...offered.map((option) => ({ label: agentLabel(option), value: option })),
  ];

  return (
    <FilterMenu
      label="Agent"
      onChange={(next) => onChange(next === ALL_AGENTS ? undefined : next)}
      options={options}
      value={agent ?? ALL_AGENTS}
    />
  );
}

/**
 * The linked GitHub account, which is not always the login the page shows (a
 * suffixed or Google-made login, or a renamed account). Profiles without one
 * get no button.
 */
function ProfileGithubLink({ githubLogin }: { githubLogin: string | null }) {
  if (githubLogin === null) {
    return null;
  }

  const label = `${githubLogin} on GitHub`;

  return (
    <a
      aria-label={label}
      // A square as tall as the Share button beside it: `p-2` around the
      // 1rem icon adds up to Share's line of text plus its `py-1.5` (Share is
      // the same square on phones), and the row stretches the two to one
      // height.
      className={cn(buttonClassName({ variant: "outline" }), "p-2")}
      href={githubProfileUrl(githubLogin)}
      rel="noopener noreferrer"
      target="_blank"
      title={label}
    >
      <GithubMark className="size-4" />
    </a>
  );
}

/**
 * The ways to share a profile: copy its link, or embed its stats card in a
 * GitHub README. Both are offered to every visitor, since the card is public.
 *
 * On phones the trigger is an icon-only square like the GitHub button beside
 * it, so the two leave the login the room Share alone used to; the label comes
 * back from `sm` up. Copying is confirmed on the trigger, which is what stays
 * on screen once the menu has closed.
 */
function ProfileShareMenu({
  login,
  ownProfile,
  url,
}: {
  login: string;
  /** The viewer is signed in as this profile. */
  ownProfile: boolean;
  /** The link "Copy link" copies. */
  url: string;
}) {
  const { copiedKey, copy } = useCopyToClipboard();
  const [readmeCardOpen, setReadmeCardOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const copied = copiedKey !== null;

  return (
    <>
      <Menu>
        <Menu.Trigger
          aria-label={copied ? "Profile link copied" : "Share profile"}
          className={cn(
            buttonClassName({ size: "sm", variant: "outline" }),
            // `max-sm:p-2` is the GitHub button's square around a 1rem icon.
            "shrink-0 max-sm:p-2",
          )}
          ref={trigger}
        >
          {/* Without the label the icon has to confirm the copy; with it, the
              label does and the icon stays a link. */}
          {copied ? <Check className="size-4 sm:hidden" /> : null}
          <LinkSimple className={cn("size-4", copied && "max-sm:hidden")} />
          <span className="max-sm:sr-only">{copied ? "Copied" : "Share"}</span>
        </Menu.Trigger>
        <Menu.Content>
          <Menu.Item icon={<LinkSimple />} onClick={() => void copy(url, "profile")}>
            Copy link
          </Menu.Item>
          <Menu.Item icon={<CodeIcon />} onClick={() => setReadmeCardOpen(true)}>
            Embed
          </Menu.Item>
        </Menu.Content>
      </Menu>
      <ReadmeCardDialog
        // The menu item that opened it is gone by the time it closes.
        finalFocus={trigger}
        login={login}
        onOpenChange={setReadmeCardOpen}
        open={readmeCardOpen}
        owner={ownProfile}
      />
    </>
  );
}

function ProfileDashboard({
  agent,
  agents,
  onAgentChange,
  onTimeframeChange,
  range,
  rows,
  stats,
  timeframe,
}: {
  agent: UsageSource | undefined;
  agents: readonly UsageSource[];
  onAgentChange: (agent: UsageSource | undefined) => void;
  onTimeframeChange: (timeframe: UsageRangeId) => void;
  range: DailyRange;
  rows: readonly DailyRow[];
  stats: ProfileStats;
  timeframe: UsageRangeId;
}) {
  const charts = useMemo(() => deriveProfileCharts(rows, range), [range, rows]);
  // These sections follow the agent filter but sit below the filter bar's
  // sticky scope, so each heading names the agent once the bar scrolls away.
  const scope =
    agent === undefined ? null : (
      <span className="font-normal text-muted-foreground"> · {agentLabel(agent)}</span>
    );

  return (
    <>
      {/* The filter bar's sticky scope: it stays pinned only while the
          sections its time range filters are on screen, then scrolls away
          with them. The agent filter also reaches the sections below, whose
          headings name the agent. */}
      <div className="border-b border-border">
        <ProfileFilterBar
          agent={agent}
          agents={agents}
          onAgentChange={onAgentChange}
          onTimeframeChange={onTimeframeChange}
          range={range}
          timeframe={timeframe}
        />
        <div className="grid grid-cols-1 gap-px bg-border">
          <ProfileStatCards range={range} rows={rows} stats={stats} timeframe={timeframe} />
          <ProfileTrends range={range} rows={rows} timeframe={timeframe} />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-px border-b border-border bg-border">
        <section className="bg-background p-5">
          <h2 className="font-medium">
            Activity Heatmap
            {scope}
          </h2>
          <div className="mt-4">
            <Heatmap
              byDate={charts.spendByDate}
              first={charts.heatmap.first}
              focus={charts.heatmap.focus}
              last={charts.heatmap.last}
              segmentsByDate={charts.segmentsByDate}
            />
          </div>
        </section>

        <section className="bg-background p-5">
          <h2 className="font-medium">
            Most Active Time
            {scope}
          </h2>
          <div className="mt-4">
            <WeekdayBars spend={charts.spendByWeekday} />
          </div>
        </section>

        <section className="bg-background p-5">
          <h2 className="font-medium">
            Monthly Spend
            {scope}
          </h2>
          <div className="mt-4">
            <MonthBars
              ariaLabel={`Monthly spend by model across ${charts.monthlySpend.length} months`}
              months={charts.monthlySpend}
              valueFormatter={formatUsd}
            />
          </div>
        </section>
        <section className="bg-background p-5">
          <h2 className="font-medium">
            Monthly Tokens
            {scope}
          </h2>
          <div className="mt-4">
            <MonthBars
              ariaLabel={`Monthly tokens by model across ${charts.monthlyTokens.length} months`}
              months={charts.monthlyTokens}
              valueFormatter={formatTokens}
            />
          </div>
        </section>
      </div>
    </>
  );
}

/**
 * Two rows of stats: the first follows the time range and the agent filter;
 * the second is lifetime and whole-profile (streaks, sessions, and the 30-day
 * leaderboard rank), which per-day rows can't scope.
 */
function ProfileStatCards({
  range,
  rows,
  stats,
  timeframe,
}: {
  range: DailyRange;
  rows: readonly DailyRow[];
  stats: ProfileStats;
  timeframe: UsageRangeId;
}) {
  const windowStats = useMemo(
    () => deriveWindowStats(rows, usageRangeWindow(range, timeframe)),
    [range, rows, timeframe],
  );

  return (
    <div className="grid grid-cols-2 gap-px bg-border lg:grid-cols-4">
      <StatCard label="Spend" value={<AnimatedNumber kind="usd" value={windowStats.spendUsd} />} />
      <StatCard
        label="Tokens"
        value={<AnimatedNumber kind="tokens" value={windowStats.totalTokens} />}
      />
      <StatCard
        label="Top spend model"
        value={
          <AnimatedText className="line-clamp-1 break-all" text={windowStats.topModel ?? "—"} />
        }
      />
      <StatCard
        label="Active days"
        value={<AnimatedNumber kind="integer" value={windowStats.activeDays} />}
      />
      <StatCard label="Current streak" value={formatInteger(stats.currentStreakDays)} />
      <StatCard label="Longest streak" value={formatInteger(stats.longestStreakDays)} />
      <StatCard label="Sessions" value={formatInteger(stats.sessionCount)} />
      <StatCard
        label="Rank · 30d"
        value={stats.leaderboardRank === null ? "—" : `#${formatInteger(stats.leaderboardRank)}`}
      />
    </div>
  );
}

/**
 * The dashboard's filters: the agent (every per-day figure and chart below)
 * and the time range (the stat cards and trend charts).
 */
function ProfileFilterBar({
  agent,
  agents,
  onAgentChange,
  onTimeframeChange,
  range,
  timeframe,
}: {
  agent: UsageSource | undefined;
  agents: readonly UsageSource[];
  onAgentChange: (agent: UsageSource | undefined) => void;
  onTimeframeChange: (timeframe: UsageRangeId) => void;
  range: DailyRange;
  timeframe: UsageRangeId;
}) {
  const window = usageRangeWindow(range, timeframe);
  // One agent leaves nothing to choose, unless a link selected another one.
  const showAgentFilter = agents.length > 1 || agent !== undefined;

  return (
    <FilterBar
      hideSpanWhenNarrow={showAgentFilter}
      span={formatDayRange(window.firstDate, window.lastDate)}
    >
      {showAgentFilter ? (
        <AgentFilterMenu agent={agent} agents={agents} onChange={onAgentChange} />
      ) : null}
      <FilterMenu
        label="Time range"
        onChange={onTimeframeChange}
        options={USAGE_RANGE_MENU_OPTIONS}
        value={timeframe}
      />
    </FilterBar>
  );
}

/** Spend and token stacks over a chosen timeframe, bucketed to a readable bar count. */
function ProfileTrends({
  range,
  rows,
  timeframe,
}: {
  range: DailyRange;
  rows: readonly DailyRow[];
  timeframe: UsageRangeId;
}) {
  const trends = useMemo(
    () => deriveProfileTrendCharts(rows, range, timeframe),
    [range, rows, timeframe],
  );
  const barCount = trends.spend.days.length;
  const per = trends.bucketDays === 1 ? "day" : `${trends.bucketDays} days`;

  return (
    <>
      <StackedChartPanel
        ariaLabel={`Spend by model per ${per} across ${barCount} bars`}
        days={trends.spend.days}
        legend={trends.spend.legend}
        title="Spend"
        valueFormatter={formatUsd}
      />
      <StackedChartPanel
        ariaLabel={`Tokens by model per ${per} across ${barCount} bars`}
        days={trends.tokens.days}
        legend={trends.tokens.legend}
        title="Tokens"
        valueFormatter={formatTokens}
      />
    </>
  );
}

export { loadProfile, ProfileGithubLink, profileHead, ProfileShareMenu, Route, sharedProfileUrl };
