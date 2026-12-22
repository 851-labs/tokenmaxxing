import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { Gear, LockSimple, SignOut, Star, User } from "@phosphor-icons/react/ssr";

import { signOut } from "../lib/api";
import { DEFAULT_FAVICON_URL } from "../lib/favicon";
import { meQueryOptions } from "../lib/queries";
import { GITHUB_URL } from "../lib/site";
import { Avatar } from "./ui/avatar";
import { buttonClassName } from "./ui/button";
import { Menu } from "./ui/menu";

function Nav() {
  return (
    <header
      className="sticky top-0 z-50 border-b border-border bg-background/80 backdrop-blur"
      data-sticky-chrome=""
    >
      {/* Phones drop the centered links, so the actions get their natural
          width instead of an equal share that would wrap "Log in". */}
      <div className="mx-4 grid h-14 max-w-5xl grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-x border-border px-4 max-[360px]:gap-x-2 max-[360px]:px-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:gap-x-0 lg:mx-auto">
        <Link
          className="flex min-w-0 items-center gap-2 text-sm font-semibold max-[360px]:gap-1"
          to="/"
        >
          <img
            alt=""
            className="size-7 shrink-0 max-[360px]:size-6"
            height={28}
            src={DEFAULT_FAVICON_URL}
            width={28}
          />
          <span className="truncate">tokenmaxxing.sh</span>
        </Link>
        <nav
          className="hidden items-baseline gap-6 justify-self-center sm:flex"
          aria-label="Primary"
        >
          {/* The home anchors are current only when their hash is in the URL. */}
          <Link
            activeOptions={{ includeHash: true }}
            activeProps={{ className: "text-foreground" }}
            className="text-sm text-muted-foreground transition-colors hover:text-foreground"
            hash="leaderboard"
            to="/"
          >
            Leaderboard
          </Link>
          <Link
            activeProps={{ className: "text-foreground" }}
            className="text-sm text-muted-foreground transition-colors hover:text-foreground"
            to="/stats"
          >
            Stats
          </Link>
          <Link
            activeOptions={{ includeHash: true }}
            activeProps={{ className: "text-foreground" }}
            className="text-sm text-muted-foreground transition-colors hover:text-foreground"
            hash="faq"
            to="/"
          >
            FAQ
          </Link>
        </nav>
        <div className="col-start-2 justify-self-end sm:col-start-3">
          <UserMenu />
        </div>
      </div>
    </header>
  );
}

function UserMenu() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions);
  const signout = useMutation({
    mutationFn: signOut,
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      await router.invalidate();
    },
  });

  if (me.isPending) {
    return (
      <div className="flex items-center gap-2">
        <GithubStarLink />
        <Avatar size="md" src={null} />
      </div>
    );
  }

  const user = me.data?.user;
  if (user === undefined) {
    return (
      <div className="flex items-center gap-2">
        <GithubStarLink />
        <Link className={buttonClassName({ variant: "primary", size: "sm" })} to="/login">
          Log in
        </Link>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <GithubStarLink />
      <Menu>
        <Menu.Trigger className="flex">
          <Avatar alt={user.login} size="md" src={user.avatarUrl} />
        </Menu.Trigger>
        <Menu.Content>
          <Menu.Item icon={<User />} render={<Link params={{ user: user.login }} to="/$user" />}>
            Profile
          </Menu.Item>
          <Menu.Item icon={<LockSimple />} render={<Link to="/leaderboard/private" />}>
            Private leaderboards
          </Menu.Item>
          <Menu.Item icon={<Gear />} render={<Link to="/settings" />}>
            Settings
          </Menu.Item>
          <Menu.Separator />
          <Menu.Item
            className="text-red-500 data-highlighted:bg-red-500/10 data-highlighted:text-red-500"
            icon={<SignOut />}
            onClick={() => signout.mutate()}
          >
            Sign out
          </Menu.Item>
        </Menu.Content>
      </Menu>
    </div>
  );
}

function GithubStarLink() {
  return (
    <a
      className={buttonClassName({ variant: "outline", size: "sm" })}
      href={GITHUB_URL}
      rel="noreferrer"
      target="_blank"
    >
      <Star className="size-4" weight="bold" />
      {/* Icon-only on the narrowest phones, so the wordmark never truncates. */}
      <span className="max-[384px]:sr-only">Star</span>
    </a>
  );
}

export { Nav };
