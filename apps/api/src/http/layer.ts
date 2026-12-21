import { Cause, Effect, Layer, Option, Schema, Scope, type Types } from "effect";
import * as Path from "effect/Path";
import {
  HttpEffect,
  HttpMiddleware,
  HttpRouter,
  HttpServerRequest,
  HttpServerError,
  HttpServerResponse,
} from "effect/http";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiError from "effect/http-api/HttpApiError";

import {
  CurrentCliIdentity,
  CurrentUser,
  DEFAULT_LEADERBOARD_METRIC,
  BadRequest,
  DEFAULT_LEADERBOARD_WINDOW,
  InternalServerError,
  MethodNotAllowed,
  PayloadTooLarge,
  RouteNotFound,
  TokenmaxxingApi,
  TooManyRequests,
} from "@tokenmaxxing/api-contract";

import { AdminService } from "../admin/service";
import { AfterResponse } from "../after-response";
import { sessionTokenFrom } from "../auth/cookies";
import { AuthService } from "../auth/service";
import { CliLoginService } from "../clilogin/service";
import { AppConfig, type Deployment, deploymentForHost, deployments } from "../config";
import { BoardService } from "../leaderboard/private";
import { LeaderboardService } from "../leaderboard/service";
import type { OAuthProviders } from "../oauth/registry";
import { ProfilesService } from "../profiles/service";
import {
  RATE_LIMIT_RULES,
  RateLimiter,
  rateLimitKey,
  type RateLimitRule,
} from "../ratelimit/service";
import { STATS_CACHE_TTL_SECONDS, StatsService } from "../stats/service";
import { TokensService } from "../tokens/service";
import { UsageService } from "../usage/service";
import { AuthorizationLive } from "./middleware/authorization";
import { CliAuthLive } from "./middleware/cli-auth";
import { badRequest, ErrorBoundaryLive } from "./middleware/error-boundary";
import { OAUTH_ROUTES, OAuthRoutesLive } from "./routes/oauth";
import { resolveViewer } from "./viewer";

/** Handler layers, one per contract group — pure pass-throughs over the
 * domain services. */

/**
 * CLI payloads reject undeclared properties (`onExcessProperty: "error"`).
 * Effect v4 ignores the contract's per-struct `parseOptions`, and the
 * `HttpApi.ParseOptions` annotation can't be used either: the builder applies
 * it to response and error *encoding* too, and error instances carry runtime
 * own keys (`stack`, `line`, …), so every CLI error became an opaque 500.
 * Instead, the cliLogin and usage handlers re-decode the (cached) raw body
 * strictly — decode-only, responses and errors encode normally. It also stays
 * off the shared contract: HttpApiClient would apply it to responses, and a
 * strict CLI would reject every response field the server adds later.
 */
const STRICT_PAYLOAD_OPTIONS = { onExcessProperty: "error" } as const;

const strictPayloadDecoders = new WeakMap<
  HttpApiEndpoint.PayloadMap,
  (input: unknown) => Effect.Effect<unknown, Schema.SchemaError>
>();

function rejectUndeclaredProperties(endpoint: { readonly payload: HttpApiEndpoint.PayloadMap }) {
  return Effect.gen(function* () {
    let decode = strictPayloadDecoders.get(endpoint.payload);
    if (decode === undefined) {
      const json = endpoint.payload.get("application/json");
      if (json === undefined) {
        return;
      }
      decode = Schema.decodeUnknownEffect(
        Schema.Union(json.schemas) as unknown as Schema.Codec<unknown, unknown>,
        STRICT_PAYLOAD_OPTIONS,
      );
      strictPayloadDecoders.set(endpoint.payload, decode);
    }

    const request = yield* HttpServerRequest.HttpServerRequest;
    // The builder already decoded this body leniently, so it is valid JSON.
    const body = yield* request.json.pipe(Effect.orDie);
    yield* decode(body).pipe(
      Effect.mapError((cause) =>
        badRequest(new HttpApiError.HttpApiSchemaError({ cause, kind: "Payload" })),
      ),
    );
  });
}

