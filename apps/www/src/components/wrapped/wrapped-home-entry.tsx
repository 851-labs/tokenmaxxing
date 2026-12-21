import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState } from "react";

import { meQueryOptions } from "../../lib/queries";
import { WrappedBanner } from "./wrapped-banner";

const WrappedStory = lazy(async () => ({
  default: (await import("./wrapped-story")).WrappedStory,
}));
const YEAR = 2026;

const DISMISS_STORAGE_KEY = `tokenmaxxing-wrapped-${YEAR}-dismissed`;

function WrappedHomeEntry() {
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
      <WrappedBanner onDismiss={handleDismiss} onPlay={() => setStoryOpen(true)} year={YEAR} />
      {storyOpen ? (
        <Suspense
          fallback={
            <span role="status" className="sr-only">
              Loading Wrapped…
            </span>
          }
        >
          <WrappedStory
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

export { WrappedHomeEntry };
