import { Check, Copy } from "@phosphor-icons/react/ssr";
import { useState } from "react";
import type { ComponentProps } from "react";

import { useCopyToClipboard } from "../hooks/use-copy-to-clipboard";
import { cn } from "../lib/cn";
import { README_CARD_WIDTH, readmeCardHeight } from "../lib/readme-card";
import type { ReadmeCardLayout, ReadmeCardTheme } from "../lib/readme-card";
import { readmeCardPath, readmeCardSnippet } from "../lib/readme-card-embed";
import type { ReadmeCardEmbedFormat } from "../lib/readme-card-embed";
import { Button } from "./ui/button";
import { codeTextStyle } from "./ui/code";
import { Dialog } from "./ui/dialog";
import { SegmentedControl } from "./ui/segmented-control";

type SpendVisibility = "hide" | "show";

const CARD_THEME_OPTIONS = [
  { label: "Auto", value: "auto" },
  { label: "Light", value: "light" },
  { label: "Dark", value: "dark" },
] as const;

const CARD_LAYOUT_OPTIONS = [
  { label: "Full", value: "full" },
  { label: "Compact", value: "compact" },
] as const;

const CARD_SPEND_OPTIONS = [
  { label: "Show", value: "show" },
  { label: "Hide", value: "hide" },
] as const;

const CARD_FORMAT_OPTIONS = [
  { label: "Markdown", value: "markdown" },
  { label: "HTML", value: "html" },
] as const;

interface ReadmeCardDialogProps {
  /** Where focus goes when the dialog closes: the control that opened it. */
  finalFocus?: ComponentProps<typeof Dialog.Content>["finalFocus"];
  /** The profile the card is for. */
  login: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  /** The viewer is signed in as this profile: the dialog says "your". */
  owner: boolean;
}

/**
 * The Share menu's "Embed": options for a profile's README card, a live preview
 * and a copyable embed snippet. Anyone can open it for any profile, since the
 * card is public; the wording is second person only for the profile's owner.
 * The chosen options outlive the dialog, so reopening it shows the same card.
 */
function ReadmeCardDialog({ finalFocus, login, onOpenChange, open, owner }: ReadmeCardDialogProps) {
  const [theme, setTheme] = useState<ReadmeCardTheme>("auto");
  const [layout, setLayout] = useState<ReadmeCardLayout>("full");
  const [spend, setSpend] = useState<SpendVisibility>("show");
  const [format, setFormat] = useState<ReadmeCardEmbedFormat>("markdown");
  const { copiedKey, copy } = useCopyToClipboard<"snippet">();
  const options = { hideSpend: spend === "hide", layout, theme };
  const snippet = readmeCardSnippet(login, options, format);
  const src = readmeCardPath(login, options);
  // Keep showing the last loaded card until the new one arrives, so toggles don't blank it.
  const [shownSrc, setShownSrc] = useState(src);
  const loading = src !== shownSrc;
  const whose = owner ? "your" : `${login}'s`;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <Dialog.Content
        className="sm:w-[40rem]"
        description={`Copy the snippet into ${owner ? "your" : "a"} GitHub README to show ${whose} stats.`}
        finalFocus={finalFocus}
        title="Embed stats"
      >
        {/* Cancels the body's top padding so this row's padding matches the snippet toolbar's. */}
        <div className="-mt-4 flex flex-wrap items-center gap-x-6 gap-y-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">Theme</span>
            <SegmentedControl
              label="Card theme"
              onChange={setTheme}
              options={CARD_THEME_OPTIONS}
              value={theme}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">Size</span>
            <SegmentedControl
              label="Card size"
              onChange={setLayout}
              options={CARD_LAYOUT_OPTIONS}
              value={layout}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">Spend</span>
            <SegmentedControl
              label="Show spend on the card"
              onChange={setSpend}
              options={CARD_SPEND_OPTIONS}
              value={spend}
            />
          </div>
        </div>
        <div className="-mx-4 border-y border-border bg-muted/40 p-4">
          <img
            alt={`Preview of ${whose} README card`}
            className={cn("block h-auto max-w-full transition-opacity", loading && "opacity-60")}
            // The card's own size, so the dialog doesn't grow when it loads.
            height={readmeCardHeight(layout)}
            src={shownSrc}
            width={README_CARD_WIDTH}
          />
          {loading ? (
            <img
              alt=""
              aria-hidden="true"
              className="hidden"
              onError={() => setShownSrc(src)}
              onLoad={() => setShownSrc(src)}
              src={src}
            />
          ) : null}
        </div>
        <div>
          <div className="-mx-4 flex items-center justify-between gap-3 border-b border-border px-4 py-2.5">
            <SegmentedControl
              label="Snippet format"
              onChange={setFormat}
              options={CARD_FORMAT_OPTIONS}
              value={format}
            />
            <Button onClick={() => void copy(snippet, "snippet")} size="xs" variant="outline">
              {copiedKey === "snippet" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copiedKey === "snippet" ? "Copied" : "Copy"}
            </Button>
          </div>
          <code
            className="block whitespace-pre-wrap pt-3 font-mono text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]"
            style={codeTextStyle}
          >
            {snippet}
          </code>
        </div>
      </Dialog.Content>
    </Dialog>
  );
}

export { ReadmeCardDialog };

export type { ReadmeCardDialogProps };