/**
 * Counts the request against `rule` for the client IP and fails with 429
 * TooManyRequests once over the cap (ErrorBoundaryLive adds Retry-After). Handlers
 * call it before any D1 work, so a flood never reaches the database.
 *
 * The key is `cf-connecting-ip`: Cloudflare sets it on every request through
 * its edge and overwrites any client-sent value. X-Forwarded-For is
 * client-controlled and never used. Without the header the request did not
 * come through the edge (local dev, the sandbox, tests), so it is not
 * limited: a shared fallback bucket would let one client lock out everyone.
 */
function enforceRateLimit(rule: RateLimitRule) {
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const ip = request.headers["cf-connecting-ip"];
    if (ip === undefined || ip === "") {
      return;
    }

    const limiter = yield* RateLimiter;
    if (yield* limiter.limit(rule, rateLimitKey(ip))) {
      return;
    }

    const { message, period } = RATE_LIMIT_RULES[rule];
    return yield* Effect.fail(
      new TooManyRequests({
        message: `${message}; try again in ${period} seconds.`,
        retryAfterSeconds: period,
      }),
    );
  });
}

const healthHandlers = HttpApiBuilder.group(TokenmaxxingApi, "health", (handlers) =>
  handlers.handle("status", () =>
    Effect.gen(function* () {
      const config = yield* AppConfig;
      return {
        ok: true,
        product: config.productName,
        service: config.apiWorkerName,
      };
    }),
  ),
);

const meHandlers = HttpApiBuilder.group(TokenmaxxingApi, "me", (handlers) =>
  handlers
    .handle("me", () =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        return { user };
      }),
    )
    .handle("boards", () =>
      Effect.gen(function* () {
        yield* cacheControl(PRIVATE_CACHE_CONTROL);
        return yield* (yield* BoardService).list((yield* CurrentUser).id);
      }),
    )
    .handle("standings", ({ params, query }) =>
      Effect.gen(function* () {
        yield* cacheControl(PRIVATE_CACHE_CONTROL);
        return yield* (yield* BoardService).standings(
          (yield* CurrentUser).id,
          params.id,
          query.window,
          query.metric ?? "tokens",
        );
      }),
    )
    .handle("createBoard", ({ payload }) =>
      Effect.gen(function* () {
        return yield* (yield* BoardService).create((yield* CurrentUser).id, payload.name);
      }),
    )
    .handle("previewBoardInvite", ({ payload }) =>
      Effect.gen(function* () {
        yield* cacheControl(PRIVATE_CACHE_CONTROL);
        return yield* (yield* BoardService).preview((yield* CurrentUser).id, payload.code);
      }),
    )
    .handle("joinBoard", ({ payload }) =>
      Effect.gen(function* () {
        return yield* (yield* BoardService).join((yield* CurrentUser).id, payload.code);
      }),
    )
    .handle("manageBoard", ({ params, payload }) =>
      Effect.gen(function* () {
        yield* (yield* BoardService).manage((yield* CurrentUser).id, params.id, payload);
        return { ok: true };
      }),
    )
    .handle("listAccounts", () =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const auth = yield* AuthService;
        return { accounts: yield* auth.listAccounts(user.id) };
      }),
    )
    .handle("describeCliLogin", ({ query }) =>
      Effect.gen(function* () {
        const cliLogin = yield* CliLoginService;
        return yield* cliLogin.describe(query.code);
      }),
    )
    .handle("approveCliLogin", ({ payload }) =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const cliLogin = yield* CliLoginService;
        const { deviceName } = yield* cliLogin.approve(user, payload.code);
        return { deviceName, ok: true };
      }),
    )
    .handle("listDevices", () =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const tokens = yield* TokensService;
        return { devices: yield* tokens.listDevices(user.id) };
      }),
    )
    .handle("deleteDevice", ({ params }) =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const tokens = yield* TokensService;
        yield* tokens.deleteDevice(user.id, params.deviceId);
        return { ok: true };
      }),
    )
    .handle("listTokens", () =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const tokens = yield* TokensService;
        return { tokens: yield* tokens.listTokens(user.id) };
      }),
    )
    .handle("revokeToken", ({ params }) =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const tokens = yield* TokensService;
        yield* tokens.revokeToken(user.id, params.tokenId);
        return { ok: true };
      }),
    ),
);

