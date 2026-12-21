// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

it("follows the system theme until a card finish is chosen", async () => {
  const darkScheme = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", (query: string) =>
    query === "(prefers-color-scheme: dark)" ? darkScheme : undefined,
  );
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  const { useRecapFinish } = await import("./recap-card");
  function Picker() {
    const [finish, setFinish] = useRecapFinish();
    return <button onClick={() => setFinish("light")}>{finish}</button>;
  }

  function setDarkMode(enabled: boolean) {
    act(() => {
      darkScheme.matches = enabled;
      darkScheme.dispatchEvent(new Event("change"));
    });
  }

  act(() => root.render(<Picker />));
  expect(container.textContent).toBe("light");
  setDarkMode(true);
  expect(container.textContent).toBe("dark");
  act(() => container.querySelector("button")?.click());
  expect(container.textContent).toBe("light");
  setDarkMode(false);
  setDarkMode(true);
  expect(container.textContent).toBe("light");
});
