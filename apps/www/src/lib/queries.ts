import { infiniteQueryOptions, queryOptions, type QueryClient } from "@tanstack/react-query";
import {
  usageHistoryStart,
  utcDayKey,
  type LeaderboardMetric,
  type LeaderboardWindow,
  type UsageRangeId,
} from "@tokenmaxxing/api-contract";

import { fetchViewer, runApi } from "./api";

/**
 * queryOptions for every server read — components compose these with
 * useQuery/useMutation. `queryKeys` is the single source of cache identity;
 * invalidate through it (or `invalidatePublicViews`) rather than literals.
 */

const queryKeys = {
  adminUsers: ["admin", "users"],
  /** A pending CLI login's device details, by its user code. */
  cliLoginRequest: (code: string) => ["me", "cliLogin", code] as const,
  boardInvite: (viewer: string, code: string) => ["me", "boardInvite", viewer, code] as const,
  boards: (viewer: string) => ["me", "boards", viewer] as const,
  devices: ["me", "devices"],
  leaderboard: ["leaderboard"],
  leaderboardList: (metric: LeaderboardMetric, window: LeaderboardWindow) =>
    ["leaderboard", metric, window] as const,
  me: ["me"],
  /** Prefix of both the profile summary and its daily rows. */
  profile: (login: string) => ["profile", login] as const,
  profileDaily: (login: string) => ["profile", login, "daily"] as const,
  recapStory: ["recap", "story"] as const,
  stats: ["stats"],
  tokens: ["me", "tokens"],
} as const;

/** The signed-in viewer; `null` when signed out. The root loader resolves it during SSR. */
const meQueryOptions = queryOptions({
  queryKey: queryKeys.me,
  queryFn: fetchViewer,
  retry: false,
  staleTime: 60_000,
});

/**
 * The viewer for a signed-in-only page. A cached signed-in answer is trusted
 * (the API rejects an expired session anyway), but a cached "signed out" is
 * re-checked, since signing in happens in another tab or a full-page OAuth
 * round trip.
 */
function ensureViewer(queryClient: QueryClient) {
  return queryClient.getQueryData(queryKeys.me) === null
    ? queryClient.fetchQuery({ ...meQueryOptions, staleTime: 0 })
    : queryClient.ensureQueryData(meQueryOptions);
}

function boardInviteQueryOptions(viewer: string, code: string) {
  return queryOptions({
    queryKey: queryKeys.boardInvite(viewer, code),
    queryFn: () => runApi((client) => client.me.previewBoardInvite({ payload: { code } })),
    retry: false,
    gcTime: 0,
  });
}

function boardsQueryOptions(viewer: string) {
  return queryOptions({
    queryKey: queryKeys.boards(viewer),
    queryFn: () => runApi((client) => client.me.boards()),
    gcTime: 0,
    retry: false,
  });
}

function standingsQueryOptions(
  viewer: string,
  id: string,
  window: UsageRangeId,
  metric: LeaderboardMetric,
) {
  return queryOptions({
    queryKey: [...queryKeys.boards(viewer), id, window, metric],
    queryFn: () =>
      runApi((client) => client.me.standings({ params: { id }, query: { window, metric } })),
    gcTime: 0,
    retry: false,
    refetchInterval: 30000,
  });
}

const devicesQueryOptions = queryOptions({
  queryKey: queryKeys.devices,
  queryFn: () => runApi((client) => client.me.listDevices()),
});

const tokensQueryOptions = queryOptions({
  queryKey: queryKeys.tokens,
  queryFn: () => runApi((client) => client.me.listTokens()),
});

const adminUsersQueryOptions = queryOptions({
  queryKey: queryKeys.adminUsers,
  queryFn: () => runApi((client) => client.admin.listUsers()),
  staleTime: 30_000,
});

const statsQueryOptions = queryOptions({
  queryKey: queryKeys.stats,
  queryFn: () => runApi((client) => client.stats.get()),
  staleTime: 30_000,
});

/**
 * The leaderboard, one API page per query page. Each page asks for the ranks
 * after `offset` under the same metric and window; the first page sends no
 * offset, so its URL (and shared cache entry) is the unpaged one. A missing
 * `nextOffset` (a response cached before pagination) reads as the last page.
 */
function leaderboardQueryOptions(metric: LeaderboardMetric, window: LeaderboardWindow) {
  return infiniteQueryOptions({
    queryKey: queryKeys.leaderboardList(metric, window),
    queryFn: ({ pageParam }) =>
      runApi((client) =>
        client.leaderboard.list({
          query: pageParam === 0 ? { metric, window } : { metric, offset: pageParam, window },
        }),
      ),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.nextOffset ?? undefined,
    staleTime: 30_000,
  });
}

function profileQueryOptions(login: string) {
  return queryOptions({
    queryKey: queryKeys.profile(login),
    queryFn: () => runApi((client) => client.profiles.get({ params: { login } })),
    staleTime: 30_000,
  });
}

function cliLoginRequestQueryOptions(code: string) {
  return queryOptions({
    queryKey: queryKeys.cliLoginRequest(code),
    queryFn: () => runApi((client) => client.me.describeCliLogin({ query: { code } })),
    retry: false,
  });
}

function profileDailyQueryOptions(login: string, year?: number) {
  const key = queryKeys.profileDaily(login);
  return queryOptions({
    queryKey: year === undefined ? key : ([...key, year] as const),
    queryFn: () => {
      // The API defaults to YTD. Profiles also need trailing ranges, while Recap
      // always requests a specific calendar year and its rank.
      const range =
        year === undefined
          ? { since: usageHistoryStart(utcDayKey(new Date())) }
          : { includeRank: true, since: `${year}-01-01`, until: `${year}-12-31` };
      return runApi((client) =>
        client.profiles.daily({ params: { login }, query: { groupBy: "sourceModel", ...range } }),
      );
    },
    staleTime: 30_000,
  });
}

/**
 * Refresh every public surface a usage or visibility change can move: the
 * leaderboard, aggregate stats, and (when known) the affected profile.
 */
async function invalidatePublicViews(queryClient: QueryClient, login?: string): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.leaderboard }),
    queryClient.invalidateQueries({ queryKey: queryKeys.stats }),
    login === undefined
      ? undefined
      : queryClient.invalidateQueries({ queryKey: queryKeys.profile(login) }),
  ]);
}

export {
  boardInviteQueryOptions,
  boardsQueryOptions,
  standingsQueryOptions,
  adminUsersQueryOptions,
  cliLoginRequestQueryOptions,
  devicesQueryOptions,
  ensureViewer,
  invalidatePublicViews,
  leaderboardQueryOptions,
  meQueryOptions,
  profileDailyQueryOptions,
  profileQueryOptions,
  queryKeys,
  statsQueryOptions,
  tokensQueryOptions,
};
