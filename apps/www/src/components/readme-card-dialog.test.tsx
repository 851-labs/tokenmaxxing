// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { ReadmeCardDialog } from "./readme-card-dialog";

const writeText = vi.fn(async (_text: string) => {});
const onOpenChange = vi.fn((_open: boolean) => {});

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  writeText.mockClear();
  onOpenChange.mockClear();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  open();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(navigator, "clipboard");
});

describe("ReadmeCardDialog", () => {
  it("is a named, described dialog that leaves nothing behind once closed", async () => {
    expect(dialog().getAttribute("aria-labelledby")).toBe(
      [...dialog().querySelectorAll("h2")].find((heading) => heading.textContent === "Embed stats")
        ?.id,
    );
    expect(dialog().getAttribute("aria-describedby")).not.toBeNull();

    await close();

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector("img")).toBeNull();
  });

  it('says "your" to the profile\'s owner and names the profile to anyone else', () => {
    expect(description()).toBe("Copy the snippet into your GitHub README to show your stats.");
    expect(preview().getAttribute("alt")).toBe("Preview of your README card");

    open({ owner: false });

    expect(description()).toBe("Copy the snippet into a GitHub README to show pondorasti's stats.");
    expect(preview().getAttribute("alt")).toBe("Preview of pondorasti's README card");
  });

  it("asks to close from its close button", () => {
    const close = dialog().querySelector<HTMLButtonElement>('button[aria-label="Close"]');
    act(() => close?.click());

    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange.mock.calls[0]?.[0]).toBe(false);
  });

  it("keeps the chosen options while closed, and reserves the card's height", async () => {
    expect(preview().getAttribute("height")).toBe("349");
    choose("Card size", "Compact");
    act(() => {
      preloader()?.dispatchEvent(new Event("load"));
    });

    await close();
    open();

    expect(preview().getAttribute("src")).toBe("/card/pondorasti.svg?layout=compact");
    expect(preview().getAttribute("height")).toBe("180");
  });

  it("starts with the default card and a Markdown snippet that links it to the profile", () => {
    expect(preview().getAttribute("src")).toBe("/card/pondorasti.svg");
    expect(preloader()).toBeNull();
    expect(snippet()).toBe(
      "[![pondorasti's tokenmaxxing stats](https://tokenmaxxing.sh/card/pondorasti.svg)](https://tokenmaxxing.sh/pondorasti)",
    );
  });

  it("puts each chosen option in the snippet's card URL", () => {
    choose("Card theme", "Dark");
    choose("Card size", "Compact");
    choose("Show spend on the card", "Hide");

    expect(snippet()).toContain(
      "(https://tokenmaxxing.sh/card/pondorasti.svg?theme=dark&hide=spend&layout=compact)",
    );
  });

  it("keeps the loaded card on screen, dimmed, until the newly chosen one has loaded", () => {
    choose("Card theme", "Dark");

    // The old card stays; the new one loads out of sight.
    expect(preview().getAttribute("src")).toBe("/card/pondorasti.svg");
    expect(preview().className).toContain("opacity-60");
    expect(preloader()?.getAttribute("src")).toBe("/card/pondorasti.svg?theme=dark");

    act(() => {
      preloader()?.dispatchEvent(new Event("load"));
    });

    expect(preview().getAttribute("src")).toBe("/card/pondorasti.svg?theme=dark");
    expect(preview().className).not.toContain("opacity-60");
    expect(preloader()).toBeNull();
  });

  it("shows the new card's own failure rather than a stale card when it can't load", () => {
    choose("Card size", "Compact");
    act(() => {
      preloader()?.dispatchEvent(new Event("error"));
    });

    expect(preview().getAttribute("src")).toBe("/card/pondorasti.svg?layout=compact");
    expect(preloader()).toBeNull();
  });

  it("writes the HTML snippet as a picture that follows the viewer's theme, or one image", () => {
    choose("Snippet format", "HTML");

    expect(snippet()).toBe(
      [
        `<a href="https://tokenmaxxing.sh/pondorasti">`,
        `  <picture>`,
        `    <source media="(prefers-color-scheme: dark)" srcset="https://tokenmaxxing.sh/card/pondorasti.svg?theme=dark">`,
        `    <img src="https://tokenmaxxing.sh/card/pondorasti.svg?theme=light" alt="pondorasti's tokenmaxxing stats" width="600">`,
        `  </picture>`,
        `</a>`,
      ].join("\n"),
    );

    choose("Card theme", "Light");

    expect(snippet()).toBe(
      `<a href="https://tokenmaxxing.sh/pondorasti"><img src="https://tokenmaxxing.sh/card/pondorasti.svg?theme=light" alt="pondorasti's tokenmaxxing stats" width="600"></a>`,
    );
  });

  it("copies exactly the snippet on screen and confirms it", async () => {
    choose("Card size", "Compact");
    choose("Snippet format", "HTML");
    const shown = snippet();

    await act(async () => {
      copyButton().click();
    });

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(shown);
    expect(copyButton().textContent).toBe("Copied");
  });
});

/** Renders the dialog; it keeps its state across calls, as it does on the page. */
function open(props: { open?: boolean; owner?: boolean } = {}) {
  act(() =>
    root.render(
      <ReadmeCardDialog
        login="pondorasti"
        onOpenChange={onOpenChange}
        open={props.open ?? true}
        owner={props.owner ?? true}
      />,
    ),
  );
}

/** Closes the dialog and waits for it to leave the page, as it does after its exit transition. */
async function close() {
  open({ open: false });
  for (let attempt = 0; attempt < 100 && document.querySelector('[role="dialog"]'); attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

/** The dialog is portalled to the body, outside the render container. */
function dialog(): HTMLElement {
  const popup = document.querySelector<HTMLElement>('[role="dialog"]');
  if (popup === null) {
    throw new Error("The dialog is not open");
  }
  return popup;
}

function description(): string {
  const id = dialog().getAttribute("aria-describedby");
  return (id === null ? null : document.getElementById(id)?.textContent) ?? "";
}

function choose(group: string, option: string) {
  const radio = [
    ...dialog().querySelectorAll<HTMLButtonElement>(
      `[role="radiogroup"][aria-label="${group}"] [role="radio"]`,
    ),
  ].find((candidate) => candidate.textContent === option);
  if (radio === undefined) {
    throw new Error(`No "${option}" option in "${group}"`);
  }
  act(() => radio.click());
}

/** The card on screen. */
function preview(): HTMLImageElement {
  const image = dialog().querySelector<HTMLImageElement>("img[alt^='Preview']");
  if (image === null) {
    throw new Error("No preview image");
  }
  return image;
}

/** The hidden image that loads a newly chosen card before it is shown. */
function preloader(): HTMLImageElement | null {
  return dialog().querySelector<HTMLImageElement>("img[aria-hidden='true']");
}

function snippet(): string {
  return dialog().querySelector("code")?.textContent ?? "";
}

function copyButton(): HTMLButtonElement {
  const button = [...dialog().querySelectorAll<HTMLButtonElement>("button")].find((candidate) =>
    ["Copy", "Copied"].includes(candidate.textContent),
  );
  if (button === undefined) {
    throw new Error("No copy button");
  }
  return button;
}
