import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { meQueryOptions } from "../../lib/queries";
import { RecapBanner } from "./recap-banner";
import { RecapDialog } from "./recap-dialog";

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
        <RecapDialog
          year={YEAR}
          login={viewer.login}
          avatarUrl={viewer.avatarUrl}
          onClose={() => setStoryOpen(false)}
        />
      ) : null}
    </>
  );
}

export { RecapEntry };