const cliLoginHandlers = HttpApiBuilder.group(TokenmaxxingApi, "cliLogin", (handlers) =>
  handlers
    .handle("start", ({ endpoint, payload }) =>
      Effect.gen(function* () {
        yield* enforceRateLimit("cliLoginStart");
        yield* rejectUndeclaredProperties(endpoint);
        const request = yield* HttpServerRequest.HttpServerRequest;
        const cliLogin = yield* CliLoginService;
        return yield* cliLogin.start(
          payload,
          deploymentForHost(request.headers["host"] ?? "").wwwOrigin,
        );
      }),
    )
    .handle("poll", ({ endpoint, payload }) =>
      Effect.gen(function* () {
        yield* enforceRateLimit("cliLoginPoll");
        yield* rejectUndeclaredProperties(endpoint);
        const cliLogin = yield* CliLoginService;
        return yield* cliLogin.poll(payload);
      }),
    ),
);

/**
 * CLI activity is when CLI-only users (who rarely sign in on the web) follow
 * a GitHub rename. The check is claimed at most once a day per user in D1,
 * runs after the response, and never fails the request.
 */
function followGitHubRenameAfterResponse(userId: string) {
  return Effect.gen(function* () {
    const auth = yield* AuthService;
    const check = auth
      .refreshGitHubLogin(userId)
      .pipe(Effect.catchCause((cause) => Effect.logWarning("GitHub login check failed", cause)));
    // Looked up per call: the worker provides it per request (see AfterResponse).
    const afterResponse = yield* Effect.serviceOption(AfterResponse);
    yield* Option.isSome(afterResponse) ? afterResponse.value.run(check) : check;
  });
}

const usageHandlers = HttpApiBuilder.group(TokenmaxxingApi, "usage", (handlers) =>
  handlers
    .handle("checkIn", ({ endpoint, payload }) =>
      Effect.gen(function* () {
        yield* rejectUndeclaredProperties(endpoint);
        const identity = yield* CurrentCliIdentity;
        const usage = yield* UsageService;
        const response = yield* usage.checkIn(identity, payload.device, payload.service);
        yield* followGitHubRenameAfterResponse(identity.user.id);
        return response;
      }),
    )
    .handle("ingest", ({ endpoint, payload }) =>
      Effect.gen(function* () {
        yield* rejectUndeclaredProperties(endpoint);
        const identity = yield* CurrentCliIdentity;
        const usage = yield* UsageService;
        const response = yield* usage.ingestRaw(
          identity,
          payload.device,
          payload.reports,
          payload.sourceStats,
        );
        yield* followGitHubRenameAfterResponse(identity.user.id);
        return response;
      }),
    )
    .handle("sync", ({ endpoint, payload }) =>
      Effect.gen(function* () {
        yield* rejectUndeclaredProperties(endpoint);
        const identity = yield* CurrentCliIdentity;
        const usage = yield* UsageService;
        const response = yield* usage.syncBatch(
          identity,
          payload.device,
          payload.days,
          payload.sourceStats,
        );
        yield* followGitHubRenameAfterResponse(identity.user.id);
        return response;
      }),
    )
    .handle("logout", () =>
      Effect.gen(function* () {
        const identity = yield* CurrentCliIdentity;
        const tokens = yield* TokensService;
        // Already-revoked is fine — logout is idempotent from the CLI's view.
        yield* tokens
          .revokeToken(identity.user.id, identity.tokenId)
          .pipe(Effect.catchTag("TokenNotFound", () => Effect.void));
        return { ok: true };
      }),
    ),
);

const leaderboardHandlers = HttpApiBuilder.group(TokenmaxxingApi, "leaderboard", (handlers) =>
  handlers.handle("list", ({ query }) =>
    Effect.gen(function* () {
      const leaderboard = yield* LeaderboardService;
      const metric = query.metric ?? DEFAULT_LEADERBOARD_METRIC;
      const window = query.window ?? DEFAULT_LEADERBOARD_WINDOW;

      const page = yield* leaderboard.list(metric, window, query.offset, yield* viewerUserId);
      // The page carries the viewer's rank, so a signed-in response is private.
      yield* cacheControl(yield* viewerCacheControl());
      return { ...page, metric, window };
    }),
  ),
);

