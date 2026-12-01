import type { ComponentProps, ReactNode } from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "@phosphor-icons/react/ssr";

import { cn } from "../../lib/cn";
import { buttonClassName } from "./button";

/**
 * A modal dialog built on Base UI: focus is trapped inside, the page behind
 * does not scroll, and Escape, the close button or a press outside closes it.
 *
 * ```tsx
 * <Dialog onOpenChange={setOpen} open={open}>
 *   <Dialog.Content description="What this is for." title="Rename device">
 *     …
 *   </Dialog.Content>
 * </Dialog>
 * ```
 *
 * Opened from a menu item there is no `Dialog.Trigger`, so pass `finalFocus`
 * the element that focus returns to on close (the menu's trigger).
 */

/** Narrows Base UI's `className` (which can be a `(state) => string` function)
 * to a plain string so our `cn()` wrappers accept it. */
type WithClassName<T> = Omit<T, "className"> & { className?: string };

interface DialogContentProps extends Omit<
  WithClassName<ComponentProps<typeof BaseDialog.Popup>>,
  "title"
> {
  /** Shown under the title in the header and read out as the dialog's description. */
  description?: ReactNode;
  /** The dialog's heading and accessible name. */
  title: ReactNode;
}

/**
 * Bundles Portal → Backdrop → Viewport → Popup with a header (title, optional
 * description and close button) over a scrolling body. Styled like the menu
 * popup: square, bordered, on the card background, as wide as `className` says
 * (`sm:w-lg` by default).
 * Below `sm` it fills the screen instead.
 */
function DialogContent({ children, className, description, title, ...rest }: DialogContentProps) {
  return (
    <BaseDialog.Portal>
      <BaseDialog.Backdrop
        className={cn(
          "fixed inset-0 z-50 bg-black/40 transition-opacity duration-150 ease-out",
          "data-starting-style:opacity-0 data-ending-style:opacity-0",
        )}
      />
      {/* Anchored near the top rather than centred: when the content changes
          height (an image loads, an option swaps it), the popup grows downward
          and the controls above stay under the pointer. */}
      <BaseDialog.Viewport className="fixed inset-0 z-50 flex justify-center sm:items-start sm:px-6 sm:pt-[8vh] sm:pb-6">
        <BaseDialog.Popup
          className={cn(
            // The popup takes focus itself when opened by touch; a ring around
            // the whole dialog would say nothing.
            "flex min-h-0 flex-col bg-card text-sm text-foreground outline-none",
            "max-sm:size-full",
            "sm:max-h-full sm:w-lg sm:max-w-full sm:border sm:border-border sm:shadow-lg",
            // Tailwind v4 emits `scale-*` as the standalone `scale` property, so it
            // must be named in the transition (alongside opacity) or it snaps.
            "transition-[opacity,scale] duration-150 ease-out",
            "data-starting-style:opacity-0 sm:data-starting-style:scale-[0.98]",
            "data-ending-style:opacity-0 sm:data-ending-style:scale-[0.98]",
            className,
          )}
          {...rest}
        >
          {/* The text column's `py-1` centres the title's line on the close
              button (and matches it under the description), so the close
              button stays level with the title when a description wraps. */}
          <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border py-2 pr-2 pl-4">
            <div className="min-w-0 py-1">
              <BaseDialog.Title className="truncate text-base font-medium">
                {title}
              </BaseDialog.Title>
              {description === undefined ? null : (
                <BaseDialog.Description className="mt-0.5 text-muted-foreground">
                  {description}
                </BaseDialog.Description>
              )}
            </div>
            <BaseDialog.Close
              aria-label="Close"
              className={cn(buttonClassName({ variant: "ghost" }), "shrink-0 p-2")}
            >
              <X aria-hidden className="size-4" />
            </BaseDialog.Close>
          </div>
          <div className="min-h-0 flex-auto overflow-y-auto overscroll-contain p-4">{children}</div>
        </BaseDialog.Popup>
      </BaseDialog.Viewport>
    </BaseDialog.Portal>
  );
}

function DialogRoot(props: ComponentProps<typeof BaseDialog.Root>) {
  return <BaseDialog.Root {...props} />;
}

const Dialog = Object.assign(DialogRoot, {
  Close: BaseDialog.Close,
  Content: DialogContent,
  Trigger: BaseDialog.Trigger,
});

export { Dialog };
