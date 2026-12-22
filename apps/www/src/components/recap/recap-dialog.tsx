import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import { profileDailyQueryOptions, queryKeys } from "../../lib/queries";
import { Button } from "../ui/button";
import { prefersReducedMotion, RecapHeader } from "./recap-chrome";

const CLOSE_MS = 180;

// Decorative activity levels while the viewer's real usage is still loading.
const GRID_PATTERN = [
  "2024242424141414141",
  "1112223344400011122",
  "4214214204204204203",
  "3401340124012401230",
  "1004321044321043321",
  "0241302413030241302",
  "3333333333333333333",
];
const GRID_BASE = [0.075, 0.12, 0.19, 0.28, 0.43];
const GRID_PEAK = [0.36, 0.71, 0.84, 1, 1];

function LoadingGrid() {
  return (
    <div className="tm-loading-grid" aria-hidden="true">
      {GRID_PATTERN.map((line, row) =>
        Array.from(line, (digit, column) => {
          const level = Number(digit);
          return (
            <span
              key={column}
              style={
                {
                  "--base": GRID_BASE[level],
                  "--peak": GRID_PEAK[level],
                  animationDelay: `${column * 100 + row * 20 - 2400}ms`,
                } as CSSProperties
              }
            />
          );
        }),
      )}
    </div>
  );
}

interface RecapDialogProps {
  avatarUrl: string | null;
  login: string;
  onClose: () => void;
  year: number;
}

function RecapDialog({ avatarUrl, login, onClose, year }: RecapDialogProps) {
  // Start both requests on Play. Keep the same dialog open through loading, retries and playback.
  const story = useQuery({
    queryKey: queryKeys.recapStory,
    queryFn: async () => (await import("./recap-story")).RecapStory,
    staleTime: Infinity,
  });
  const daily = useQuery(profileDailyQueryOptions(login, year));
  const RecapStory = story.data;
  const failed = story.isLoadingError || daily.isLoadingError;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  const close = () => setClosing(true);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const previousOverflow = document.body.style.overflow;
    dialog.showModal();
    dialog.focus({ preventScroll: true });
    document.body.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    if (!closing) return undefined;
    const timer = window.setTimeout(onClose, prefersReducedMotion() ? 0 : CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [closing, onClose]);

  const retry = () => {
    dialogRef.current?.focus({ preventScroll: true });
    if (daily.isLoadingError) void daily.refetch();
    if (story.isLoadingError) void story.refetch();
  };

  return (
    <dialog
      ref={dialogRef}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      aria-label={`Tokenmaxxing Recap for ${login}`}
      data-closing={closing}
      className="tm-overlay outline-none"
    >
      <div className="absolute inset-0" aria-hidden="true" onClick={close} />
      <div className="tm-frame">
        {RecapStory && daily.data ? (
          <RecapStory
            avatarUrl={avatarUrl}
            login={login}
            year={year}
            daily={daily.data}
            closing={closing}
            onClose={close}
            dialogRef={dialogRef}
          />
        ) : (
          <div className="tm-stage">
            <div className="tm-chrome">
              <div className="h-5" />
              <RecapHeader login={login} onClose={close} />
            </div>
            <div className="tm-card items-center justify-center gap-5 text-center">
              {failed ? (
                <>
                  <p role="alert" className="text-2xl font-semibold tracking-tight">
                    We couldn’t load your Recap.
                  </p>
                  <Button onClick={retry} size="md">
                    Try again
                  </Button>
                </>
              ) : (
                <div role="status" className="flex flex-col items-center gap-6">
                  <LoadingGrid />
                  <p className="text-balance text-2xl font-semibold tracking-tight sm:text-3xl">
                    {daily.isPaused || story.isPaused
                      ? "Waiting for a connection…"
                      : "Building your Recap…"}
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}

export { RecapDialog };