/** The signed-in viewer's id, if any — owners still see their own
 * shadow-banned profile. */
const viewerUserId = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const viewer = yield* resolveViewer(sessionTokenFrom(request), { allowCliToken: false }).pipe(
    // Public reads degrade to the anonymous view rather than failing.
    Effect.catchTag("CredentialLookupFailed", ({ defect }) =>
      Effect.logWarning("viewer lookup failed; serving the anonymous view", defect).pipe(
        Effect.as(Option.none()),
      ),
    ),
  );
  return Option.getOrNull(Option.map(viewer, (user) => user.id));
});

const profilesHandlers = HttpApiBuilder.group(TokenmaxxingApi, "profiles", (handlers) =>
  handlers
    .handle("index", ({ query }) =>
      Effect.gen(function* () {
        const profiles = yield* ProfilesService;
        const page = yield* profiles.getIndex(query.after ?? null);
        // Never resolves the viewer, so every response is the same public list.
        yield* cacheControl(PUBLIC_READ_CACHE_CONTROL);
        return page;
      }),
    )
    .handle("identity", ({ params }) =>
      Effect.gen(function* () {
        const profiles = yield* ProfilesService;
        const identity = yield* profiles.getIdentity(params.login, yield* viewerUserId);
        yield* cacheControl(yield* viewerCacheControl());
        return identity;
      }),
    )
    .handle("get", ({ params }) =>
      Effect.gen(function* () {
        const profiles = yield* ProfilesService;
        const profile = yield* profiles.getProfile(params.login, yield* viewerUserId);
        yield* cacheControl(yield* viewerCacheControl());
        return profile;
      }),
    )
    .handle("daily", ({ params, query }) =>
      Effect.gen(function* () {
        const profiles = yield* ProfilesService;
        const daily = yield* profiles.getDaily(
          params.login,
          {
            groupBy: query.groupBy ?? "model",
            includeRank: query.includeRank,
            since: query.since,
            until: query.until,
          },
          yield* viewerUserId,
        );
        yield* cacheControl(yield* viewerCacheControl());
        return daily;
      }),
    ),
);

/**
 * Cache policy for public reads. `s-maxage` only addresses shared caches
 * (browsers ignore it) and stale-while-revalidate lets them refresh in the
 * background. Registered after the handler succeeded, and applied to 200s
 * only, so failures (404 for unknown or hidden profiles) are never cached.
 */
const PUBLIC_READ_CACHE_CONTROL = "public, s-maxage=60, stale-while-revalidate=300";
const STATS_CACHE_CONTROL = `public, s-maxage=${STATS_CACHE_TTL_SECONDS}, stale-while-revalidate=600`;
const PRIVATE_CACHE_CONTROL = "private, no-store";

function cacheControl(value: string) {
  return HttpEffect.appendPreResponseHandler((_request, response) =>
    Effect.succeed(
      response.status === 200
        ? HttpServerResponse.setHeader(response, "cache-control", value)
        : response,
    ),
  );
}

/**
 * Profile reads resolve the viewer (a shadow-banned owner still sees their
 * own profile), so a request carrying credentials must never be shared.
 */
function viewerCacheControl() {
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    return sessionTokenFrom(request) === null ? PUBLIC_READ_CACHE_CONTROL : PRIVATE_CACHE_CONTROL;
  });
}

const statsHandlers = HttpApiBuilder.group(TokenmaxxingApi, "stats", (handlers) =>
  handlers.handle("get", () =>
    Effect.gen(function* () {
      const stats = yield* StatsService;
      const response = yield* stats.getStats();
      yield* cacheControl(STATS_CACHE_CONTROL);
      return response;
    }),
  ),
);

