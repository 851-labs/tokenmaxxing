import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UserId, type MeResponse } from "@tokenmaxxing/api-contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { queryKeys } from "../../lib/queries";
import { WrappedHomeEntry } from "./wrapped-home-entry";

function renderEntry(me?: MeResponse | null) {
  const client = new QueryClient();
  if (me !== undefined) client.setQueryData(queryKeys.me, me);
  client.setQueryData(queryKeys.leaderboardList("spend", "30d"), {
    pages: [{ entries: [{ user: { login: "leader", avatarUrl: null, name: null } }] }],
    pageParams: [0],
  });

  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <WrappedHomeEntry />
    </QueryClientProvider>,
  );
}

describe("WrappedHomeEntry", () => {
  it("hides the banner while the viewer is loading", () => {
    expect(renderEntry()).toBe("");
  });

  it("hides the banner when signed out even with a cached leaderboard", () => {
    expect(renderEntry(null)).toBe("");
  });

  it("shows the banner when signed in", () => {
    const user = { avatarUrl: null, id: UserId.make("user_1"), login: "alice", name: null };
    expect(renderEntry({ user })).toContain("Play Wrapped");
  });
});
