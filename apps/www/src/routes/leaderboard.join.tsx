import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { LOGIN_OAUTH_PROVIDERS, OAuthProviderButtons } from "../components/oauth-providers";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { ErrorText } from "../components/ui/error-text";
import { useHydrated } from "../hooks/use-hydrated";
import { errorMessage, isApiError, runApi } from "../lib/api";
import { boardInviteQueryOptions, meQueryOptions, queryKeys } from "../lib/queries";
import { pageHead } from "../lib/seo";

const Route = createFileRoute("/leaderboard/join")({
  head: () =>
    pageHead({
      noindex: true,
      path: "/leaderboard/join",
      title: "Private leaderboard invitation — tokenmaxxing.sh",
    }),
  component: InvitePage,
});

const INVITE_CODE = /^[a-f0-9]{24}$/i;
const PENDING_INVITE = "tokenmaxxing.boardInvite";

// The fragment stays out of HTTP requests. Only a return marker goes through
// OAuth, never the invitation itself. sessionStorage is scoped to this tab.
function InvitePage() {
  const hydrated = useHydrated();
  const hash = useLocation({ select: (location) => location.hash });
  const viewer = useQuery(meQueryOptions);
  const navigate = useNavigate();
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (hash !== "resume") return;
    try {
      const code = sessionStorage.getItem(PENDING_INVITE);
      if (code && INVITE_CODE.test(code)) {
        void navigate({ to: "/leaderboard/join", hash: code, replace: true });
        return;
      }
    } catch {
      // Storage can be disabled by the browser.
    }
    setMissing(true);
  }, [hash, navigate]);

  if (!hydrated || viewer.isPending || (hash === "resume" && !missing)) return null;
  const user = viewer.data?.user;
  const close = () => navigate({ to: user ? "/leaderboard/private" : "/", replace: true });
  if (viewer.isError || !INVITE_CODE.test(hash)) {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) void close();
        }}
      >
        <Dialog.Content title="Private leaderboard invitation">
          {viewer.isError ? (
            <Button onClick={() => void viewer.refetch()}>Retry sign-in check</Button>
          ) : (
            <ErrorText>Open the full invite link from the board owner to continue.</ErrorText>
          )}
        </Dialog.Content>
      </Dialog>
    );
  }
  return <Invitation key={hash} code={hash} viewerId={user?.id} close={close} />;
}

function Invitation({
  code,
  viewerId,
  close,
}: {
  code: string;
  viewerId: string | undefined;
  close: () => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const preview = useQuery({
    ...boardInviteQueryOptions(viewerId ?? "", code),
    enabled: !!viewerId,
  });
  const openBoard = (board: string) =>
    navigate({ to: "/leaderboard/private", search: { board }, replace: true });
  const join = useMutation({
    mutationFn: () => runApi((api) => api.me.joinBoard({ payload: { code } })),
    onSuccess: async ({ id }) => {
      if (viewerId) await client.invalidateQueries({ queryKey: queryKeys.boards(viewerId) });
      await openBoard(id);
    },
  });
  const error = join.error ?? preview.error;
  const signedOut = !viewerId || isApiError(error, "Unauthorized");
  const [storageBlocked, setStorageBlocked] = useState(false);
  useEffect(() => {
    try {
      if (signedOut) sessionStorage.setItem(PENDING_INVITE, code);
      else if (sessionStorage.getItem(PENDING_INVITE) === code)
        sessionStorage.removeItem(PENDING_INVITE);
    } catch {
      setStorageBlocked(true);
    }
  }, [signedOut, code]);

  const board = preview.data;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !join.isPending) close();
      }}
    >
      <Dialog.Content title="Private leaderboard invitation">
        {signedOut ? (
          <>
            <p>Sign in to see the board and decide whether to join.</p>
            {storageBlocked && (
              <p className="mt-2">After signing in, reopen your invite link in this browser.</p>
            )}
            <OAuthProviderButtons
              className="mt-5"
              providers={LOGIN_OAUTH_PROVIDERS}
              redirect={storageBlocked ? "/leaderboard/private" : "/leaderboard/join#resume"}
            />
          </>
        ) : error ? (
          <div className="space-y-4">
            <ErrorText>
              {errorMessage(error, "Couldn’t load the invitation. Please try again.")}
            </ErrorText>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (isApiError(error, "BadRequest")) close();
                else {
                  join.reset();
                  void preview.refetch();
                }
              }}
            >
              {isApiError(error, "BadRequest") ? "My boards" : "Try again"}
            </Button>
          </div>
        ) : !board ? (
          <p role="status">Loading invitation…</p>
        ) : (
          <div className="space-y-4">
            <div>
              <h2 className="wrap-anywhere text-xl font-semibold tracking-tight">{board.name}</h2>
              <p className="mt-1 text-muted-foreground">Owned by @{board.owner}</p>
            </div>
            <p>
              {board.member
                ? "You’re already a member of this board."
                : "Would you like to join this board? Members will see your usage for the selected period, including days before you joined."}
            </p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" disabled={join.isPending} onClick={close}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={join.isPending}
                onClick={() => (board.member ? void openBoard(board.id) : join.mutate())}
              >
                {board.member ? "Open board" : join.isPending ? "Joining…" : "Join board"}
              </Button>
            </div>
          </div>
        )}
      </Dialog.Content>
    </Dialog>
  );
}

export { Route };
