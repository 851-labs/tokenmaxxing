// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { runApi } from "../lib/api";
import { queryKeys } from "../lib/queries";
import { Route } from "./leaderboard.join";

vi.mock("../lib/api", () => ({ fetchViewer: vi.fn(), runApi: vi.fn(), isApiError: () => false }));

const code = "0123456789ABCDEF01234567";
const board = { id: "two", name: "Weekend Builders", owner: "alex", member: false };
const previewBoardInvite = vi.fn(async () => board);
const joinBoard = vi.fn(async () => ({ id: board.id }));
let root: Root;
let client: QueryClient;
let container: HTMLElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.mocked(runApi).mockImplementation(
    async (call) => call({ me: { previewBoardInvite, joinBoard } } as never) as never,
  );
  client = new QueryClient();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
  sessionStorage.clear();
  vi.clearAllMocks();
});

async function visit(path: string, signedIn = true) {
  const parent = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: parent.addChildren([
      createRoute({
        getParentRoute: () => parent,
        path: "/leaderboard/join",
        component: Route.options.component,
      }),
      createRoute({
        getParentRoute: () => parent,
        path: "/leaderboard/private",
        component: () => null,
      }),
    ]),
  });
  client.setQueryData(queryKeys.me, signedIn ? { user: { id: "bea" } } : null);
  await act(async () => {
    await router.load();
    root.render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  return router;
}

async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find((b) => b.textContent === label);
  expect(button).toBeDefined();
  await act(async () => button?.click());
}

async function waitForDialog(text: string) {
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(text);
  });
}

it("resumes the invitation after OAuth and joins only on explicit confirmation", async () => {
  await visit("/leaderboard/join#" + code, false);
  const provider = document.querySelector<HTMLAnchorElement>('[role="dialog"] a');
  const url = new URL(provider!.href);
  expect(url.href).not.toContain(code);
  expect(previewBoardInvite).not.toHaveBeenCalled();
  act(() => root.render(null));
  const router = await visit(url.searchParams.get("redirect")!);
  await waitForDialog(board.name);
  expect(previewBoardInvite).toHaveBeenCalledWith({ payload: { code } });
  expect(joinBoard).not.toHaveBeenCalled();
  expect(sessionStorage.length).toBe(0);
  await click("Join board");
  expect(joinBoard).toHaveBeenCalledExactlyOnceWith({ payload: { code } });
  expect(router.state.location.href).toBe("/leaderboard/private?board=two");
});

it.each(["", "#invalid", "#resume"])(
  "rejects incomplete invites without previewing or joining (%s)",
  async (suffix) => {
    await visit("/leaderboard/join" + suffix);
    await waitForDialog("Open the full invite link");
    expect(previewBoardInvite).not.toHaveBeenCalled();
    expect(joinBoard).not.toHaveBeenCalled();
  },
);

it("opens an existing membership without submitting another join", async () => {
  previewBoardInvite.mockResolvedValueOnce({ ...board, member: true });
  const router = await visit("/leaderboard/join#" + code);
  await waitForDialog("Open board");
  await click("Open board");
  expect(router.state.location.href).toBe("/leaderboard/private?board=two");
  expect(joinBoard).not.toHaveBeenCalled();
});

it("discards a declined invite without changing membership", async () => {
  const router = await visit("/leaderboard/join#" + code);
  await waitForDialog("Join board");
  await click("Cancel");
  expect(router.state.location.href).toBe("/leaderboard/private");
  expect(joinBoard).not.toHaveBeenCalled();
});