const adminHandlers = HttpApiBuilder.group(TokenmaxxingApi, "admin", (handlers) =>
  handlers
    .handle("listUsers", () =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const admin = yield* AdminService;
        return yield* admin.listUsers(user.id);
      }),
    )
    .handle("shadowBanUser", ({ params }) =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const admin = yield* AdminService;
        return yield* admin.shadowBanUser(user.id, params.userId);
      }),
    )
    .handle("shadowUnbanUser", ({ params }) =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const admin = yield* AdminService;
        return yield* admin.shadowUnbanUser(user.id, params.userId);
      }),
    ),
);

const HandlersLive = Layer.mergeAll(
  adminHandlers,
  healthHandlers,
  meHandlers,
  cliLoginHandlers,
  usageHandlers,
  leaderboardHandlers,
  statsHandlers,
  profilesHandlers,
);

/**
 * Last-resort guard outside the router (a fault in the global middleware
 * itself): logged, answered with the same opaque 500 envelope.
 */
function recoverDefects<E, R>(
  httpEffect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) {
  return Effect.catchDefect(httpEffect, (defect) =>
    Effect.logError("request died", defect).pipe(
      Effect.as(errorResponse(new InternalServerError())),
    ),
  );
}

/**
 * Each deployment answers browser CORS for its own www only (prod never
 * trusts the local dev origin), so the allow-list follows the request host
 * like every other deployment-scoped value. A predicate rather than a
 * one-entry list: the list form echoes its origin to any caller.
 */
function corsFor(deployment: Deployment) {
  return HttpMiddleware.cors({
    allowedOrigins: (origin) => origin === deployment.wwwOrigin,
    // The Effect-derived client propagates trace context as BOTH W3C
    // traceparent and compact B3 (HttpTraceContext.toHeaders); a missing
    // entry here fails the preflight and the app reads every authed
    // call as signed-out.
    allowedHeaders: [
      "authorization",
      "b3",
      "content-type",
      "traceparent",
      "tracestate",
      "x-request-id",
    ],
    allowedMethods: ["DELETE", "GET", "PATCH", "POST", "PUT", "OPTIONS"],
    credentials: true,
    // Let browsers reuse a preflight instead of sending one per request
    // (Chromium caps this at two hours).
    maxAge: 7_200,
  });
}

const developmentCors = corsFor(deployments.development);
const productionCors = corsFor(deployments.production);

const corsLayer = HttpRouter.middleware(
  (httpApp) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const deployment = deploymentForHost(request.headers["host"] ?? "");
      const cors = deployment === deployments.development ? developmentCors : productionCors;
      return yield* cors(httpApp);
    }),
  { global: true },
);

const OPENAPI_PATH = "/openapi.json";

/**
 * Every response is data for the site and the CLI, never a page. Public reads
 * are plain GETs a crawler can reach (the pages on tokenmaxxing.sh name them),
 * and without this their JSON can be listed in search results beside the
 * pages built from it. A header, not robots.txt: a crawler rendering a page
 * still needs to fetch them.
 */
const NOINDEX_HEADERS = { "x-robots-tag": "noindex" } as const;

/** Client ids are echoed and logged, so only short, header-safe ones are kept. */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Mints/propagates x-request-id (logs carry it via annotations), keeps every
 * response out of search results ({@link NOINDEX_HEADERS}), and renders
 * whatever the routes left unanswered in the contract's error envelope: an
 * unknown path is 404 RouteNotFound, a known path with the wrong method 405
 * MethodNotAllowed, and a fault in a raw route 500 InternalServerError.
 * Contract endpoints answer their own errors (see ErrorBoundaryLive). CORS
 * headers ride on a pre-response handler, so browsers can read these too.
 *
 * The cast: HttpRouter.middleware's types reject global middleware that
 * handles errors; answering them here is the point.
 */
const requestIdLayer = HttpRouter.middleware(
  (httpApp) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const incoming = request.headers["x-request-id"];
      const requestId =
        incoming !== undefined && REQUEST_ID_PATTERN.test(incoming)
          ? incoming
          : crypto.randomUUID();
      const response = yield* httpApp.pipe(
        Effect.catchCause((cause) => unansweredResponse(request, cause)),
        Effect.annotateLogs("requestId", requestId),
      );
      return HttpServerResponse.setHeaders(response, {
        "x-request-id": requestId,
        ...NOINDEX_HEADERS,
      });
    }) as Effect.Effect<HttpServerResponse.HttpServerResponse, Types.unhandled>,
  { global: true },
);

