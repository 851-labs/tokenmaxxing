import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";

import { leaderboardQueryOptions, meQueryOptions } from "../../lib/queries";
import { WrappedBanner } from "./wrapped-banner";

const WrappedStory = lazy(async () => ({
  default: (await import("./wrapped-story")).WrappedStory,
}));
const YEAR = 2026;

const DISMISS_STORAGE_KEY = `tokenmaxxing-wrapped-${YEAR}-dismissed`;

/**
 * Homepage top banner + full-screen Wrapped story entry point.
 * Plays the signed-in user's own Wrapped when authenticated; otherwise previews
 * the current #1 public leaderboard profile already cached on the home route.
 */
function WrappedHomeEntry() {
  const { metric, window: range } = useSearch({ from: "/(home)/" });
  // Observe the same list the home route loads, without initiating another request.
  const board = useInfiniteQuery({ ...leaderboardQueryOptions(metric, range), enabled: false });
  const me = useQuery(meQueryOptions);
  const [dismissed, setDismissed] = useState(false);
  const [story, setStory] = useState<{ login: string; isPreview: boolean } | null>(null);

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
  const fallbackLogin = board.data?.pages[0]?.entries[0]?.user.login ?? null;
  const targetLogin = viewerLogin ?? fallbackLogin;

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
      {dismissed || targetLogin === null || me.isPending ? null : (
        <WrappedBanner
          onDismiss={handleDismiss}
          onPlay={() => setStory({ login: targetLogin, isPreview: viewerLogin === null })}
          year={YEAR}
        />
      )}
      {story ? (
        <Suspense
          fallback={
            <span role="status" className="sr-only">
              Loading Wrapped…
            </span>
          }
        >
          <WrappedStory year={YEAR} {...story} onClose={() => setStory(null)} />
        </Suspense>
      ) : null}
    </>
  );
}

export { WrappedHomeEntry };
