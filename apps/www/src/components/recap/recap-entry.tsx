import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState } from "react";

import { meQueryOptions } from "../../lib/queries";
import { RecapBanner } from "./recap-banner";

const RecapStory = lazy(async () => ({
  default: (await import("./recap-story")).RecapStory,
}));
const YEAR = 2026;

const DISMISS_STORAGE_KEY = `tokenmaxxing-recap-${YEAR}-dismissed`;

function RecapEntry() {
  const viewer = useQuery(meQueryOptions).data?.user;
  const [dismissed, setDismissed] = useState(false);
  const [storyOpen, setStoryOpen] = useState(false);

  useEffect(() => {
    try {
      if (window.sessionStorage.getItem(DISMISS_STORAGE_KEY) === "1") {
        setDismissed(true);
      }
    } catch {
      // Ignore storage errors in private browsing.
    }
  }, []);

  if (!viewer || dismissed) return null;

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
      <RecapBanner onDismiss={handleDismiss} onPlay={() => setStoryOpen(true)} year={YEAR} />
      {storyOpen ? (
        <Suspense
          fallback={
            <span role="status" className="sr-only">
              Loading Recap…
            </span>
          }
        >
          <RecapStory
            year={YEAR}
            login={viewer.login}
            avatarUrl={viewer.avatarUrl}
            onClose={() => setStoryOpen(false)}
          />
        </Suspense>
      ) : null}
    </>
  );
}

export { RecapEntry };
