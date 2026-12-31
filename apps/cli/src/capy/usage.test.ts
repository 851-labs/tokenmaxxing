import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  CapyRunError,
  capyDailyReport,
  capyUsageCommand,
  capyUsageWindow,
  runCapyDailyReport,
  type CapySeriesItem,
} from "./usage";

const llmItem = (
  overrides: Partial<CapySeriesItem> & {
    date?: string;
    model?: string;
    tokens?: Partial<NonNullable<CapySeriesItem["tokens"]>>;
  } = {},
): CapySeriesItem => ({
  dimensions: {
    itemId: overrides.model ?? "anthropic/claude-opus-5-5",
    itemType: "llm",
    model: overrides.model ?? "anthropic/claude-opus-5-5",
  },
  llmDollars: 1.5,
  referenceDollars: { byok: 0.25, connectedSubscription: 0.5 },
  start: `${overrides.date ?? "2026-10-14"}T00:00:00.000Z`,
  tokens: {
    cacheReadTokens: 300,
    cacheWriteTokens: 100,
    inputTokens: 1000,
    outputTokens: 200,
    ...overrides.tokens,
  },
});

describe("capyDailyReport", () => {
  it("maps Capy LLM rows to uncached inputs, cache tokens, and API-equivalent cost", () => {
    expect(capyDailyReport([llmItem()])).toEqual({
      daily: [
        {
          date: "2026-10-14",
          modelBreakdowns: [
            {
              cacheCreationTokens: 100,
              cacheReadTokens: 300,
              cost: 2.25,
              inputTokens: 600,
              modelName: "anthropic/claude-opus-5-5",
              outputTokens: 200,
            },
          ],
          totalCost: 2.25,
          totalTokens: 1200,
        },
      ],
    });
  });

  it("sums duplicate day and model rows and drops non-LLM items", () => {
    const report = capyDailyReport([
      llmItem(),
      llmItem({ tokens: { inputTokens: 500, outputTokens: 50, cacheReadTokens: 100 } }),
      {
        ...llmItem(),
        dimensions: { itemType: "machine", itemId: "large" },
      },
      {
        ...llmItem(),
        dimensions: { itemType: "image", itemId: "images" },
      },
      llmItem({ date: "2026-10-15", model: "openai/gpt-6.3-astra" }),
    ]);

    expect(report.daily).toHaveLength(2);
    expect(report.daily[0]?.modelBreakdowns).toHaveLength(1);
    expect(report.daily[0]?.modelBreakdowns?.[0]).toMatchObject({
      cacheCreationTokens: 200,
      cacheReadTokens: 400,
      cost: 4.5,
      inputTokens: 900,
      modelName: "anthropic/claude-opus-5-5",
      outputTokens: 250,
    });
    expect(report.daily[0]?.totalTokens).toBe(1750);
    expect(report.daily[1]?.date).toBe("2026-10-15");
  });

  it("falls back to itemId when a model field is absent", () => {
    const item = {
      ...llmItem({ model: "anthropic/claude-sonnet-5-5" }),
      dimensions: { itemId: "anthropic/claude-sonnet-5-5", itemType: "llm", model: null },
    };

    expect(capyDailyReport([item]).daily[0]?.modelBreakdowns?.[0]?.modelName).toBe(
      "anthropic/claude-sonnet-5-5",
    );
  });
});

describe("capyUsageWindow", () => {
  it("clips full history to Capy's one-year window and honors an explicit since", () => {
    const now = new Date("2026-10-15T12:00:00.000Z");

    expect(capyUsageWindow(undefined, now)).toEqual({
      from: "2025-10-15T12:00:00.000Z",
      to: "2026-10-15T12:00:00.000Z",
    });
    expect(capyUsageWindow("2026-10-01", now)).toEqual({
      from: "2026-10-01T00:00:00.000Z",
      to: "2026-10-15T12:00:00.000Z",
    });
    expect(capyUsageWindow("2024-01-01", now)?.from).toBe("2025-10-15T12:00:00.000Z");
    expect(capyUsageWindow("2026-10-16", now)).toBeNull();
  });
});

describe("capyUsageCommand", () => {
  it("records a secret-free daily usage series command", () => {
    expect(capyUsageCommand()).toEqual([
      "capy",
      "usage",
      "series",
      "--granularity",
      "day",
      "--group-by",
      "item",
    ]);
    expect(capyUsageCommand({ since: "2026-10-01" })).toContain("2026-10-01");
  });
});

