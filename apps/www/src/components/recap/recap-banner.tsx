import { Play, X } from "@phosphor-icons/react/ssr";

interface RecapBannerProps {
  onDismiss: () => void;
  onPlay: () => void;
  year: number;
}

/**
 * Compact site-wide banner that launches the Recap story.
 * Zero infinite animations, zero logo duplication; subtle right-side ember wash
 * that brightens gently on hover.
 */
function RecapBanner({ onDismiss, onPlay, year }: RecapBannerProps) {
  return (
    <div
      className="tm-banner border-b border-border"
      role="region"
      aria-label={`Tokenmaxxing Recap ${year}`}
    >
      <div className="relative mx-4 flex h-11 max-w-5xl items-center justify-between gap-3 overflow-hidden border-x border-border px-4 lg:mx-auto">
        <div className="tm-banner-beam" aria-hidden="true" />

        <button
          type="button"
          onClick={onPlay}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <span className="shrink-0 text-xs font-semibold text-recap-accent">{year} Recap</span>
        </button>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onPlay}
            className="tm-btn-press inline-flex h-7 items-center gap-1.5 bg-foreground px-3 text-xs font-semibold text-background hover:bg-foreground/90"
            aria-haspopup="dialog"
          >
            <Play className="size-3" weight="fill" aria-hidden="true" />
            <span>Play Recap</span>
          </button>

          <button
            type="button"
            onClick={onDismiss}
            aria-label="Hide Recap banner"
            className="tm-btn-press flex size-7 items-center justify-center text-foreground/70 transition-colors hover:bg-foreground/10 hover:text-foreground"
          >
            <X className="size-3.5" weight="bold" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

export { RecapBanner };
export type { RecapBannerProps };
