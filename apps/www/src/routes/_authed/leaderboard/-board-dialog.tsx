import { Check, Copy, ArrowsClockwise } from "@phosphor-icons/react/ssr";
import { useMutation } from "@tanstack/react-query";
import type { BoardAction, BoardStandings, PrivateBoard } from "@tokenmaxxing/api-contract";
import { useState } from "react";

import { Avatar } from "../../../components/ui/avatar";
import { Button } from "../../../components/ui/button";
import { Dialog } from "../../../components/ui/dialog";
import { ErrorText } from "../../../components/ui/error-text";
import { Input } from "../../../components/ui/input";
import { useCopyToClipboard } from "../../../hooks/use-copy-to-clipboard";
import { errorMessage, runApi } from "../../../lib/api";

const titles = {
  create: "Create a private leaderboard",
  join: "Join a private leaderboard",
  invite: "Invite members",
  manage: "Manage board",
  leave: "Leave board?",
  remove: "Remove member?",
  rotate: "Reset invite code?",
  delete: "Delete board?",
};
type Panel = keyof typeof titles;
interface Props {
  board: PrivateBoard | undefined;
  data: BoardStandings | undefined;
  panel: Panel;
  setPanel: (panel: Panel | null, id?: string) => void;
  unavailable: boolean;
  refresh: (id?: string) => Promise<void>;
}

function BoardDialog({ board, data, panel, setPanel, refresh, unavailable }: Props) {
  const [input, setInput] = useState("");
  const [remove, setRemove] = useState<string>();
  const [manual, setManual] = useState(false);
  const { copy, copiedKey } = useCopyToClipboard();
  const code = data?.inviteCode?.match(/.{1,6}/g)?.join("-");
  const close = () => setPanel(null);
  const create = panel === "create";
  const form = create || panel === "join";
  const current = remove ? "remove" : panel;
  const submit = useMutation({
    mutationFn: async (command: BoardAction | "join" | "create") => {
      if (command === "create")
        return runApi((client) => client.me.createBoard({ payload: { name: input.trim() } }));
      if (command === "join")
        return runApi((client) => client.me.joinBoard({ payload: { code: input.trim() } }));
      if (board)
        await runApi((client) =>
          client.me.manageBoard({ params: { id: board.id }, payload: command }),
        );
      return undefined;
    },
    onSuccess: async (result, command) => {
      await refresh(result?.id);
      if (
        command === "create" ||
        (typeof command === "object" &&
          (command.action === "rotate" || command.action === "remove"))
      )
        setPanel("invite", result?.id);
      else close();
    },
  });
  const busy = submit.isPending;
  const messages = {
    rotate: "The previous code will stop working. Current members will stay on the board.",
    delete: "This removes the board for everyone. Each member keeps their usage history.",
    leave: "You’ll need a valid invite code to rejoin. Your usage history will stay intact.",
    remove: "This will also reset the invite code so the old one can’t be used to rejoin.",
  };
  const confirm = remove
    ? ({ action: "remove", login: remove } as const)
    : panel === "leave" || panel === "delete" || panel === "rotate"
      ? ({ action: panel } as const)
      : null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <Dialog.Content
        title={titles[current]}
        description={
          form
            ? create
              ? "Only members can see the standings. You’ll get a code to share after creating the board."
              : "Enter the code from the board owner. Members will see your usage for the selected period, including days before you joined."
            : board?.name
        }
      >
        {form ? (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              submit.mutate(create ? "create" : "join");
            }}
          >
            <label className="block space-y-2">
              <span className="font-medium">{create ? "Board name" : "Invite code"}</span>
              <Input
                value={input}
                required
                autoComplete="off"
                maxLength={create ? 48 : 64}
                placeholder={create ? "e.g. Weekend builders" : "XXXXXX-XXXXXX-XXXXXX-XXXXXX"}
                className={create ? "" : "font-mono"}
                onChange={(e) => setInput(e.target.value)}
              />
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={busy || !input.trim()}>
                {create ? "Create board" : "Join board"}
              </Button>
            </div>
          </form>
        ) : unavailable || !board ? (
          <ErrorText>
            This board is unavailable. Close this dialog and refresh your boards.
          </ErrorText>
        ) : !data ? (
          <p role="status">Loading board…</p>
        ) : confirm ? (
          <div className="space-y-4">
            {remove && (
              <p>
                Remove <strong>@{remove}</strong> from this leaderboard?
              </p>
            )}
            <p>{messages[confirm.action]}</p>
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => (remove ? setRemove(undefined) : close())}
              >
                Cancel
              </Button>
              <Button size="sm" disabled={busy} onClick={() => submit.mutate(confirm)}>
                {titles[confirm.action].slice(0, -1)}
              </Button>
            </div>
          </div>
        ) : panel === "invite" ? (
          code ? (
            <div className="space-y-4">
              <p>
                Send this code to your group. Anyone with it can join from{" "}
                <strong>Private boards → Join with code</strong>.
              </p>
              <div className="flex flex-wrap items-center justify-between gap-3 border border-border bg-muted/40 p-3">
                <code className="select-all wrap-anywhere text-sm">{code}</code>
                <Button size="sm" onClick={async () => setManual(!(await copy(code, code)))}>
                  {copiedKey === code ? (
                    <>
                      <Check className="size-4" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="size-4" />
                      Copy code
                    </>
                  )}
                </Button>
              </div>
              {manual && <p role="status">Select the code above to copy it manually.</p>}
              <Button variant="ghost" onClick={() => setPanel("rotate")}>
                <ArrowsClockwise className="size-4" />
                Reset invite code
              </Button>
            </div>
          ) : (
            <ErrorText>Only the board owner can share an invite code.</ErrorText>
          )
        ) : (
          <div>
            <ul>
              {data?.entries.map(({ user }) => (
                <li
                  key={user.login}
                  className="flex items-center gap-2 border-b border-border py-2"
                >
                  <Avatar src={user.avatarUrl} size="sm" />
                  <span className="grow truncate">{user.login}</span>
                  {user.login === board?.owner ? (
                    <span className="text-muted-foreground">Owner</span>
                  ) : (
                    <Button
                      variant="ghost"
                      aria-label={"Remove " + user.login}
                      onClick={() => setRemove(user.login)}
                    >
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <Button className="mt-5" variant="destructive" onClick={() => setPanel("delete")}>
              Delete board
            </Button>
          </div>
        )}
        {submit.isError && (
          <ErrorText className="mt-3">
            {errorMessage(submit.error, "Couldn’t update this board. Try again.")}
          </ErrorText>
        )}
      </Dialog.Content>
    </Dialog>
  );
}
export { BoardDialog };
export type { Panel };