describe("runCapyDailyReport", () => {
  it("follows pagination and sends the API key and optional user filter", async () => {
    const calls: Array<{ authorization: string | null; url: URL }> = [];
    const fetcher = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url =
        input instanceof URL
          ? input
          : new URL(typeof input === "string" ? input : input instanceof Request ? input.url : "");
      calls.push({
        authorization: new Headers(init?.headers).get("authorization"),
        url,
      });
      const payload =
        url.searchParams.get("cursor") === "next"
          ? {
              cursor: null,
              items: [llmItem({ date: "2026-10-15", model: "openai/gpt-6.3-astra" })],
            }
          : { cursor: "next", items: [llmItem()] };
      return new Response(JSON.stringify(payload), { status: 200 });
    }) as unknown as typeof fetch;

    const report = await Effect.runPromise(
      runCapyDailyReport({
        env: {
          CAPY_API_KEY: "capy_test",
          CAPY_API_URL: "https://capy.example/api/v1/",
          CAPY_USER_ID: "user_123,user_456",
        },
        fetch: fetcher,
        now: () => new Date("2026-10-15T12:00:00.000Z"),
        since: "2026-10-14",
      }),
    );

    expect(report.daily.map((day) => day.date)).toEqual(["2026-10-14", "2026-10-15"]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.authorization).toBe("Bearer capy_test");
    expect(calls[0]?.url.origin).toBe("https://capy.example");
    expect(calls[0]?.url.pathname).toBe("/api/v1/usage/series");
    expect(calls[0]?.url.searchParams.get("granularity")).toBe("day");
    expect(calls[0]?.url.searchParams.get("groupBy")).toBe("item");
    expect(calls[0]?.url.searchParams.getAll("userIds")).toEqual(["user_123", "user_456"]);
    expect(calls[0]?.url.searchParams.get("from")).toBe("2026-10-14T00:00:00.000Z");
    expect(calls[0]?.url.searchParams.get("to")).toBe("2026-10-15T12:00:00.000Z");
    expect(calls[1]?.url.searchParams.get("cursor")).toBe("next");
  });

  it("returns no days without calling Capy when since is in the future", async () => {
    let called = false;
    const report = await Effect.runPromise(
      runCapyDailyReport({
        env: { CAPY_API_KEY: "capy_test" },
        fetch: (async () => {
          called = true;
          return new Response("{}");
        }) as unknown as typeof fetch,
        now: () => new Date("2026-10-15T12:00:00.000Z"),
        since: "2026-10-16",
      }),
    );

    expect(report).toEqual({ daily: [] });
    expect(called).toBe(false);
  });

  it("fails with a missing key before calling Capy", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        runCapyDailyReport({
          env: {},
          fetch: (async () => new Response("{}")) as unknown as typeof fetch,
        }),
      ),
    );

    expect(error).toBeInstanceOf(CapyRunError);
    expect(error.code).toBe("capy_api_key_missing");
    expect(error.message).toBe("CAPY_API_KEY is not set");
  });

  it.each([
    [401, "capy_unauthorized", "Capy rejected the API key"],
    [403, "capy_forbidden", "Capy denied access to usage"],
    [503, "capy_request_failed", "Capy usage request failed"],
  ] as const)("maps HTTP %i to %s", async (status, code, message) => {
    const error = await Effect.runPromise(
      Effect.flip(
        runCapyDailyReport({
          env: { CAPY_API_KEY: "capy_test" },
          fetch: (async () =>
            new Response(JSON.stringify({ _tag: "capy/UsageUnavailable" }), {
              status,
            })) as unknown as typeof fetch,
          now: () => new Date("2026-10-15T12:00:00.000Z"),
        }),
      ),
    );

    expect(error.code).toBe(code);
    expect(error.message).toBe(message);
    if (status === 503) {
      expect(error.detail).toBe("HTTP 503 (capy/UsageUnavailable)");
    }
  });

  it("reports a malformed CAPY_API_URL as a request failure", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        runCapyDailyReport({
          env: { CAPY_API_KEY: "capy_test", CAPY_API_URL: "not a url" },
          fetch: (async () => new Response("{}")) as unknown as typeof fetch,
          now: () => new Date("2026-10-15T12:00:00.000Z"),
        }),
      ),
    );

    expect(error.code).toBe("capy_request_failed");
    expect(error.detail).toBe("CAPY_API_URL is not a valid URL");
  });

  it("rejects malformed responses", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        runCapyDailyReport({
          env: { CAPY_API_KEY: "capy_test" },
          fetch: (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch,
          now: () => new Date("2026-10-15T12:00:00.000Z"),
        }),
      ),
    );

    expect(error.code).toBe("capy_invalid_response");
    expect(error.detail).toBe("response was not JSON");
  });
});
