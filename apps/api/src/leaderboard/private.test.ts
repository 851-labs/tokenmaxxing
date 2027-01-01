import { Effect, Layer } from "effect";
import { expect, it, vi } from "vite-plus/test";

import { buildService } from "../testing/effect";
import { seedUsage, seedUser } from "../testing/seed";
import { makeTestDatabase } from "../testing/sqlite-d1";
import { BoardService, BoardServiceLive } from "./private";

it("counts December usage on a private board in January only for trailing ranges", async () => {
  const database = makeTestDatabase();
  vi.setSystemTime(new Date("2027-01-01T00:22:00Z"));
  try {
    seedUser(database.sqlite, { id: "owner" });
    seedUsage(database.sqlite, {
      userId: "owner",
      deviceId: "device",
      date: "2026-12-31",
      costUsd: 10,
    });
    const service = await buildService(
      BoardService,
      BoardServiceLive.pipe(Layer.provide(database.drizzleLayer)),
    );
    const { id } = await Effect.runPromise(service.create("owner", "Team"));
    const trailing = await Effect.runPromise(service.standings("owner", id, "2m", "spend"));
    const ytd = await Effect.runPromise(service.standings("owner", id, "ytd", "spend"));

    expect(trailing.range).toEqual({ firstDate: "2026-11-03", lastDate: "2027-01-01" });
    expect(trailing.entries[0]?.spendUsd).toBe(10);
    expect(ytd.range).toEqual({ firstDate: "2027-01-01", lastDate: "2027-01-01" });
    expect(ytd.entries[0]?.spendUsd).toBe(0);
  } finally {
    vi.useRealTimers();
    database.close();
  }
});
