import type { InfiniteData } from "@tanstack/react-query";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_LEADERBOARD_METRIC,
  DEFAULT_LEADERBOARD_WINDOW,
  type LeaderboardResponse,
} from "@tokenmaxxing/api-contract";
import { useEffect, useState } from "react";

import { meQueryOptions, queryKeys } from "../../lib/queries";
import { WrappedBanner } from "./wrapped-banner";
import { WrappedStory } from "./wrapped-story";

const DISMISS_STORAGE_KEY = "tokenmaxxing-wrapped-2026-dismissed";

/**
 * Homepage top banner + full-screen Wrapped story entry point.
 * Plays the signed-in user's own Wrapped when authenticated; otherwise previews
 * the current #1 public leaderboard profile already cached on the home route.
 */
function WrappedHomeEntry() {
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions);
  const [dismissed, setDismissed] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    try {
      if (window.sessionStorage.getItem(DISMISS_STORAGE_KEY) === "1") {
        setDismissed(true);
      }
    } catch {
      // Ignore storage errors in private browsing.
    }
  }, []);

  const viewerLogin = me.data?.user.login ?? null;
  const defaultBoard = queryClient.getQueryData<InfiniteData<LeaderboardResponse>>(
    queryKeys.leaderboardList(DEFAULT_LEADERBOARD_METRIC, DEFAULT_LEADERBOARD_WINDOW),
  );
  const fallbackBoard =
    defaultBoard ??
    queryClient
      .getQueriesData<InfiniteData<LeaderboardResponse>>({ queryKey: queryKeys.leaderboard })
      .find(([, data]) => (data?.pages[0]?.entries.length ?? 0) > 0)?.[1];
  const fallbackLogin = fallbackBoard?.pages[0]?.entries[0]?.user.login ?? null;
  const targetLogin = viewerLogin ?? fallbackLogin;

  if (targetLogin === null) {
    return null;
  }

  const handleDismiss = () => {
    setDismissed(true);
    try {
      window.sessionStorage.setItem(DISMISS_STORAGE_KEY, "1");
    } catch {
      // Ignore storage errors in private browsing.
    }
  };

  return (
    <>
      {dismissed ? null : (
        <WrappedBanner onDismiss={handleDismiss} onPlay={() => setOpen(true)} year={2026} />
      )}
      <WrappedStory
        isPreview={viewerLogin === null}
        login={targetLogin}
        onClose={() => setOpen(false)}
        open={open}
      />
    </>
  );
}

export { WrappedHomeEntry };
