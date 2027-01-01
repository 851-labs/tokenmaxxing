// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/react-query";
import { isNotFound, isRedirect } from "@tanstack/react-router";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { LOGIN_REDIRECT_CACHE_CONTROL } from "../lib/login-redirect";
import { queryKeys } from "../lib/queries";
import { INDEXABLE_ROBOTS, NOINDEX_ROBOTS } from "../lib/seo";
import { DEFAULT_USAGE_RANGE } from "../lib/usage-ranges";
import {
  loadProfile,
  ProfileGithubLink,
  profileHead,
  ProfileShareMenu,
  sharedProfileUrl,
} from "./$user/route";

/**
 * The profile loader over the real derived API client, with the network
 * replaced by `respond` (keyed by request path). The client resolves
 * `globalThis.fetch` once, so the stub stays installed for the whole file and
 * delegates to the current test's `respond`. happy-dom selects the client
 * build (no SSR cookie to forward).
 */

type Respond = (path: string, search: string) => Response | Promise<Response>;

const profileBody = {
  stats: {
    activeDays: 0,
    avgSpendPerActiveDay: 0,
    currentStreakDays: 0,
    deviceCount: 0,
    firstDate: null,
    lastDate: null,
    leaderboardRank: null,
    longestStreakDays: 0,
    peakDay: null,
    sessionCount: 0,
    sources: [],
    spendUsd: 0,
    topModel: null,
    totalTokens: 0,
  },
  user: { avatarUrl: null, githubLogin: "martinxjonsson", login: "martinxjonsson", name: null },
};

const dailyBody = { days: [], range: { firstDate: "2026-01-01", lastDate: "2026-09-22" } };

let respond: Respond;

