// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UserId, UserNotFound, type ProfileDailyResponse } from "@tokenmaxxing/api-contract";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { runApi } from "../../lib/api";
import { queryKeys } from "../../lib/queries";
import { RecapEntry } from "./recap-entry";

vi.mock("../../lib/api", () => ({ fetchViewer: vi.fn(), runApi: vi.fn() }));

const usage: ProfileDailyResponse = {
  days: [{ date: "2026-01-02", key: "codex", outputTokens: 10, totalTokens: 40, spendUsd: 1 }],
  range: { firstDate: "2026-01-01", lastDate: "2026-12-31" },
};

function renderEntry() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.me, {
    user: { avatarUrl: null, id: UserId.make("user_1"), login: "alice", name: null },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
    client.clear();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  });
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <RecapEntry />
      </QueryClientProvider>,
    );
  });
  return container.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!;
}

// Flush React Query's scheduled notifications inside act.
async function waitForUpdate(check: () => void) {
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    check();
  });
}

it("opens immediately and waits for usage before starting playback", async () => {
  const pending = Promise.withResolvers<ProfileDailyResponse>();
  vi.mocked(runApi).mockReturnValueOnce(pending.promise);
  const play = renderEntry();
  expect(runApi).not.toHaveBeenCalled();
  act(() => play.click());
  const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
  expect(dialog.querySelector('[role="status"]')?.textContent).toBe("Building your Recap…");
  expect(dialog.querySelector('[aria-label="Recap slides"]')).toBeNull();
  expect(runApi).toHaveBeenCalledTimes(1);

  pending.resolve(usage);
  await waitForUpdate(() => expect(dialog.querySelector('[data-card="intro"]')).not.toBeNull());
  expect(dialog.querySelector('[role="status"]')).toBeNull();
  expect(dialog.querySelector('[aria-label="Pause story"]')).not.toBeNull();
  act(() => {
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
  });
  expect(dialog.querySelector('[data-card="total"]')).not.toBeNull();
});

it("retries a failed request in place and treats empty usage as a valid result", async () => {
  const retry = Promise.withResolvers<ProfileDailyResponse>();
  vi.mocked(runApi)
    .mockRejectedValueOnce(new UserNotFound({ login: "alice" }))
    .mockReturnValueOnce(retry.promise);
  const play = renderEntry();
  act(() => play.click());
  const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
  await waitForUpdate(() => expect(dialog.querySelector('[role="alert"]')).not.toBeNull());
  const button = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Try again");
  act(() => button!.click());
  await waitForUpdate(() => expect(dialog.querySelector('[role="status"]')).not.toBeNull());
  retry.resolve({ ...usage, days: [] });
  await waitForUpdate(() => expect(dialog.textContent).toContain("No usage recorded for 2026."));
  expect(runApi).toHaveBeenCalledTimes(2);
  expect(dialog.querySelector('[role="alert"]')).toBeNull();
});

it("can be closed while loading and stays closed when the request finishes", async () => {
  const pending = Promise.withResolvers<ProfileDailyResponse>();
  vi.mocked(runApi).mockReturnValueOnce(pending.promise);
  const play = renderEntry();
  act(() => play.click());
  expect(document.body.style.overflow).toBe("hidden");
  act(() => document.querySelector<HTMLButtonElement>('[aria-label="Close Recap"]')!.click());
  await waitForUpdate(() => expect(document.querySelector("dialog")).toBeNull());
  expect(document.body.style.overflow).toBe("");
  pending.resolve(usage);
  await pending.promise;
  expect(document.querySelector("dialog")).toBeNull();
});
