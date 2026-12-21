import * as Http from "alchemy/Http";
import { Cause, Context, Effect, Layer, Scope } from "effect";
import * as FileSystem from "effect/FileSystem";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { MIN_USAGE_DATE_KEY, UserNotFound, utcDayKey } from "@tokenmaxxing/api-contract";

import { AdminService } from "../admin/service";
import { SESSION_COOKIE } from "../auth/cookies";
import { sha256Hex } from "../auth/crypto";
import { AuthService } from "../auth/service";
import { CliLoginService } from "../clilogin/service";
import { AppConfig, type AppConfigShape } from "../config";
import { BoardService } from "../leaderboard/private";
import { LeaderboardService } from "../leaderboard/service";
import { OAuthProviders } from "../oauth/registry";
import { latestUsageDateKey, shiftDayKey } from "../date-keys";
import { ProfilesService } from "../profiles/service";
import { RATE_LIMIT_RULES, RateLimiter, unlimitedRateLimiter } from "../ratelimit/service";
import { ServicesLive } from "../services";
import { StatsService } from "../stats/service";
import { makeTestApp, TEST_CORS_ORIGIN, type TestApp } from "../testing/http";
import { makeFakeRateLimiter } from "../testing/rate-limiter";
import { seedSession, seedUsage, seedUser } from "../testing/seed";
import { makeTestDatabase, type TestDatabase } from "../testing/sqlite-d1";
import { TokensService } from "../tokens/service";
import { RawUsageObjectStore } from "../usage/raw-store";
import { UsageService } from "../usage/service";
import { makeApiFetch, makeApiHttpEffect } from "./layer";

const config: AppConfigShape = {
  adminEmails: [],
  apiWorkerName: "tokenmaxxing-api",
  github: { clientId: "github-id", clientSecret: "github-secret" },
  google: { clientId: "google-id", clientSecret: "google-secret" },
  productName: "Tokenmaxxing",
};

describe("api router construction", () => {
  it("builds the layer graph once and reuses it across requests", async () => {
    const harness = makeHarness();
    const fetch = await buildFetch(harness.services);

    expect(harness.builds()).toBe(1);

    for (let index = 0; index < 3; index += 1) {
      const response = await serve(fetch, apiRequest("/health"));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        ok: true,
        product: "Tokenmaxxing",
        service: "tokenmaxxing-api",
      });
    }

    expect(harness.builds()).toBe(1);
  });

  it("documents the regression: an Effect-valued fetch rebuilds per request", async () => {
    const harness = makeHarness();
    // The previous worker wiring: alchemy re-runs this outer Effect per hit.
    const fetch = makeApiHttpEffect(harness.services).pipe(
      Effect.provide(FileSystem.layerNoop({})),
    );

    for (let index = 0; index < 3; index += 1) {
      await serve(fetch, apiRequest("/health"));
    }

    expect(harness.builds()).toBe(3);
  });
});

describe("api cache headers", () => {
  it("marks viewer-independent public reads as shared-cacheable", async () => {
    const fetch = await buildFetch(makeHarness().services);

    const leaderboard = await serve(fetch, apiRequest("/leaderboard"));
    const identity = await serve(fetch, apiRequest("/profiles/visible/identity"));
    // Never per-viewer, so shareable even when the request carries a session.
    const index = await serve(
      fetch,
      apiRequest("/profiles", { cookie: `${SESSION_COOKIE}=session-token` }),
    );

    expect(index.status).toBe(200);
    expect(index.headers.get("cache-control")).toBe(
      "public, s-maxage=60, stale-while-revalidate=300",
    );
    expect(leaderboard.status).toBe(200);
    expect(leaderboard.headers.get("cache-control")).toBe(
      "public, s-maxage=60, stale-while-revalidate=300",
    );
    expect(identity.status).toBe(200);
    expect(identity.headers.get("cache-control")).toBe(
      "public, s-maxage=60, stale-while-revalidate=300",
    );
  });

  it("never marks failures or credentialed profile reads as shareable", async () => {
    const fetch = await buildFetch(makeHarness().services);

    const missing = await serve(fetch, apiRequest("/profiles/missing/identity"));
    const anonymous = await serve(fetch, apiRequest("/profiles/visible/daily"));
    const signedIn = await serve(
      fetch,
      apiRequest("/profiles/visible/daily", { cookie: `${SESSION_COOKIE}=session-token` }),
    );
    // Carries the viewer's rank, so it is per-viewer too.
    const signedInLeaderboard = await serve(
      fetch,
      apiRequest("/leaderboard", { cookie: `${SESSION_COOKIE}=session-token` }),
    );
    const health = await serve(fetch, apiRequest("/health"));

    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBeNull();
    expect(anonymous.headers.get("cache-control")).toBe(
      "public, s-maxage=60, stale-while-revalidate=300",
    );
    expect(signedIn.status).toBe(200);
    expect(signedIn.headers.get("cache-control")).toBe("private, no-store");
    expect(signedInLeaderboard.status).toBe(200);
    expect(signedInLeaderboard.headers.get("cache-control")).toBe("private, no-store");
    expect(health.headers.get("cache-control")).toBeNull();
  });
});

