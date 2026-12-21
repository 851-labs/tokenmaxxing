import {
  LockSimple,
  Plus,
  UsersThree,
  UserPlus,
  SignOut,
  Gear,
  Key,
} from "@phosphor-icons/react/ssr";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type {
  LeaderboardMetric,
  LeaderboardWindow,
  PrivateBoard,
} from "@tokenmaxxing/api-contract";
import { useState } from "react";

import { Button } from "../../../components/ui/button";
import { ErrorText } from "../../../components/ui/error-text";
import { FilterBar } from "../../../components/filter-bar";
import { FilterMenu } from "../../../components/filter-menu";
import { formatDayRange } from "../../../lib/format";
import { cn } from "../../../lib/cn";
import {
  boardsQueryOptions,
  meQueryOptions,
  standingsQueryOptions,
  queryKeys,
} from "../../../lib/queries";
import { pageHead } from "../../../lib/seo";
import { BoardDialog, type Panel } from "./-board-dialog";
import { Standings } from "./-standings";

const Route = createFileRoute("/_authed/leaderboard/private")({
  head: () =>
    pageHead({
      noindex: true,
      path: "/leaderboard/private",
      title: "Private leaderboards — tokenmaxxing.sh",
    }),
  component: BoardsPage,
});

function BoardsPage() {
  const viewer = useQuery(meQueryOptions).data?.user;
  return viewer ? <Boards key={viewer.id} viewerId={viewer.id} login={viewer.login} /> : null;
}

