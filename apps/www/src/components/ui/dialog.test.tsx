// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { Dialog } from "./dialog";

/** A dialog opened from a plain button, as a menu item opens one: no `Dialog.Trigger`. */
function Harness() {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);

  return (
    <>
      <button onClick={() => setOpen(true)} ref={opener} type="button">
        Open
      </button>
      <Dialog onOpenChange={setOpen} open={open}>
        <Dialog.Content description="Pick a new name." finalFocus={opener} title="Rename device">
          <input aria-label="Name" />
        </Dialog.Content>
      </Dialog>
    </>
  );
}

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Dialog", () => {
  it("renders nothing until opened, then a dialog named and described by its header", async () => {
    expect(popup()).toBeNull();

    await open();

    const labelledBy = popup()?.getAttribute("aria-labelledby") ?? "";
    const describedBy = popup()?.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(labelledBy)?.textContent).toBe("Rename device");
    expect(document.getElementById(describedBy)?.textContent).toBe("Pick a new name.");
    expect(popup()?.querySelector('input[aria-label="Name"]')).not.toBeNull();
  });

  it("moves focus inside when it opens", async () => {
    await open();

    expect(popup()?.contains(document.activeElement)).toBe(true);
  });

  it("closes from its close button and hands focus back to what opened it", async () => {
    await open();
    await act(async () =>
      popup()?.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click(),
    );
    await closed();

    expect(popup()).toBeNull();
    expect(document.activeElement).toBe(opener());
  });

  it("closes on Escape", async () => {
    await open();
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }),
      );
    });
    await closed();

    expect(popup()).toBeNull();
  });
});

function opener(): HTMLButtonElement | null {
  return container.querySelector("button");
}

function popup(): HTMLElement | null {
  return document.querySelector('[role="dialog"]');
}

async function open() {
  await act(async () => opener()?.click());
  await settle();
}

/** Waits out the exit transition, after which the popup leaves the page. */
async function closed() {
  for (let attempt = 0; attempt < 100 && popup() !== null; attempt += 1) {
    await settle();
  }
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}