beforeAll(() => {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return respond(decodeURIComponent(url.pathname), url.search);
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function userNotFound(login: string): Response {
  return json({ _tag: "UserNotFound", login, message: "User not found." }, 404);
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }

  throw new Error("expected the loader to throw");
}

describe("profile head", () => {
  const synced = {
    ...profileBody,
    stats: {
      ...profileBody.stats,
      activeDays: 12,
      firstDate: "2026-09-01",
      lastDate: "2026-09-22",
      spendUsd: 340,
      totalTokens: 2_500_000,
    },
  };

  function tags(head: ReturnType<typeof profileHead>) {
    const meta = head.meta as Record<string, string>[];

    return {
      canonical: head.links.find((link) => link.rel === "canonical")?.href,
      ogUrl: meta.find((entry) => entry.property === "og:url")?.content,
      robots: meta.filter((entry) => entry.name === "robots").map((entry) => entry.content),
      title: meta.find((entry) => "title" in entry)?.title,
    };
  }

  it("makes the bare profile URL canonical, whatever filters the view carries", () => {
    // The head is built from the profile alone: `?agent=` and `?range=` never reach it.
    expect(tags(profileHead(synced))).toEqual({
      canonical: "https://tokenmaxxing.sh/martinxjonsson",
      ogUrl: "https://tokenmaxxing.sh/martinxjonsson",
      robots: [INDEXABLE_ROBOTS],
      title: "martinxjonsson on tokenmaxxing.sh",
    });
  });

  it("keeps a profile with no usage out of search results", () => {
    const head = tags(profileHead(profileBody));

    expect(head.robots).toEqual([NOINDEX_ROBOTS]);
    // A noindex page names no canonical: the two would disagree.
    expect(head.canonical).toBeUndefined();
    expect(head.ogUrl).toBe("https://tokenmaxxing.sh/martinxjonsson");
  });

  it("describes the profile in structured data that parses", () => {
    const [page, breadcrumbs] = profileHead(synced).scripts.map(
      (script) => JSON.parse(script.children) as Record<string, unknown>,
    );

    expect(page).toMatchObject({
      "@type": "ProfilePage",
      about: { "@type": "Dataset" },
      mainEntity: { "@type": "Person", name: "martinxjonsson" },
      url: "https://tokenmaxxing.sh/martinxjonsson",
    });
    expect(breadcrumbs).toMatchObject({ "@type": "BreadcrumbList" });
  });
});

describe("profile loader", () => {
  it("loads the summary and daily rows for a canonical login", async () => {
    respond = (path) => (path.endsWith("/daily") ? json(dailyBody) : json(profileBody));
    const queryClient = new QueryClient();

    const data = await loadProfile(queryClient, "martinxjonsson");

    expect(data.profile.user.login).toBe("martinxjonsson");
    expect(queryClient.getQueryData(queryKeys.profileDaily("martinxjonsson"))).toEqual(dailyBody);
  });

  it("maps a tagged UserNotFound to not-found and drops the settled daily read", async () => {
    respond = () => userNotFound("ghost");
    const queryClient = new QueryClient();

    expect(isNotFound(await rejection(loadProfile(queryClient, "ghost")))).toBe(true);
    // Left in the cache it would be dehydrated and reject on the client.
    expect(queryClient.getQueryState(queryKeys.profileDaily("ghost"))).toBeUndefined();
  });

  it("maps the router's RouteNotFound 404 (over-long login) to not-found", async () => {
    respond = () => json({ _tag: "RouteNotFound", message: "No such endpoint." }, 404);

    expect(isNotFound(await rejection(loadProfile(new QueryClient(), "a".repeat(101))))).toBe(true);
  });

  it("waits for the daily read to settle before answering a 404", async () => {
    let settleDaily!: () => void;
    const dailySettled = new Promise<void>((resolve) => {
      settleDaily = resolve;
    });
    const requested: string[] = [];
    respond = async (path) => {
      requested.push(path);
      if (path.endsWith("/daily")) {
        await dailySettled;
      }
      return userNotFound("ghost");
    };
    let answered = false;

    const loading = rejection(loadProfile(new QueryClient(), "ghost")).then((error) => {
      answered = true;
      return error;
    });
    await vi.waitFor(() => expect(requested).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(answered).toBe(false);

    settleDaily();
    expect(isNotFound(await loading)).toBe(true);
  });

  it("redirects a differently-cased login to the canonical profile URL", async () => {
    respond = (path) => (path.endsWith("/daily") ? json(dailyBody) : json(profileBody));

    const error = await rejection(loadProfile(new QueryClient(), "MartinXJonsson"));

    expect(isRedirect(error)).toBe(true);
    expect(isRedirect(error) && error.options).toMatchObject({
      params: { user: "martinxjonsson" },
      statusCode: 301,
      to: "/$user",
    });
  });

  it("keeps the filters across the canonical-login redirect", async () => {
    respond = (path) => (path.endsWith("/daily") ? json(dailyBody) : json(profileBody));

    const error = await rejection(
      loadProfile(new QueryClient(), "MartinXJonsson", { agent: "opencode", range: "6m" }),
    );

    expect(isRedirect(error) && error.options).toMatchObject({
      params: { user: "martinxjonsson" },
      search: { agent: "opencode", range: "6m" },
      statusCode: 301,
    });
  });

  it.each([
    ["2026-12-31", "2026-01-01"],
    ["2027-01-01", "2026-07-04"],
  ])("loads every filter in one daily request on %s", async (today, since) => {
    const requested: string[] = [];
    respond = (path, search) => {
      if (path.endsWith("/daily")) {
        requested.push(search);
        return json(dailyBody);
      }
      return json(profileBody);
    };

    vi.setSystemTime(new Date(`${today}T00:22:00Z`));
    try {
      await loadProfile(new QueryClient(), "martinxjonsson", { agent: "opencode", range: "2w" });
    } finally {
      vi.useRealTimers();
    }

    // Even the shortest filter needs the full history for switching in the browser.
    expect(requested).toEqual([`?groupBy=sourceModel&since=${since}`]);
  });

  it("redirects an old login (a renamed user) to the current profile URL", async () => {
    respond = (path) => (path.endsWith("/daily") ? json(dailyBody) : json(profileBody));

    const error = await rejection(loadProfile(new QueryClient(), "martin-old"));

    expect(isRedirect(error)).toBe(true);
    expect(isRedirect(error) && error.options).toMatchObject({
      params: { user: "martinxjonsson" },
      statusCode: 301,
      to: "/$user",
    });
    // Revalidated on every use: the user may take the old login back.
    expect(isRedirect(error) && error.headers.get("cache-control")).toBe("no-cache");
    expect(LOGIN_REDIRECT_CACHE_CONTROL).toBe("no-cache");
  });

  it("rethrows other failures for the error boundary", async () => {
    respond = () => json({ _tag: "InternalServerError", message: "Something went wrong." }, 500);

    const error = await rejection(loadProfile(new QueryClient(), "martinxjonsson"));

    expect(isNotFound(error)).toBe(false);
    expect(isRedirect(error)).toBe(false);
  });
});

describe("profile GitHub link", () => {
  function render(githubLogin: string | null): HTMLElement {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(createElement(ProfileGithubLink, { githubLogin }));

    return container;
  }

  it("opens the stored GitHub account in a new tab, named for screen readers", () => {
    // The profile login can be "bob-2" while the GitHub account is "Bob".
    const link = render("Bob").querySelector("a");

    expect(link?.getAttribute("href")).toBe("https://github.com/Bob");
    expect(link?.getAttribute("aria-label")).toBe("Bob on GitHub");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    // Icon only: the accessible name is the label, the logo is decorative.
    expect(link?.textContent).toBe("");
    expect(link?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    // The solid GitHub mark, in the button's text colour.
    expect(link?.querySelector("svg")?.getAttribute("fill")).toBe("currentColor");
  });

  it("renders nothing for a profile without a GitHub account", () => {
    expect(render(null).innerHTML).toBe("");
  });
});

describe("profile share menu", () => {
  const writeText = vi.fn(async (_text: string) => {});
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    if (clipboard === undefined) {
      Reflect.deleteProperty(navigator, "clipboard");
    } else {
      Object.defineProperty(navigator, "clipboard", clipboard);
    }
  });

  async function render(props: { ownProfile?: boolean; url?: string } = {}) {
    await act(async () =>
      root.render(
        createElement(ProfileShareMenu, {
          login: "bob-2",
          ownProfile: props.ownProfile ?? false,
          url: props.url ?? "https://tokenmaxxing.sh/bob-2",
        }),
      ),
    );
    const trigger = container.querySelector("button");
    if (trigger === null) {
      throw new Error("No share button");
    }
    return trigger;
  }

  /** Opens the menu and picks the item with this label. */
  async function pick(trigger: HTMLButtonElement, label: string) {
    await act(async () => trigger.click());
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map((item) => item.textContent)).toEqual(["Copy link", "Embed"]);
    await act(async () => items.find((item) => item.textContent === label)?.click());
  }

  it("is one button that opens a menu, and copies nothing by itself", async () => {
    const trigger = await render();

    // The label stays in the DOM: narrow screens hide it visually, so the
    // name and the text are there for every width.
    expect(trigger.getAttribute("aria-label")).toBe("Share profile");
    expect(trigger.textContent).toBe("Share");
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.querySelectorAll("svg")).toHaveLength(1);
    expect(document.querySelector('[role="menuitem"]')).toBeNull();

    await act(async () => trigger.click());

    expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies the link from the menu and confirms it in the name, the label and the icon", async () => {
    const trigger = await render();
    await pick(trigger, "Copy link");

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith("https://tokenmaxxing.sh/bob-2");
    expect(trigger.getAttribute("aria-label")).toBe("Profile link copied");
    expect(trigger.textContent).toBe("Copied");
    // The check that stands in for the label on narrow screens, beside the
    // link icon that wide screens keep.
    expect(trigger.querySelectorAll("svg")).toHaveLength(2);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("copies the view on screen: the agent and range filters ride along", async () => {
    const url = sharedProfileUrl("https://tokenmaxxing.sh/bob-2", "codex", "1m");
    expect(url).toBe("https://tokenmaxxing.sh/bob-2?agent=codex&range=1m");
    // The default range and no agent are the bare profile URL.
    expect(sharedProfileUrl("https://tokenmaxxing.sh/bob-2", undefined, DEFAULT_USAGE_RANGE)).toBe(
      "https://tokenmaxxing.sh/bob-2",
    );

    const trigger = await render({ url });
    await pick(trigger, "Copy link");

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(url);
  });

  it("opens the README card dialog for the profile, for any visitor", async () => {
    const trigger = await render();
    await pick(trigger, "Embed");

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector("h2")?.textContent).toBe("Embed stats");
    expect(dialog?.textContent).toContain(
      "Copy the snippet into a GitHub README to show bob-2's stats.",
    );
    expect(dialog?.querySelector("code")?.textContent).toContain(
      "(https://tokenmaxxing.sh/card/bob-2.svg)](https://tokenmaxxing.sh/bob-2)",
    );
    // Nothing was copied, and the trigger does not claim it was.
    expect(writeText).not.toHaveBeenCalled();
    expect(trigger.getAttribute("aria-label")).toBe("Share profile");
  });

  it("words the dialog in the second person on the viewer's own profile", async () => {
    const trigger = await render({ ownProfile: true });
    await pick(trigger, "Embed");

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(
      "Copy the snippet into your GitHub README to show your stats.",
    );
    expect(dialog?.textContent).not.toContain("bob-2's stats");
  });
});