describe("api error responses through the worker bridge", () => {
  it("lets browsers read error envelopes (CORS applies to them too)", async () => {
    // CORS headers ride on a pre-response handler, which only the web
    // handler applies, so this goes through `serve`, not makeTestApp.
    const fetch = await buildFetch(makeHarness().services);

    for (const [path, status] of [
      ["/leaderboard?metric=bogus", 400],
      ["/profiles/missing/identity", 404],
      ["/nope", 404],
      ["/me", 401],
    ] as const) {
      const response = await serve(
        fetch,
        apiRequest(path, { origin: "https://tokenmaxxing.sh", "x-request-id": "req-err" }),
      );

      expect({ path, status: response.status }).toEqual({ path, status });
      expect(response.headers.get("access-control-allow-origin")).toBe("https://tokenmaxxing.sh");
      expect(response.headers.get("x-request-id")).toBe("req-err");
      expect(await response.json()).toMatchObject({ _tag: expect.any(String) });
    }

    const tooLarge = await serve(
      fetch,
      new Request("https://api.tokenmaxxing.sh/cli/login/start", {
        body: "{}",
        headers: {
          "content-length": String(64 * 1024 + 1),
          "content-type": "application/json",
          host: "api.tokenmaxxing.sh",
          origin: "https://tokenmaxxing.sh",
          "x-request-id": "req-err",
        },
        method: "POST",
      }),
    );

    expect(tooLarge.status).toBe(413);
    expect(tooLarge.headers.get("access-control-allow-origin")).toBe("https://tokenmaxxing.sh");
    expect(tooLarge.headers.get("x-request-id")).toBe("req-err");
    expect(await tooLarge.json()).toMatchObject({ _tag: "PayloadTooLarge" });
  });

  it("scopes CORS on actual responses to the serving deployment", async () => {
    const fetch = await buildFetch(makeHarness().services);
    const devWww = "http://tokenmaxxing.localhost:3002";
    const request = (host: string) =>
      serve(fetch, new Request(`https://${host}/health`, { headers: { host, origin: devWww } }));

    const granted = await request("api.tokenmaxxing.localhost:8788");
    const refused = await request("api.tokenmaxxing.sh");

    expect(granted.status).toBe(200);
    expect(granted.headers.get("access-control-allow-origin")).toBe(devWww);
    expect(granted.headers.get("access-control-allow-credentials")).toBe("true");
    expect(refused.status).toBe(200);
    expect(refused.headers.get("access-control-allow-origin")).toBeNull();
    expect(refused.headers.get("vary")).toContain("Origin");
  });
});

async function expectEnvelope(response: Response, status: number, tag: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(response.headers.get("x-request-id")).toEqual(expect.any(String));
  const body = (await response.json()) as { _tag: string; message: string };
  expect(body).toEqual({ _tag: tag, message: expect.any(String) });
  return body;
}