function unansweredResponse(
  request: HttpServerRequest.HttpServerRequest,
  cause: Cause.Cause<unknown>,
) {
  const error = Cause.findErrorOption(cause);
  if (
    error._tag === "Some" &&
    HttpServerError.isHttpServerError(error.value) &&
    error.value.reason._tag === "RouteNotFound"
  ) {
    const allowed = allowedMethods(new URL(request.url, "http://localhost").pathname);
    // These patterns ignore the router's param limits (100 chars): a path
    // they match for the request's own method was rejected for its params,
    // not its method, so it is still an unknown route.
    return Effect.succeed(
      allowed.length === 0 || allowed.includes(request.method)
        ? errorResponse(new RouteNotFound())
        : HttpServerResponse.setHeader(
            errorResponse(new MethodNotAllowed()),
            "allow",
            allowed.join(", "),
          ),
    );
  }

  if (Cause.hasInterruptsOnly(cause)) {
    return Effect.failCause(cause);
  }

  return Effect.logError("request died", cause).pipe(
    Effect.as(errorResponse(new InternalServerError())),
  );
}

/** Every route the router serves: the contract, its OpenAPI document and the
 * raw OAuth routes. Only used to tell 405 from 404. */
const ROUTES = [...contractRoutes(), { method: "GET", path: OPENAPI_PATH }, ...OAUTH_ROUTES].map(
  ({ method, path }) => ({
    method,
    pattern: new RegExp(`^${path.replaceAll(/:[^/]+/g, "[^/]+")}$`),
  }),
);

function contractRoutes() {
  const routes: Array<{ method: string; path: string }> = [];
  HttpApi.reflect(TokenmaxxingApi, {
    onEndpoint: ({ endpoint }) => routes.push({ method: endpoint.method, path: endpoint.path }),
    onGroup: () => {},
  });
  return routes;
}

function allowedMethods(pathname: string): string[] {
  const methods = new Set(
    ROUTES.filter(({ pattern }) => pattern.test(pathname)).map(({ method }) => method),
  );
  if (methods.has("GET")) {
    methods.add("HEAD");
  }

  return [...methods].sort();
}

type RequestError =
  | BadRequest
  | InternalServerError
  | MethodNotAllowed
  | PayloadTooLarge
  | RouteNotFound;

const REQUEST_ERROR_STATUS = {
  BadRequest: 400,
  InternalServerError: 500,
  MethodNotAllowed: 405,
  PayloadTooLarge: 413,
  RouteNotFound: 404,
} as const satisfies Record<RequestError["_tag"], number>;

/** The `{ _tag, message }` body contract errors encode to. */
function errorResponse(error: RequestError) {
  return HttpServerResponse.jsonUnsafe(
    { _tag: error._tag, message: error.message },
    { status: REQUEST_ERROR_STATUS[error._tag] },
  );
}

/**
 * Request body caps, enforced before anything reads the body. Usage uploads
 * carry whole ccusage histories (a heavy multi-source user is a few MB);
 * every other body — including the unauthenticated CLI login endpoints — is
 * a small JSON object.
 */
const MAX_BODY_BYTES = 64 * 1024;
const MAX_USAGE_UPLOAD_BYTES = 16 * 1024 * 1024;
const USAGE_UPLOAD_PATHS = new Set(["/usage/ingest", "/usage/sync"]);

function maxBodyBytes(url: string): number {
  return USAGE_UPLOAD_PATHS.has(url.split("?", 1)[0]!) ? MAX_USAGE_UPLOAD_BYTES : MAX_BODY_BYTES;
}

function payloadTooLarge(limit: number) {
  return errorResponse(
    new PayloadTooLarge({ message: `Request body exceeds the ${limit}-byte limit.` }),
  );
}

/** The whole stream, or `undefined` as soon as it grows past `limit`. */
function readBodyUpTo(stream: ReadableStream<Uint8Array>, limit: number) {
  return Effect.tryPromise(async () => {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }

    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return body;
  });
}

