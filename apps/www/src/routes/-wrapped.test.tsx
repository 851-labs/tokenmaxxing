// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { UserId } from "@tokenmaxxing/api-contract";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { githubStarsQueryOptions } from "../lib/github-stars";
import { queryKeys } from "../lib/queries";
import { Route } from "./__root";

it("shows Wrapped across pages until dismissed and keeps it off OG cards", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const queryClient = new QueryClient();
  queryClient.setQueryData(queryKeys.me, {
    user: { avatarUrl: null, id: UserId.make("user_1"), login: "alice", name: null },
  });
  queryClient.setQueryData(githubStarsQueryOptions.queryKey, null);

  // Exercise the real document layout without running individual page loaders.
  const layout = createRootRoute({ component: Route.options.component });
  const page = createRoute({ getParentRoute: () => layout, path: "$", component: () => null });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/alice"] }),
    routeTree: layout.addChildren([page]),
  });
  const root = createRoot(document);
  onTestFinished(() => {
    act(() => root.unmount());
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  await act(async () => {
    await router.load();
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });

  const dismissButton = () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Hide Wrapped banner"]');
  expect(dismissButton()).not.toBeNull();
  await act(() => router.navigate({ to: "/stats" }));
  expect(dismissButton()).not.toBeNull();
  await act(() => router.navigate({ to: "/og-card" }));
  expect(dismissButton()).toBeNull();
  await act(() => router.navigate({ to: "/" }));
  expect(dismissButton()).not.toBeNull();
  act(() => dismissButton()?.click());
  expect(dismissButton()).toBeNull();
  await act(() => router.navigate({ to: "/$user", params: { user: "alice" } }));
  expect(dismissButton()).toBeNull();

  // Leaving the site layout and returning remounts the banner in the same session.
  await act(() => router.navigate({ to: "/og-card" }));
  await act(() => router.navigate({ to: "/stats" }));
  expect(dismissButton()).toBeNull();
});
