import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";

import { leaderboardQueryOptions, meQueryOptions } from "../../lib/queries";
import { RecapBanner } from "./recap-banner";

const RecapStory = lazy(async () => ({
  default: (await import("./recap-story")).RecapStory,
}));
const YEAR = 2026;

const DISMISS_STORAGE_KEY = `tokenmaxxing-recap-${YEAR}-dismissed`;

/**
 * Homepage top banner + full-screen Recap story entry point.
 * Plays the signed-in user's own Recap when authenticated; otherwise previews
 * the current #1 public leaderboard profile already cached on the home route.
 */
function RecapHomeEntry() {
  const { metric, window: range } = useSearch({ from: "/(home)/" });
  // Observe the same list the home route loads, without initiating another request.
  const board = useInfiniteQuery({ ...leaderboardQueryOptions(metric, range), enabled: false });
  const me = useQuery(meQueryOptions);
  const [dismissed, setDismissed] = useState(false);
  const [story, setStory] = useState<{
    login: string;
    avatarUrl: string | null;
    isPreview: boolean;
  } | null>(null);

  useEffect(() => {
    try {
      if (window.sessionStorage.getItem(DISMISS_STORAGE_KEY) === "1") {
        setDismissed(true);
      }
    } catch {
      // Ignore storage errors in private browsing.
    }
  }, []);

  const viewer = me.data?.user;
  const target = viewer ?? board.data?.pages[0]?.entries[0]?.user;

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
      {dismissed || !target || me.isPending ? null : (
        <RecapBanner
          onDismiss={handleDismiss}
          onPlay={() =>
            setStory({ login: target.login, avatarUrl: target.avatarUrl, isPreview: !viewer })
          }
          year={YEAR}
        />
      )}
      {story ? (
        <Suspense
          fallback={
            <span role="status" className="sr-only">
              Loading Recap…
            </span>
          }
        >
          <RecapStory year={YEAR} {...story} onClose={() => setStory(null)} />
        </Suspense>
      ) : null}
    </>
  );
}

export { RecapHomeEntry };
