import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RecapSummary } from "../../lib/recap";
import { renderRecapCardPng, type CardFinish, type CardFormat } from "./export-card";

interface RecapCardProps {
  finish: CardFinish;
  format: CardFormat;
  summary: RecapSummary;
}

const darkScheme = globalThis.matchMedia?.("(prefers-color-scheme: dark)");

function subscribeToScheme(onChange: () => void) {
  darkScheme?.addEventListener("change", onChange);
  return () => darkScheme?.removeEventListener("change", onChange);
}

/** The PNG follows the site until the viewer chooses a finish for this card. */
function useRecapFinish() {
  const prefersDark = useSyncExternalStore(
    subscribeToScheme,
    () => darkScheme?.matches ?? false,
    () => false,
  );
  const [selection, setSelection] = useState<CardFinish>();
  return [selection ?? (prefersDark ? "dark" : "light"), setSelection] as const;
}

// The preview and download share the same pixels, including the model legend
// and every active day. Never offer an old image while a new one renders.
function useRecapImage({ summary, finish, format }: RecapCardProps) {
  const [result, setResult] = useState<(RecapCardProps & { url: string | null }) | null>(null);
  useEffect(() => {
    let disposed = false;
    let url: string | null = null;
    void renderRecapCardPng(summary, finish, format)
      .catch(() => null)
      .then((blob) => {
        if (disposed) return;
        url = blob && URL.createObjectURL(blob);
        setResult({ summary, finish, format, url });
      });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [summary, finish, format]);
  return result?.summary === summary && result.format === format && result.finish === finish
    ? result.url
    : undefined;
}

function RecapCard({
  url,
  login,
  format,
  year,
}: {
  url: string | null | undefined;
  login: string;
  format: CardFormat;
  year: number;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const handleMove = (event: React.MouseEvent<HTMLDivElement>) => {
    const el = cardRef.current;
    if (el === null || globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    const rect = el.getBoundingClientRect();
    const rx = ((event.clientY - rect.top) / rect.height - 0.5) * -7;
    const ry = ((event.clientX - rect.left) / rect.width - 0.5) * 9;
    el.style.transform = `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
  };

  const handleLeave = () => {
    if (cardRef.current !== null) {
      cardRef.current.style.transform = "rotateX(0deg) rotateY(0deg)";
    }
  };

  return (
    <div className="tm-preview" style={{ perspective: 1100 }}>
      <div
        ref={cardRef}
        onMouseMove={handleMove}
        onMouseLeave={handleLeave}
        className="h-full transition-transform duration-150 motion-reduce:transition-none"
      >
        {url ? (
          <img
            className="size-full object-contain"
            alt={`${year} Recap for @${login}, ${format === "og" ? "link preview" : format}`}
            src={url}
          />
        ) : (
          <p role="status" className="grid h-full place-items-center text-sm text-foreground/70">
            {url === null ? "Couldn’t create the image. Try another format." : "Preparing image…"}
          </p>
        )}
      </div>
    </div>
  );
}

export { RecapCard, useRecapFinish, useRecapImage };
