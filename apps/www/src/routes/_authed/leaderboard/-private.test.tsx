// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { runApi } from "../../../lib/api";
import { queryKeys } from "../../../lib/queries";
import { Route } from "./private";

vi.mock("../../../lib/api", () => ({ fetchViewer: vi.fn(), runApi: vi.fn() }));

const first = { id: "one", name: "First", owner: "alex" };
const second = { id: "two", name: "Second", owner: "alex" };
const boards = vi.fn(async () => [first, second]);
const createBoard = vi.fn(async () => ({ id: "new" }));
const standings = async () => ({
  metric: "tokens",
  range: { firstDate: "2026-10-23", lastDate: "2026-12-21" },
  inviteCode: "ABCDEF0123456789ABCDEF01",
  entries: [
    { user: { login: "alex", avatarUrl: null }, totalTokens: 0, spendUsd: 0, activeDays: 1 },
    { user: { login: "bea", avatarUrl: null }, totalTokens: 0, spendUsd: 0, activeDays: 0 },
  ],
});

let client: QueryClient;
let container: HTMLElement;
let root: Root;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.mocked(runApi).mockImplementation(
    async (call) => call({ me: { boards, createBoard, standings } } as never) as never,
  );
  client = new QueryClient();
  client.setQueryData(queryKeys.me, { user: { id: "alex", login: "alex" } });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: Route.options.component }),
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    await router.load();
    root.render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  await settle();
  await settle();
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
  vi.clearAllMocks();
});

function button(name: string) {
  return [...document.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === name,
  );
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

async function click(name: string) {
  const target = button(name);
  expect(target).toBeDefined();
  await act(async () => target?.click());
  await settle();
}

it("shares a link with the invite in its fragment and no code-entry control", async () => {
  expect(button("Join with code")).toBeUndefined();
  await click("Invite members");
  const link = document.querySelector<HTMLInputElement>('[aria-label="Invite link"]');
  expect(link?.value).toBe(window.location.origin + "/leaderboard/join#ABCDEF0123456789ABCDEF01");
  expect(button("Copy link")).toBeDefined();
});

it("ranks members with activity even when their total is zero", () => {
  expect(
    [...container.querySelectorAll("tbody tr")].map((row) => row.firstElementChild?.textContent),
  ).toEqual(["#1", "—"]);
});

it("never retargets an open deletion when a refresh replaces the current board", async () => {
  await click("Manage board");
  await click("Delete board");
  expect(button("Delete board")).toBeDefined();
  act(() => {
    client.setQueryData(queryKeys.boards("alex"), [second]);
  });
  await settle();
  await settle();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("unavailable");
  expect(button("Delete board")).toBeUndefined();
});

it("never offers an existing board's invite if the list fails to refresh after creation", async () => {
  await click("Create board");
  boards.mockRejectedValueOnce(new Error("offline"));
  const input = document.querySelector("form input");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "New");
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const submit = document.querySelector<HTMLButtonElement>('form button[type="submit"]');
  await act(async () => submit?.click());
  await settle();
  expect(createBoard).toHaveBeenCalledWith({ payload: { name: "New" } });
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("unavailable");
  expect(dialog?.querySelector('[aria-label="Invite link"]')).toBeNull();
});