function Boards({ viewerId, login }: { viewerId: string; login: string }) {
  const client = useQueryClient();
  const boards = useQuery(boardsQueryOptions(viewerId));
  const [selected, select] = useState<string>();
  const [dialog, setDialog] = useState<{ panel: Panel; boardId: string | undefined } | null>(null);
  const [range, setRange] = useState<LeaderboardWindow>("30d");
  const [metric, setMetric] = useState<LeaderboardMetric>("tokens");
  const board = boards.data?.find((b) => b.id === selected) ?? boards.data?.[0];
  // A background list refresh must never retarget a confirmation or expose
  // a different board's invite code if the selected board disappears.
  const setPanel = (panel: Panel | null, id = dialog?.boardId ?? board?.id) => {
    setDialog(
      panel ? { panel, boardId: panel === "create" || panel === "join" ? undefined : id } : null,
    );
  };
  const standings = useQuery({
    ...standingsQueryOptions(viewerId, board?.id ?? "", range, metric),
    enabled: !!board,
    // Keep the controls mounted during window changes, never across boards.
    placeholderData: (previous, query) => (query?.queryKey[3] === board?.id ? previous : undefined),
  });
  const data = standings.isError ? undefined : standings.data;
  const owner = !!data?.inviteCode;
  const refresh = async (id?: string) => {
    const membershipChanged = dialog?.panel === "delete" || dialog?.panel === "leave" || !!id;
    await client.invalidateQueries({
      queryKey: queryKeys.boards(viewerId),
      exact: membershipChanged,
    });
    if (id) select(id);
  };

  return (
    <div className="min-h-[64vh] pb-10">
      <header className="flex flex-wrap items-end justify-between gap-4 px-4 pt-8 pb-6">
        <div>
          <Link
            className="text-sm text-muted-foreground hover:text-foreground"
            to="/"
            hash="leaderboard"
          >
            ← Public leaderboard
          </Link>
          <h1 className="mt-3 text-2xl font-semibold tracking-tight">Private leaderboards</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setPanel("join")}>
            <Key className="size-4" />
            Join with code
          </Button>
          <Button size="sm" onClick={() => setPanel("create")}>
            <Plus className="size-4" />
            Create board
          </Button>
        </div>
      </header>
      {boards.isError ? (
        <Retry refresh={() => void boards.refetch()} />
      ) : boards.isPending ? (
        <Loading />
      ) : !board ? (
        <div className="flex flex-col items-center border-y border-border px-5 py-20 text-center">
          <UsersThree className="mb-4 size-10 text-accent" />
          <h2 className="text-lg font-semibold">Compare tokens with your group</h2>
          <p className="mt-2 max-w-sm text-sm text-muted-foreground">
            Create a board and send your friends the invite code, or join one with a code you
            received.
          </p>
        </div>
      ) : (
        <>
          <BoardTabs boards={boards.data} selected={board.id} select={select} />
          {standings.isError ? (
            <Retry refresh={() => void refresh()} />
          ) : !data ? (
            <Loading />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
                <p className="text-sm text-muted-foreground">
                  {data.entries.length} {data.entries.length === 1 ? "member" : "members"} · Owned
                  by {owner ? "you" : "@" + board.owner}
                </p>
                <div className="flex gap-2">
                  {owner ? (
                    <>
                      <Button size="sm" variant="outline" onClick={() => setPanel("invite")}>
                        <UserPlus className="size-4" />
                        Invite members
                      </Button>
                      <Button
                        size="icon"
                        variant="outline"
                        onClick={() => setPanel("manage")}
                        aria-label="Manage board"
                      >
                        <Gear className="size-4" />
                      </Button>
                    </>
                  ) : (
                    <Button size="sm" variant="outline" onClick={() => setPanel("leave")}>
                      <SignOut className="size-4" />
                      Leave board
                    </Button>
                  )}
                </div>
              </div>
              <FilterBar
                hideSpanWhenNarrow
                span={
                  standings.isPlaceholderData
                    ? "Updating…"
                    : data.range.firstDate
                      ? formatDayRange(data.range.firstDate, data.range.lastDate)
                      : "All time"
                }
              >
                <FilterMenu
                  label="Rank by"
                  value={metric}
                  onChange={setMetric}
                  options={[
                    { value: "tokens", label: "Tokens" },
                    { value: "spend", label: "Spend" },
                  ]}
                />
                <FilterMenu
                  label="Time range"
                  value={range}
                  onChange={setRange}
                  options={[
                    { value: "7d", label: "Last 7 days" },
                    { value: "30d", label: "Last 30 days" },
                    { value: "all", label: "All time" },
                  ]}
                />
              </FilterBar>
              <div aria-busy={standings.isPlaceholderData} className="aria-busy:opacity-60">
                <Standings
                  entries={data.entries}
                  login={login}
                  metric={data.metric}
                  owner={board.owner}
                />
              </div>
              {data.entries.length === 1 && owner ? (
                <div className="px-4 py-6 text-center text-sm text-muted-foreground">
                  You’re the first member.{" "}
                  <Button
                    variant="ghost"
                    className="text-foreground underline underline-offset-4"
                    onClick={() => setPanel("invite")}
                  >
                    Get your invite code
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </>
      )}
      {dialog && (
        <BoardDialog
          key={dialog.panel}
          panel={dialog.panel}
          setPanel={setPanel}
          board={dialog.boardId === board?.id ? board : undefined}
          data={dialog.boardId === board?.id ? data : undefined}
          unavailable={
            boards.isError ||
            (!!dialog.boardId && (board?.id !== dialog.boardId || standings.isError))
          }
          refresh={refresh}
        />
      )}
    </div>
  );
}

function BoardTabs({
  boards,
  selected,
  select,
}: {
  boards: readonly PrivateBoard[];
  selected: string;
  select: (id: string) => void;
}) {
  return (
    <nav aria-label="Your boards" className="flex flex-wrap gap-x-6 border-y border-border px-4">
      {boards.map((b) => (
        <button
          key={b.id}
          type="button"
          onClick={() => select(b.id)}
          aria-current={selected === b.id ? "page" : undefined}
          className={cn(
            "flex max-w-full items-center gap-2 border-b-2 py-3 text-sm font-medium -outline-offset-2",
            selected === b.id
              ? "border-accent text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          <LockSimple className="size-4" weight={selected === b.id ? "fill" : "regular"} />
          <span className="truncate">{b.name}</span>
        </button>
      ))}
    </nav>
  );
}

function Loading() {
  return (
    <p role="status" className="px-6 py-10 text-sm text-muted-foreground">
      Loading leaderboards…
    </p>
  );
}

function Retry({ refresh }: { refresh: () => void }) {
  return (
    <div className="flex items-center gap-2 px-6 py-10">
      <ErrorText>Couldn’t load this board.</ErrorText>
      <Button variant="outline" size="sm" onClick={refresh}>
        Refresh
      </Button>
    </div>
  );
}

export { Route };
