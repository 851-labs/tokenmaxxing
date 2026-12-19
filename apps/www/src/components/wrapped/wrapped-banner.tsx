import { Play, X } from "@phosphor-icons/react/ssr";

interface WrappedBannerProps {
  onDismiss: () => void;
  onPlay: () => void;
  year: number;
}

/**
 * Compact static top banner on the homepage that launches the Wrapped story.
 * Zero infinite animations, zero logo duplication; subtle right-side ember wash
 * that brightens gently on hover.
 */
function WrappedBanner({ onDismiss, onPlay, year }: WrappedBannerProps) {
  return (
    <div
      className="tm-banner border-b border-border"
      role="region"
      aria-label={`Tokenmaxxing Wrapped ${year}`}
    >
      <div className="relative mx-4 flex h-11 max-w-5xl items-center justify-between gap-3 overflow-hidden border-x border-white/10 px-4 lg:mx-auto">
        <div className="tm-banner-beam" aria-hidden="true" />

        <button
          type="button"
          onClick={onPlay}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <span className="shrink-0 text-xs font-semibold text-[#ff8c38]">{year} Wrapped</span>
          <span className="truncate text-xs text-white/70">Your year in tokens, on one card.</span>
        </button>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onPlay}
            className="tm-btn-press inline-flex h-7 items-center gap-1.5 bg-white px-3 text-xs font-semibold text-[#111217] hover:bg-white/90"
            aria-haspopup="dialog"
          >
            <Play className="size-3" weight="fill" aria-hidden="true" />
            <span>Play Wrapped</span>
          </button>

          <button
            type="button"
            onClick={onDismiss}
            aria-label="Hide Wrapped banner"
            className="tm-btn-press flex size-7 items-center justify-center text-white/55 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="size-3.5" weight="bold" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

export { WrappedBanner };
export type { WrappedBannerProps };