describe("API HTTP responses", () => {
  let app: TestApp | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  describe("CORS", () => {
    it("allows the trace-context and auth headers the web client sends", async () => {
      app = await makeTestApp();
      const requestedHeaders = [
        "authorization",
        "b3",
        "content-type",
        "traceparent",
        "tracestate",
        "x-request-id",
      ];

      const response = await app.fetch(
        new Request("https://api.tokenmaxxing.sh/me", {
          headers: {
            "access-control-request-headers": requestedHeaders.join(","),
            "access-control-request-method": "GET",
            origin: TEST_CORS_ORIGIN,
          },
          method: "OPTIONS",
        }),
      );

      expect(response.status).toBeLessThan(300);
      expect(response.headers.get("access-control-allow-origin")).toBe(TEST_CORS_ORIGIN);
      expect(response.headers.get("access-control-allow-credentials")).toBe("true");
      const allowedHeaders = (response.headers.get("access-control-allow-headers") ?? "")
        .split(",")
        .map((header) => header.trim().toLowerCase());
      expect(allowedHeaders).toEqual(expect.arrayContaining(requestedHeaders)); // Browsers cache the preflight rather than repeating it per request.
      expect(response.headers.get("access-control-max-age")).toBe("7200");
    });

    const PROD_HOST = "api.tokenmaxxing.sh";
    const DEV_HOST = "api.tokenmaxxing.localhost:8788";
    const PROD_WWW = "https://tokenmaxxing.sh";
    const DEV_WWW = "http://tokenmaxxing.localhost:3002";

    function preflight(host: string, origin: string) {
      return new Request(`https://${host}/me`, {
        headers: { "access-control-request-method": "GET", host, origin },
        method: "OPTIONS",
      });
    }

    it.each([
      ["prod", PROD_HOST, PROD_WWW],
      ["dev", DEV_HOST, DEV_WWW],
      // The local dev provider proxies with a rewritten loopback Host.
      ["proxied dev", "127.0.0.1:8788", DEV_WWW],
    ])("grants the %s deployment's own www", async (_deployment, host, origin) => {
      app = await makeTestApp();

      const response = await app.fetch(preflight(host, origin));

      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe(origin);
      expect(response.headers.get("access-control-allow-credentials")).toBe("true");
      expect(response.headers.get("access-control-max-age")).toBe("7200");
    });

    it.each([
      ["local dev www on the prod host", PROD_HOST, DEV_WWW],
      ["prod www on the dev host", DEV_HOST, PROD_WWW],
      ["another origin on the prod host", PROD_HOST, "https://evil.example"],
      ["another origin on the dev host", DEV_HOST, "https://evil.example"],
      ["a look-alike subdomain", PROD_HOST, "https://tokenmaxxing.sh.evil.example"],
      ["an opaque origin", PROD_HOST, "null"],
    ])("does not grant %s", async (_from, host, origin) => {
      app = await makeTestApp();

      const response = await app.fetch(preflight(host, origin));

      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    });
  });

  describe("error envelope", () => {
    /** Every non-2xx answer: a JSON `{ _tag, message }` body with a request id. */
    function post(path: string, body: string | null, contentType = "application/json") {
      return new Request(`https://api.tokenmaxxing.sh${path}`, {
        body,
        headers: body === null ? {} : { "content-type": contentType },
        method: "POST",
      });
    }

    it("answers an unexpected defect with an opaque 500 and logs it", async () => {
      const defect = new Error("D1 exploded: secret-table");
      app = await makeTestApp({ stats: { getStats: () => Effect.die(defect) } });

      const response = await app.fetch(new Request("https://api.tokenmaxxing.sh/stats"));

      const body = await expectEnvelope(response, 500, "InternalServerError");
      expect(JSON.stringify(body)).not.toContain("secret-table");
      expect(app.logs.entries).toEqual([
        expect.objectContaining({ level: "Error", message: "request died" }),
      ]);
      expect(Cause.squash(app.logs.entries[0]!.cause)).toBe(defect);
    });

    it("answers a response the contract cannot encode with a 500, not a 400", async () => {
      app = await makeTestApp({
        stats: { getStats: () => Effect.succeed({ bogus: true } as never) },
      });

      const response = await app.fetch(new Request("https://api.tokenmaxxing.sh/stats"));

      await expectEnvelope(response, 500, "InternalServerError");
      expect(app.logs.entries).toEqual([
        expect.objectContaining({ level: "Error", message: "request died" }),
      ]);
    });

    it("answers a fault in a raw route with the same 500", async () => {
      // makeTestApp's OAuth registry is an unstubbed Proxy: the route dies.
      app = await makeTestApp();

      const response = await app.fetch(
        new Request("https://api.tokenmaxxing.sh/auth/github/start"),
      );

      await expectEnvelope(response, 500, "InternalServerError");
      expect(app.logs.entries).toEqual([
        expect.objectContaining({ level: "Error", message: "request died" }),
      ]);
    });

    it.each([
      ["/leaderboard?metric=bogus", "Invalid query parameter `metric`."],
      ["/leaderboard?window=forever", "Invalid query parameter `window`."],
      ["/leaderboard?offset=-1", "Invalid query parameter `offset`."],
      ["/leaderboard?offset=1.5", "Invalid query parameter `offset`."],
      ["/leaderboard?offset=next", "Invalid query parameter `offset`."],
      ["/profiles/alex/daily?since=2026-02-30", "Invalid query parameter `since`."],
      ["/profiles/alex/daily?until=tomorrow", "Invalid query parameter `until`."],
    ])("answers GET %s with a 400 naming the field", async (path, message) => {
      app = await makeTestApp();

      const response = await app.fetch(new Request(`https://api.tokenmaxxing.sh${path}`));

      expect(await expectEnvelope(response, 400, "BadRequest")).toEqual({
        _tag: "BadRequest",
        message,
      });
      expect(app.logs.entries).toEqual([]);
    });

    it.each([
      ["malformed JSON", "{", "Invalid request body."],
      ["an empty body", "", "Invalid request body."],
      ["null", "null", "Invalid request body."],
      ["an array", "[]", "Invalid request body."],
      ["a wrongly typed field", '{"deviceName":1,"flow":"device_code"}', expect.any(String)],
    ])("answers a CLI login start with %s with a 400", async (_name, body, message) => {
      app = await makeTestApp();

      const response = await app.fetch(post("/cli/login/start", body));

      expect(await expectEnvelope(response, 400, "BadRequest")).toEqual({
        _tag: "BadRequest",
        message,
      });
      expect(app.logs.entries).toEqual([]);
    });

    it("answers undeclared properties (the strict CLI re-decode) with a 400", async () => {
      app = await makeTestApp();

      const response = await app.fetch(
        post("/cli/login/poll", JSON.stringify({ deviceCode: "code", extra: true })),
      );

      const body = await expectEnvelope(response, 400, "BadRequest");
      expect(body.message).toMatch(/^Invalid request body/);
      expect(app.logs.entries).toEqual([]);
    });

    it("answers a non-JSON content-type with a 415", async () => {
      app = await makeTestApp();

      const response = await app.fetch(post("/cli/login/poll", "deviceCode=code", "text/plain"));

      await expectEnvelope(response, 415, "UnsupportedMediaType");
    });

    it("answers an unknown path with a 404", async () => {
      app = await makeTestApp();

      const response = await app.fetch(new Request("https://api.tokenmaxxing.sh/nope"));

      await expectEnvelope(response, 404, "RouteNotFound");
      expect(response.headers.get("allow")).toBeNull();
    });

    it("answers a path rejected for an over-long param with a 404, not a 405", async () => {
      app = await makeTestApp();

      // The router caps params at 100 chars; GET is still the right method.
      const response = await app.fetch(
        new Request(`https://api.tokenmaxxing.sh/profiles/${"a".repeat(101)}`),
      );

      await expectEnvelope(response, 404, "RouteNotFound");
      expect(response.headers.get("allow")).toBeNull();
    });

    it.each([
      ["GET", "/cli/login/poll", "POST"],
      ["DELETE", "/health", "GET, HEAD"],
      ["POST", "/profiles/alex", "GET, HEAD"],
      ["GET", "/auth/signout", "POST"],
      ["POST", "/auth/github/start", "GET, HEAD"],
      ["PUT", "/openapi.json", "GET, HEAD"],
    ])("answers %s %s with a 405 listing the allowed methods", async (method, path, allow) => {
      app = await makeTestApp();

      const response = await app.fetch(
        new Request(`https://api.tokenmaxxing.sh${path}`, { method }),
      );

      await expectEnvelope(response, 405, "MethodNotAllowed");
      expect(response.headers.get("allow")).toBe(allow);
    });
  });

  it("serves the anonymous profile view when the viewer lookup fails", async () => {
    const getIdentity = vi.fn((login: string, _viewerId: string | null) =>
      Effect.succeed({ avatarUrl: null, login }),
    );
    app = await makeTestApp({
      auth: { resolveSession: () => Effect.die(new Error("D1 down")) },
      profiles: { getIdentity },
    });

    const response = await app.fetch(
      new Request("https://api.tokenmaxxing.sh/profiles/alex/identity", {
        headers: { cookie: `${SESSION_COOKIE}=session-token` },
      }),
    );

    expect(response.status).toBe(200);
    expect(getIdentity).toHaveBeenCalledWith("alex", null);
    expect(app.logs.entries).toEqual([
      expect.objectContaining({
        level: "Warn",
        message: "viewer lookup failed; serving the anonymous view",
      }),
    ]);
  });

  it("echoes the caller's x-request-id", async () => {
    app = await makeTestApp();

    const response = await app.fetch(
      new Request("https://api.tokenmaxxing.sh/health", { headers: { "x-request-id": "req-1" } }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-request-id")).toBe("req-1");
  });

  it("keeps API responses out of search results, errors included", async () => {
    app = await makeTestApp();

    for (const [path, status] of [
      ["/health", 200],
      ["/nope", 404],
      ["/me", 401],
    ] as const) {
      const response = await app.fetch(new Request(`https://api.tokenmaxxing.sh${path}`));

      expect({ path, status: response.status }).toEqual({ path, status });
      expect(response.headers.get("x-robots-tag")).toBe("noindex");
    }
  });

  it("replaces an oversized or odd x-request-id with a minted one", async () => {
    app = await makeTestApp();

    for (const requestId of ["r".repeat(129), "has space", "<script>", "a/b", "caf\u00e9"]) {
      const response = await app.fetch(
        new Request("https://api.tokenmaxxing.sh/health", {
          headers: { "x-request-id": requestId },
        }),
      );

      const echoed = response.headers.get("x-request-id");
      expect(echoed).not.toBe(requestId);
      expect(echoed).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  describe("request body limits", () => {
    const start = (body: string, headers: Record<string, string> = {}) =>
      new Request("https://api.tokenmaxxing.sh/cli/login/start", {
        body,
        headers: { "content-type": "application/json", ...headers },
        method: "POST",
      });

    it("rejects a declared Content-Length over the limit without reading the body", async () => {
      app = await makeTestApp();

      const response = await app.fetch(start("{}", { "content-length": String(64 * 1024 + 1) }));

      expect(await expectEnvelope(response, 413, "PayloadTooLarge")).toEqual({
        _tag: "PayloadTooLarge",
        message: "Request body exceeds the 65536-byte limit.",
      });
    });

    it("caps bodies without a Content-Length while streaming them", async () => {
      app = await makeTestApp();

      const response = await app.fetch(start(JSON.stringify({ padding: "x".repeat(64 * 1024) })));

      await expectEnvelope(response, 413, "PayloadTooLarge");
    });

    it("passes bodies within the limit through to the handler", async () => {
      app = await makeTestApp({
        cliLogin: {
          start: () =>
            Effect.succeed({
              code: "ABCD-1234",
              expiresAt: "2026-06-21T18:10:00.000Z",
              intervalSeconds: 2,
              userCode: "ABCD-1234",
              verificationUri: "https://tokenmaxxing.sh/login/cli?code=ABCD-1234",
            }),
        },
      });
      const body = JSON.stringify({
        deviceId: "7d0f3a52-5f0a-4f39-9d7c-3b8f1c2a9e11",
        deviceName: "fixture-host",
        devicePlatform: "darwin",
      });

      const headerSets: Array<Record<string, string>> = [
        {},
        { "content-length": String(body.length) },
      ];
      for (const headers of headerSets) {
        expect((await app.fetch(start(body, headers))).status).toBe(200);
      }
    });

    it("lets usage uploads through well past the default limit", async () => {
      app = await makeTestApp();
      const upload = (headers: Record<string, string>) =>
        app!.fetch(
          new Request("https://api.tokenmaxxing.sh/usage/ingest", {
            body: JSON.stringify({ padding: "x".repeat(1024 * 1024) }),
            headers: { "content-type": "application/json", ...headers },
            method: "POST",
          }),
        );

      // Past the body limit, the request reaches CLI auth (401), not a 413.
      expect((await upload({})).status).toBe(401);
      expect((await upload({ "content-length": String(16 * 1024 * 1024 + 1) })).status).toBe(413);
    });
  });
});

/**
 * Wiring smoke test: the real ServicesLive over a migrated in-memory D1,
 * served through the same build-once path the worker uses.
 */
describe("api wiring over real services", () => {
  let database: TestDatabase;
  let fetch: Effect.Effect<unknown, unknown, any>;

  beforeEach(async () => {
    database = makeTestDatabase();
    database.sqlite.exec(
      "insert into users (id, login, created_at, updated_at) values ('user_1', 'alex', 0, 0);",
    );
    fetch = await buildFetch(
      ServicesLive.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(AppConfig, config),
            Layer.succeed(RateLimiter, makeFakeRateLimiter().service),
            database.drizzleLayer,
            RawUsageObjectStore.layer({ delete: () => Effect.void, put: () => Effect.void }),
          ),
        ),
      ),
    );
  });

  afterEach(() => database.sqlite.close());

  it("keeps board rankings and invite codes scoped to their members and owners", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(new Date("2026-12-21T18:00:00Z"));
    const { sqlite } = database;
    for (const id of ["bea", "cy", "hidden"]) {
      seedUser(sqlite, { id, shadowBannedAt: id === "hidden" ? 1 : null });
    }
    for (const id of ["user_1", "bea", "cy", "hidden"]) {
      seedSession(sqlite, await Effect.runPromise(sha256Hex(id)), id);
    }
    const today = utcDayKey(new Date());
    for (const [userId, totalTokens] of [
      ["user_1", 120],
      ["cy", 500],
      ["hidden", 900],
      ["bea", 180],
    ] as const) {
      seedUsage(sqlite, {
        userId,
        deviceId: userId,
        date: today,
        totalTokens,
        costUsd: totalTokens / 10,
      });
    }
    seedUsage(sqlite, { userId: "user_1", deviceId: "second", date: today, totalTokens: 20 });
    seedUsage(sqlite, {
      userId: "user_1",
      deviceId: "first",
      date: shiftDayKey(today, -14),
      totalTokens: 300,
    });
    seedUsage(sqlite, {
      userId: "bea",
      deviceId: "other",
      date: shiftDayKey(today, 3),
      totalTokens: 4000,
    });
    const call = async (user: string, path = "", body?: unknown, expected = 200) => {
      const request = apiRequest("/me/boards" + path, {
        cookie: SESSION_COOKIE + "=" + user,
        "content-type": "application/json",
      });
      const response = await serve(
        fetch,
        body === undefined
          ? request
          : new Request(request, { method: "POST", body: JSON.stringify(body) }),
      );
      expect(response.status).toBe(expected);
      if ((body === undefined || path === "/preview") && expected === 200)
        expect(response.headers.get("cache-control")).toBe("private, no-store");
      return response.json() as Promise<{ id: string; inviteCode: string; entries: unknown[] }>;
    };
    await call("anonymous", "", undefined, 401);
    await call("user_1", "", { name: "  " }, 400);
    const { id } = await call("user_1", "", { name: " Example " });
    const view = "/" + id + "?window=2w";
    const manage = "/" + id + "/manage";
    expect(await call("cy")).toEqual([]);
    await call("cy", view, undefined, 403);
    await call("cy", "/join", { code: id }, 400);
    const { inviteCode } = await call("user_1", view);
    expect(inviteCode).toBeTruthy();
    const preview = (user: string, expected = 200) =>
      call(user, "/preview", { code: inviteCode }, expected);
    await preview("anonymous", 401);
    await preview("hidden", 400);
    expect(await preview("bea")).toEqual({ id, name: "Example", owner: "alex", member: false });
    expect(await call("bea")).toEqual([]);
    await call("bea", view, undefined, 403);
    await call("hidden", "/join", { code: inviteCode }, 400);
    await call("hidden", "", { name: "Hidden" }, 400);
    sqlite.exec("update users set shadow_banned_at = null where id = 'hidden'");
    for (const member of ["bea", "bea", "hidden"]) {
      expect(await call(member, "/join", { code: inviteCode.toLowerCase() })).toEqual({ id });
    }
    sqlite.exec("update users set shadow_banned_at = 1 where id = 'hidden'");
    expect(await preview("bea")).toEqual({ id, name: "Example", owner: "alex", member: true });
    expect(await call("hidden")).toEqual([]);
    await call("hidden", view, undefined, 403);
    sqlite.exec("update users set shadow_banned_at = 1 where id = 'user_1'");
    expect(await call("bea")).toEqual([]);
    await preview("cy", 400);
    await call("cy", "/join", { code: inviteCode }, 400);
    await call("bea", view, undefined, 403);
    sqlite.exec("update users set shadow_banned_at = null where id = 'user_1'");
    expect(await call("bea")).toEqual([{ id, name: "Example", owner: "alex" }]);
    expect(await call("bea", view)).toMatchObject({
      inviteCode: null,
      metric: "tokens",
      range: { firstDate: shiftDayKey(today, -13), lastDate: today },
      entries: [
        { user: { login: "bea" }, totalTokens: 180, spendUsd: 18 },
        { user: { login: "alex" }, totalTokens: 140, activeDays: 1 },
      ],
    });
    expect((await call("bea", "/" + id + "?window=1m")).entries[0]).toMatchObject({
      totalTokens: 440,
    });
    // The same members rank differently by spend. Zero spend with activity
    // still ranks above an account with no synced usage.
    sqlite.exec("update usage_days set cost_usd = 0 where user_id = 'bea'");
    seedUser(sqlite, { id: "absent" });
    seedSession(sqlite, await Effect.runPromise(sha256Hex("absent")), "absent");
    await call("absent", "/join", { code: inviteCode });
    expect(await call("bea", view + "&metric=spend")).toMatchObject({
      metric: "spend",
      entries: [
        { user: { login: "alex" }, spendUsd: 12 },
        { user: { login: "bea" }, activeDays: 1, spendUsd: 0 },
        { user: { login: "absent" }, activeDays: 0, spendUsd: 0 },
      ],
    });
    for (const [window, firstDate] of [
      ["1m", shiftDayKey(today, -29)],
      ["2m", shiftDayKey(today, -59)],
      ["3m", shiftDayKey(today, -89)],
      ["6m", shiftDayKey(today, -181)],
      ["ytd", "2026-01-01"],
    ]) {
      expect(await call("bea", "/" + id + "?window=" + window)).toMatchObject({
        range: { firstDate, lastDate: today },
      });
    }
    // Only a visible member can move the window. Once it shifts, the old
    // first day must drop out of every member's totals.
    const tomorrow = shiftDayKey(today, 1);
    for (const userId of ["hidden", "cy"]) {
      seedUsage(sqlite, { userId, deviceId: userId, date: tomorrow, totalTokens: 10 });
    }
    seedUsage(sqlite, {
      userId: "user_1",
      deviceId: "first",
      date: shiftDayKey(today, -13),
      totalTokens: 100,
    });
    expect((await call("bea", view)).entries[0]).toMatchObject({ totalTokens: 240 });
    seedUsage(sqlite, { userId: "bea", deviceId: "bea", date: tomorrow, totalTokens: 10 });
    expect(await call("bea", view)).toMatchObject({
      range: { firstDate: shiftDayKey(today, -12), lastDate: tomorrow },
      entries: [{ totalTokens: 190 }, { totalTokens: 140 }, { totalTokens: 0 }],
    });
    for (const command of [
      { action: "rotate" },
      { action: "delete" },
      { action: "remove", login: "alex" },
    ]) {
      await call("bea", manage, command, 403);
    }
    await call("user_1", manage, { action: "leave" }, 403);
    await call("user_1", manage, { action: "remove", login: "alex" }, 403);
    await call("user_1", manage, { action: "remove", login: "cy" }, 403);
    expect((await call("user_1", view)).inviteCode).toBe(inviteCode);
    await call("user_1", manage, { action: "remove", login: "bea" });
    await call("bea", view, undefined, 403);
    await preview("bea", 400);
    await call("bea", "/join", { code: inviteCode }, 400);
    const next = (await call("user_1", view)).inviteCode;
    await call("cy", "/join", { code: next });
    await call("user_1", manage, { action: "rotate" });
    await call("bea", "/join", { code: next }, 400);
    await call("cy", manage, { action: "leave" });
    await call("cy", view, undefined, 403);
    await call("user_1", manage, { action: "delete" });
    expect(await call("user_1")).toEqual([]);
    expect(await call("absent")).toEqual([]);
  });

  it("guards session endpoints and resolves the session cookie", async () => {
    const anonymous = await serve(fetch, apiRequest("/me"));
    expect(anonymous.status).toBe(401);

    const token = "session-token";
    database.sqlite
      .prepare("insert into sessions (id, user_id, expires_at, created_at) values (?, ?, ?, 0)")
      .run(await Effect.runPromise(sha256Hex(token)), "user_1", Date.now() + 60_000);

    const signedIn = await serve(
      fetch,
      apiRequest("/me", { cookie: `${SESSION_COOKIE}=${token}` }),
    );
    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toEqual({
      user: { avatarUrl: null, id: "user_1", login: "alex", name: null },
    });
  });

  it("serves raw OAuth routes from the provider registry", async () => {
    for (const [provider, host] of [
      ["github", "github.com"],
      ["google", "accounts.google.com"],
    ] as const) {
      const response = await serve(fetch, apiRequest(`/auth/${provider}/start?redirect=/settings`));

      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("location") ?? "");
      expect(location.host).toBe(host);
      expect(location.searchParams.get("client_id")).toBe(`${provider}-id`);
      expect(location.searchParams.get("redirect_uri")).toBe(
        `https://api.tokenmaxxing.sh/auth/${provider}/callback`,
      );
      expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    }
  });

  it("redirects OAuth callbacks whose state does not match to www login", async () => {
    const response = await serve(fetch, apiRequest("/auth/github/callback?code=c&state=s"));
    const location = new URL(response.headers.get("location") ?? "");

    expect(response.status).toBe(302);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("error")).toBe("oauth_state_mismatch");
  });

  it("finds profiles whatever the login's case", async () => {
    const response = await serve(fetch, apiRequest("/profiles/ALEX"));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ user: { login: "alex" } });
  });

  it("optionally ranks spend over the requested calendar year using visible users", async () => {
    const { sqlite } = database;
    seedUser(sqlite, { id: "higher" });
    seedUser(sqlite, { id: "lower" });
    seedUser(sqlite, { id: "hidden", shadowBannedAt: 1, shadowBannedByUserId: "admin" });
    const spend = (userId: string, date: string, costUsd: number) =>
      seedUsage(sqlite, { userId, deviceId: userId, date, costUsd, totalTokens: 1 });
    spend("user_1", "2025-01-01", 20);
    spend("user_1", "2025-12-31", 20);
    spend("higher", "2025-01-01", 50);
    spend("lower", "2024-12-31", 100);
    spend("lower", "2025-12-31", 30);
    spend("lower", "2026-01-01", 100);
    spend("hidden", "2025-04-01", 200);

    const path = "/profiles/alex/daily?groupBy=sourceModel&since=2025-01-01&until=2025-12-31";
    const response = await serve(fetch, apiRequest(`${path}&includeRank=true`));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      leaderboardRank: 2,
      range: { firstDate: "2025-01-01", lastDate: "2025-12-31" },
    });
    const chart = await serve(fetch, apiRequest(path));
    expect(await chart.json()).not.toHaveProperty("leaderboardRank");
  });

  it("clamps profile daily ranges and rejects inverted ones as 400s", async () => {
    const ceiling = latestUsageDateKey(new Date());
    const absurd = await serve(
      fetch,
      apiRequest("/profiles/alex/daily?since=0001-01-01&until=9999-12-31"),
    );
    const inverted = await serve(
      fetch,
      apiRequest("/profiles/alex/daily?since=2026-06-02&until=2026-06-01"),
    );

    expect(absurd.status).toBe(200);
    expect(await absurd.json()).toMatchObject({
      range: { firstDate: MIN_USAGE_DATE_KEY, lastDate: ceiling },
    });
    expect(inverted.status).toBe(400);
    expect(await inverted.json()).toEqual({
      _tag: "BadRequest",
      message: "Invalid date range: `since` (2026-06-02) is after `until` (2026-06-01).",
    });
  });

  it("stops CLI login floods before they reach D1", async () => {
    const login = (path: string, body: unknown) =>
      serve(
        fetch,
        new Request(`https://api.tokenmaxxing.sh${path}`, {
          body: JSON.stringify(body),
          headers: {
            "cf-connecting-ip": "203.0.113.9",
            "content-type": "application/json",
            host: "api.tokenmaxxing.sh",
          },
          method: "POST",
        }),
      );
    const start = {
      deviceId: "7d0f3a52-5f0a-4f39-9d7c-3b8f1c2a9e11",
      deviceName: "fixture-host",
      devicePlatform: "darwin",
      flow: "device_code",
    };
    const { limit: startLimit } = RATE_LIMIT_RULES.cliLoginStart;
    const { limit: pollLimit } = RATE_LIMIT_RULES.cliLoginPoll;

    for (let index = 0; index < startLimit; index += 1) {
      expect((await login("/cli/login/start", start)).status).toBe(200);
    }
    for (let index = 0; index < pollLimit; index += 1) {
      expect((await login("/cli/login/poll", { deviceCode: "unknown" })).status).toBe(404);
    }
    const queries = database.executed.length;

    for (let index = 0; index < 5; index += 1) {
      const started = await login("/cli/login/start", start);
      const polled = await login("/cli/login/poll", { deviceCode: "unknown" });
      expect([started.status, polled.status]).toEqual([429, 429]);
      expect(started.headers.get("retry-after")).toBe("60");
    }

    expect(database.executed.length).toBe(queries);
    expect(
      database.sqlite.prepare("select count(*) as count from cli_login_requests").get(),
    ).toEqual({ count: startLimit });
  });

  it("clears the session cookie on sign-out", async () => {
    const response = await serve(
      fetch,
      new Request("https://api.tokenmaxxing.sh/auth/signout", {
        headers: { cookie: `${SESSION_COOKIE}=unknown`, host: "api.tokenmaxxing.sh" },
        method: "POST",
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain(`${SESSION_COOKIE}=;`);
  });
  it("pages the leaderboard with continuous ranks under the same filters", async () => {
    const today = utcDayKey(new Date());
    // Token order is u000..u200; spend order is the reverse.
    const logins = Array.from({ length: 201 }, (_, index) => `u${String(index).padStart(3, "0")}`);
    for (const [index, login] of logins.entries()) {
      seedUser(database.sqlite, { id: login });
      seedUsage(database.sqlite, {
        costUsd: index,
        date: today,
        deviceId: `${login}-device`,
        totalTokens: 1_000 - index,
        userId: login,
      });
    }
    // Tops all-time tokens, but falls outside the 7-day window.
    seedUser(database.sqlite, { id: "old" });
    seedUsage(database.sqlite, {
      date: "2020-01-01",
      deviceId: "old-device",
      totalTokens: 1_000_000,
      userId: "old",
    });

    const pages: {
      entries: { rank: number; user: { login: string } }[];
      [key: string]: unknown;
    }[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const query = offset === 0 ? "" : `&offset=${offset}`;
      const response = await serve(
        fetch,
        apiRequest(`/leaderboard?metric=tokens&window=7d${query}`),
      );
      expect(response.status).toBe(200);
      const page = (await response.json()) as (typeof pages)[number] & {
        nextOffset: number | null;
      };
      pages.push(page);
      offset = page.nextOffset;
    }

    // `old` is outside the window, so the total counts only the 201 ranked here.
    const rest = { metric: "tokens", total: 201, viewerRank: null, window: "7d" };
    expect(pages.map(({ entries, ...fields }) => ({ ...fields, rows: entries.length }))).toEqual([
      { ...rest, nextOffset: 100, rows: 100 },
      { ...rest, nextOffset: 200, rows: 100 },
      { ...rest, nextOffset: null, rows: 1 },
    ]);
    const entries = pages.flatMap((page) => page.entries);
    expect(entries.map((entry) => entry.rank)).toEqual(logins.map((_, index) => index + 1));
    expect(entries.map((entry) => entry.user.login)).toEqual(logins);
  });

  it("pages the profile index by login, without hidden or empty profiles", async () => {
    const today = utcDayKey(new Date());
    // 1,200 listed profiles (two pages), seeded out of login order.
    const logins = Array.from(
      { length: 1_200 },
      (_, index) => `u${String(index).padStart(4, "0")}`,
    );
    for (const login of logins.toReversed()) {
      seedUser(database.sqlite, { id: login });
      seedUsage(database.sqlite, { date: today, deviceId: `${login}-device`, userId: login });
    }
    // `alex` (user_1) has no usage; these two are hidden or not yet real.
    seedUser(database.sqlite, { id: "banned", shadowBannedAt: 1, shadowBannedByUserId: "admin" });
    seedUsage(database.sqlite, { date: today, deviceId: "banned-device", userId: "banned" });
    seedUser(database.sqlite, { id: "future" });
    seedUsage(database.sqlite, {
      date: shiftDayKey(latestUsageDateKey(new Date()), 1),
      deviceId: "future-device",
      userId: "future",
    });

    const pages: { entries: { lastDate: string; login: string }[]; nextAfter: string | null }[] =
      [];
    let after: string | null = null;
    do {
      const query: string = after === null ? "" : `?after=${encodeURIComponent(after)}`;
      const response = await serve(fetch, apiRequest(`/profiles${query}`));
      expect(response.status).toBe(200);
      const page = (await response.json()) as (typeof pages)[number];
      pages.push(page);
      after = page.nextAfter;
    } while (after !== null);

    expect(pages.map((page) => [page.entries.length, page.nextAfter])).toEqual([
      [1_000, "u0999"],
      [200, null],
    ]);
    const entries = pages.flatMap((page) => page.entries);
    expect(entries.map((entry) => entry.login)).toEqual(logins);
    expect(new Set(entries.map((entry) => entry.lastDate))).toEqual(new Set([today]));
  });

  it("lists exactly the profiles the all-time leaderboard ranks", async () => {
    const today = utcDayKey(new Date());
    const seeded = [
      { date: "2025-01-01", id: "old" },
      { date: today, id: "now" },
      { date: shiftDayKey(today, -3), id: "zero-spend" },
      { date: shiftDayKey(today, -1), id: "two-days" },
      { date: "2026-07-01", id: "two-days" },
    ];
    for (const id of new Set(seeded.map((row) => row.id))) {
      seedUser(database.sqlite, { id });
    }
    for (const [index, row] of seeded.entries()) {
      seedUsage(database.sqlite, {
        costUsd: row.id === "zero-spend" ? 0 : index + 1,
        date: row.date,
        deviceId: `${row.id}-device`,
        model: `model-${index}`,
        totalTokens: row.id === "zero-spend" ? 0 : 10,
        userId: row.id,
      });
    }
    seedUser(database.sqlite, { id: "banned", shadowBannedAt: 1, shadowBannedByUserId: "admin" });
    seedUsage(database.sqlite, { date: today, deviceId: "banned-device", userId: "banned" });

    const index = (await (await serve(fetch, apiRequest("/profiles"))).json()) as {
      entries: { lastDate: string; login: string }[];
    };
    const leaderboard = (await (
      await serve(fetch, apiRequest("/leaderboard?metric=spend&window=all"))
    ).json()) as { entries: { lastDate: string; user: { login: string } }[] };

    const ranked = leaderboard.entries
      .map((entry) => ({ lastDate: entry.lastDate, login: entry.user.login }))
      .toSorted((left, right) => left.login.localeCompare(right.login));
    expect(index.entries).toEqual(ranked);
    expect(index.entries.map((entry) => entry.login)).toEqual([
      "now",
      "old",
      "two-days",
      "zero-spend",
    ]);
  });

  it("ends the leaderboard with a null nextOffset when the last page is full", async () => {
    for (let index = 0; index < 100; index += 1) {
      const login = `u${String(index).padStart(3, "0")}`;
      seedUser(database.sqlite, { id: login });
      seedUsage(database.sqlite, {
        costUsd: 100 - index,
        date: "2026-07-01",
        deviceId: `${login}-device`,
        userId: login,
      });
    }

    const first = await serve(fetch, apiRequest("/leaderboard?window=all"));
    const past = await serve(fetch, apiRequest("/leaderboard?window=all&offset=500"));

    expect(await first.json()).toMatchObject({ nextOffset: null, total: 100, window: "all" });
    expect(await past.json()).toMatchObject({ entries: [], nextOffset: null, total: 100 });
  });

  it("ranks the signed-in viewer under the requested metric and window", async () => {
    const today = utcDayKey(new Date());
    // alex (user_1) leads spend, trails tokens, and has no usage in the last 7 days.
    seedUsage(database.sqlite, {
      costUsd: 50,
      date: "2020-01-01",
      deviceId: "alex-device",
      totalTokens: 1,
      userId: "user_1",
    });
    for (const [index, login] of ["bea", "cy"].entries()) {
      seedUser(database.sqlite, { id: login });
      seedUsage(database.sqlite, {
        costUsd: index + 1,
        date: today,
        deviceId: `${login}-device`,
        totalTokens: 1_000 * (index + 1),
        userId: login,
      });
    }
    const token = "viewer-session";
    seedSession(database.sqlite, await Effect.runPromise(sha256Hex(token)), "user_1");
    const read = async (query: string, headers: Record<string, string> = {}) => {
      const response = await serve(fetch, apiRequest(`/leaderboard?${query}`, headers));
      expect(response.status).toBe(200);
      const { total, viewerRank } = (await response.json()) as Record<string, unknown>;
      return { total, viewerRank };
    };
    const signedIn = { cookie: `${SESSION_COOKIE}=${token}` };

    expect(await read("metric=spend&window=all", signedIn)).toEqual({ total: 3, viewerRank: 1 });
    expect(await read("metric=tokens&window=all", signedIn)).toEqual({ total: 3, viewerRank: 3 });
    expect(await read("metric=tokens&window=all&offset=100", signedIn)).toEqual({
      total: 3,
      viewerRank: 3,
    });
    expect(await read("metric=spend&window=7d", signedIn)).toEqual({ total: 2, viewerRank: null });
    expect(await read("metric=spend&window=all")).toEqual({ total: 3, viewerRank: null });
  });
});

/** Stub services; AppConfig counts how often the router graph is built. */
function makeHarness() {
  let builds = 0;
  const appConfigLayer = Layer.effect(
    AppConfig,
    Effect.sync(() => {
      builds += 1;
      return config;
    }),
  );
  const profiles = ProfilesService.of({
    getDaily: () =>
      Effect.succeed({ days: [], range: { firstDate: "2026-01-01", lastDate: "2026-09-22" } }),
    getIdentity: (login) =>
      login === "visible"
        ? Effect.succeed({ avatarUrl: null, login })
        : Effect.fail(new UserNotFound({ login })),
    getIndex: () => Effect.succeed({ entries: [], nextAfter: null }),
    getProfile: () => Effect.die("unused"),
  });

  return {
    builds: () => builds,
    services: Layer.mergeAll(
      appConfigLayer,
      Layer.succeed(AdminService, stub(AdminService)),
      Layer.succeed(
        AuthService,
        AuthService.of({ ...stub(AuthService), resolveSession: () => Effect.succeedNone }),
      ),
      Layer.succeed(BoardService, stub(BoardService)),
      Layer.succeed(CliLoginService, stub(CliLoginService)),
      Layer.succeed(
        LeaderboardService,
        LeaderboardService.of({
          list: () => Effect.succeed({ entries: [], nextOffset: null, total: 0, viewerRank: null }),
        }),
      ),
      Layer.succeed(OAuthProviders, stub(OAuthProviders)),
      Layer.succeed(ProfilesService, profiles),
      Layer.succeed(RateLimiter, unlimitedRateLimiter),
      Layer.succeed(StatsService, stub(StatsService)),
      Layer.succeed(TokensService, stub(TokensService)),
      Layer.succeed(UsageService, stub(UsageService)),
    ),
  };
}

function buildFetch(services: Parameters<typeof makeApiFetch>[0]) {
  return Effect.runPromise(
    makeApiFetch(services).pipe(
      // Etag's layer wants a FileSystem; the worker gets one from alchemy's platform.
      Effect.provide(FileSystem.layerNoop({})),
    ),
  );
}

function apiRequest(path: string, headers: Record<string, string> = {}): Request {
  return new Request(`https://api.tokenmaxxing.sh${path}`, {
    headers: { host: "api.tokenmaxxing.sh", ...headers },
    redirect: "manual",
  });
}

/** Services (or methods) these requests never touch. */
function stub<I, S>(_key: Context.Key<I, S>): S {
  return {} as S;
}

/**
 * Mirrors alchemy's per-request bridge: `safeHttpEffect` over the worker's
 * `fetch`, run through Effect's web handler (fresh scope, pre-response
 * handlers applied).
 */
function serve(fetch: Effect.Effect<unknown, unknown, any>, request: Request): Promise<Response> {
  const handler = HttpEffect.toWebHandler(
    Http.safeHttpEffect(fetch as Parameters<typeof Http.safeHttpEffect>[0]) as Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      never,
      HttpServerRequest.HttpServerRequest | Scope.Scope
    >,
  );
  return handler(request);
}
