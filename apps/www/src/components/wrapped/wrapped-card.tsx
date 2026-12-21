import { useEffect, useRef, useState } from "react";
import type { WrappedSummary } from "../../lib/wrapped";
import { renderWrappedCardPng, type CardFinish, type CardFormat } from "./export-card";

interface WrappedCardProps {
  finish: CardFinish;
  format: CardFormat;
  summary: WrappedSummary;
}

// The preview and download share the same pixels, including the model legend
// and every active day. Never offer an old image while a new one renders.
function useWrappedImage({ summary, finish, format }: WrappedCardProps) {
  const [result, setResult] = useState<(WrappedCardProps & { url: string | null }) | null>(null);
  useEffect(() => {
    let disposed = false;
    let url: string | null = null;
    void renderWrappedCardPng(summary, finish, format)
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

function WrappedCard({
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
            alt={`${year} Wrapped for @${login}, ${format === "og" ? "link preview" : format}`}
            src={url}
          />
        ) : (
          <p role="status" className="grid h-full place-items-center text-sm text-white/70">
            {url === null ? "Couldn’t create the image. Try another format." : "Preparing image…"}
          </p>
        )}
      </div>
    </div>
  );
}

export { WrappedCard, useWrappedImage };