/**
 * Rejects oversized bodies with 413 PayloadTooLarge (in the contract's error
 * envelope; CORS and x-request-id are added by the outer middleware). A
 * declared Content-Length is checked
 * without reading; a body without one (chunked) is buffered up to the limit
 * and handed on as a fresh request.
 */
const bodyLimitLayer = HttpRouter.middleware(
  (httpApp) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const limit = maxBodyBytes(request.url);
      const declared = request.headers["content-length"];
      if (declared !== undefined) {
        return Number(declared) <= limit ? yield* httpApp : payloadTooLarge(limit);
      }

      const source = request.source;
      if (!(source instanceof Request) || source.body === null) {
        return yield* httpApp;
      }

      const body = yield* readBodyUpTo(source.body, limit).pipe(Effect.option);
      if (Option.isNone(body)) {
        return errorResponse(new BadRequest({ message: "Could not read the request body." }));
      }
      if (body.value === undefined) {
        return payloadTooLarge(limit);
      }

      const buffered = new Request(source.url, {
        body: body.value,
        headers: source.headers,
        method: source.method,
      });
      return yield* httpApp.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(buffered),
        ),
      );
    }),
  { global: true },
);

const HttpPlatformStub = Layer.succeed(HttpPlatform.HttpPlatform, {
  platform: "web",
  compression: HttpPlatform.makeCompressionWeb({
    algorithms: ["gzip", "deflate"],
    transform: HttpPlatform.compressionTransformWeb,
  }),
  fileResponse: () => Effect.die("HttpPlatform.fileResponse not supported"),
  fileWebResponse: () => Effect.die("HttpPlatform.fileWebResponse not supported"),
});

/** Everything the handlers, middleware and raw routes resolve. */
type ApiServices =
  | AdminService
  | AppConfig
  | AuthService
  | CliLoginService
  | BoardService
  | LeaderboardService
  | OAuthProviders
  | ProfilesService
  | RateLimiter
  | StatsService
  | TokensService
  | UsageService;

/** Handlers and raw routes resolve services per request; hand them the
 * instances the router was built with. */
const RequestServices = Layer.effectContext(Effect.context<ApiServices>());

/** The whole HTTP surface: contract handlers, OAuth routes and middleware. */
const ApiLive = Layer.mergeAll(
  HttpApiBuilder.layer(TokenmaxxingApi, { openapiPath: OPENAPI_PATH }),
  OAuthRoutesLive,
).pipe(
  Layer.provide(HandlersLive),
  Layer.provide(Layer.mergeAll(AuthorizationLive, CliAuthLive, ErrorBoundaryLive)),
  Layer.provide(bodyLimitLayer),
  Layer.provide(requestIdLayer),
  Layer.provide(corsLayer),
  HttpRouter.provideRequest(RequestServices),
  Layer.provide([Etag.layer, HttpPlatformStub, Path.layer]),
);

/** Builds the router over `services`; the effect it yields serves requests. */
function makeApiHttpEffect<E>(services: Layer.Layer<ApiServices, E>) {
  return ApiLive.pipe(Layer.provide(services), HttpRouter.toHttpEffect, Effect.map(recoverDefects));
}

/**
 * Builds the router, handlers, middleware, CORS and OpenAPI spec exactly
 * once and returns the per-request handler. The worker's `fetch` must be the
 * returned HttpEffect itself, never an Effect that builds one: alchemy
 * re-runs an Effect-valued `fetch` on every request, which would rebuild the
 * whole layer graph per request.
 *
 * The built layer lives in its own scope that is never closed — the router
 * must outlive the init closure (whose scope we cannot name in types) and
 * every request, and workerd has no isolate-teardown hook anyway. Nothing in
 * the graph registers finalizers that matter at shutdown.
 */
function makeApiFetch<E>(services: Layer.Layer<ApiServices, E>) {
  return Effect.gen(function* () {
    const routerScope = yield* Scope.make();
    return yield* makeApiHttpEffect(services).pipe(Scope.provide(routerScope));
  });
}

export { makeApiFetch, makeApiHttpEffect };

export type { ApiServices };
