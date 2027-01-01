import {
  BadRequest,
  Forbidden,
  type BoardAction,
  type BoardInvite,
  type BoardStandings,
  usageHistoryStart,
  usageRangeWindow,
  type UsageRangeId,
  type LeaderboardMetric,
  type PrivateBoard,
} from "@tokenmaxxing/api-contract";
import {
  boardMembers as members,
  privateBoards as boards,
  usageDays,
  users,
} from "@tokenmaxxing/db";
import { and, asc, desc, eq, exists, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { Drizzle } from "../database";
import { latestUsageDateKey, utcDayKey } from "../date-keys";
import { publicUserColumns } from "../public-user";
import { usageAggregates, usageMetric } from "../usage/aggregates";
import { visibleUsageFilter } from "../usage/visible";

interface BoardServiceShape {
  list(viewer: string): Effect.Effect<PrivateBoard[]>;
  standings(
    viewer: string,
    id: string,
    window: UsageRangeId,
    metric: LeaderboardMetric,
  ): Effect.Effect<BoardStandings, Forbidden>;
  create(viewer: string, name: string): Effect.Effect<{ id: string }, BadRequest>;
  preview(viewer: string, code: string): Effect.Effect<BoardInvite, BadRequest>;
  join(viewer: string, code: string): Effect.Effect<{ id: string }, BadRequest>;
  manage(viewer: string, id: string, command: BoardAction): Effect.Effect<void, Forbidden>;
}

class BoardService extends Context.Service<BoardService, BoardServiceShape>()(
  "@tokenmaxxing/api/BoardService",
) {}

function inviteCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  )
    .join("")
    .toUpperCase();
}

function normalizeInvite(code: string) {
  return code.replace(/[\s-]/g, "").toUpperCase();
}

function invalidInvite() {
  return new BadRequest({
    message: "This invite link is invalid or has been reset. Ask the owner for a new link.",
  });
}

// Hidden accounts must not retain invisible access to a group's roster.
function visibleViewer(viewer: string) {
  return sql`exists (select 1 from users where id = ${viewer} and shadow_banned_at is null)`;
}

const BoardServiceLive = Layer.effect(
  BoardService,
  Effect.gen(function* () {
    const database = yield* Drizzle;
    return BoardService.of({
      list: (viewer) =>
        database
          .use((db) =>
            db
              .select({ id: boards.id, name: boards.name, owner: users.login })
              .from(members)
              .innerJoin(boards, eq(boards.id, members.boardId))
              .innerJoin(users, eq(boards.ownerId, users.id))
              .where(
                and(
                  eq(members.userId, viewer),
                  isNull(users.shadowBannedAt),
                  visibleViewer(viewer),
                ),
              )
              .orderBy(asc(boards.name), asc(boards.id)),
          )
          .pipe(Effect.orDie),

      standings: Effect.fn("BoardService.standings")(function* (viewer, id, window, metric) {
        const now = new Date();
        const today = utcDayKey(now);
        const firstDate = usageHistoryStart(today);
        const until = latestUsageDateKey(now);
        const normal = usageRangeWindow({ firstDate, lastDate: today }, window);
        const ahead = usageRangeWindow({ firstDate, lastDate: until }, window);
        const rows = yield* database
          .use((db) => {
            const allowed = db
              .select({ id: members.boardId })
              .from(members)
              .innerJoin(boards, eq(boards.id, members.boardId))
              .innerJoin(users, eq(boards.ownerId, users.id))
              .where(
                and(
                  eq(members.userId, viewer),
                  eq(members.boardId, id),
                  isNull(users.shadowBannedAt),
                  visibleViewer(viewer),
                ),
              );
            // Like profiles, end on UTC today unless a visible member has already
            // synced the next local day. Shift the lower bound for the entire board
            // in the same read so a two-week window never counts fifteen days.
            const nextDay = db
              .select({ id: members.userId })
              .from(members)
              .innerJoin(users, eq(users.id, members.userId))
              .innerJoin(usageDays, eq(usageDays.userId, members.userId))
              .where(
                and(
                  inArray(members.boardId, allowed),
                  isNull(users.shadowBannedAt),
                  eq(usageDays.date, until),
                ),
              );
            const since =
              normal.firstDate === ahead.firstDate
                ? normal.firstDate
                : sql<string>`case when ${exists(nextDay)} then ${ahead.firstDate} else ${normal.firstDate} end`;
            return db
              .select({
                inviteCode: sql<
                  string | null
                >`case when ${boards.ownerId} = ${viewer} then ${boards.inviteCode} end`,
                user: publicUserColumns,
                totalTokens: usageAggregates.totalTokens(),
                spendUsd: usageAggregates.spendUsd(),
                activeDays: usageAggregates.activeDays(),
                lastDate: usageAggregates.lastDate(),
              })
              .from(members)
              .innerJoin(boards, eq(boards.id, members.boardId))
              .innerJoin(users, eq(users.id, members.userId))
              .leftJoin(
                usageDays,
                and(
                  eq(usageDays.userId, users.id),
                  visibleUsageFilter({ until }),
                  gte(usageDays.date, since),
                ),
              )
              .where(and(inArray(members.boardId, allowed), isNull(users.shadowBannedAt)))
              .groupBy(users.id)
              .orderBy(
                desc(usageMetric(metric)),
                desc(sql`${usageAggregates.activeDays()} > 0`),
                asc(users.id),
              );
          })
          .pipe(Effect.orDie);
        if (!rows[0]) return yield* Effect.fail(new Forbidden());
        return {
          range: rows.some((row) => row.lastDate === until) ? ahead : normal,
          metric,
          inviteCode: rows[0].inviteCode,
          entries: rows.map(({ user, activeDays, lastDate, totalTokens, spendUsd }) => ({
            user,
            activeDays,
            lastDate,
            totalTokens,
            spendUsd,
          })),
        };
      }),

      create: Effect.fn("BoardService.create")(function* (viewer, rawName) {
        const name = rawName.trim();
        if (!name || name.length > 48)
          return yield* Effect.fail(
            new BadRequest({ message: "Use a board name between 1 and 48 characters." }),
          );
        const [account] = yield* database
          .use((db) =>
            db
              .select({ id: users.id })
              .from(users)
              .where(and(eq(users.id, viewer), isNull(users.shadowBannedAt))),
          )
          .pipe(Effect.orDie);
        if (!account)
          return yield* Effect.fail(new BadRequest({ message: "Unable to create a board." }));
        const id = crypto.randomUUID();
        yield* database
          .use((db) =>
            db.batch([
              db.insert(boards).values({ id, ownerId: viewer, name, inviteCode: inviteCode() }),
              db.insert(members).values({ boardId: id, userId: viewer }),
            ]),
          )
          .pipe(Effect.orDie);
        return { id };
      }),

      // A link preview never grants access to standings or changes membership.
      preview: Effect.fn("BoardService.preview")(function* (viewer, code) {
        const [result] = yield* database
          .use((db) =>
            db
              .select({
                id: boards.id,
                name: boards.name,
                owner: users.login,
                memberId: members.userId,
              })
              .from(boards)
              .innerJoin(users, eq(users.id, boards.ownerId))
              .leftJoin(members, and(eq(members.boardId, boards.id), eq(members.userId, viewer)))
              .where(
                and(
                  eq(boards.inviteCode, normalizeInvite(code)),
                  isNull(users.shadowBannedAt),
                  visibleViewer(viewer),
                ),
              ),
          )
          .pipe(Effect.orDie);
        if (!result) return yield* Effect.fail(invalidInvite());
        const { memberId, ...board } = result;
        return { ...board, member: memberId !== null };
      }),

      join: Effect.fn("BoardService.join")(function* (viewer, code) {
        const normalized = normalizeInvite(code);
        // Check the code and add membership in one statement, including repeat joins.
        const [result] = yield* database
          .use((db) =>
            db.all<{ id: string }>(sql`
              insert into board_members (board_id, user_id)
              select b.id, ${viewer} from private_boards b
              join users u on u.id = b.owner_id
              where b.invite_code = ${normalized} and u.shadow_banned_at is null and ${visibleViewer(viewer)}
              on conflict (board_id, user_id) do update set user_id = excluded.user_id
              returning board_id as id
            `),
          )
          .pipe(Effect.orDie);
        if (!result) return yield* Effect.fail(invalidInvite());
        return result;
      }),

      manage: Effect.fn("BoardService.manage")(function* (viewer, id, command) {
        const owned = and(eq(boards.id, id), eq(boards.ownerId, viewer), visibleViewer(viewer));
        const changed = yield* database
          .use(async (db) => {
            switch (command.action) {
              case "rotate":
                return db
                  .update(boards)
                  .set({ inviteCode: inviteCode() })
                  .where(owned)
                  .returning({ id: boards.id });
              case "delete":
                return db.delete(boards).where(owned).returning({ id: boards.id });
              case "leave":
                return db
                  .delete(members)
                  .where(
                    and(
                      eq(members.userId, viewer),
                      inArray(
                        members.boardId,
                        db
                          .select({ id: boards.id })
                          .from(boards)
                          .where(and(eq(boards.id, id), ne(boards.ownerId, viewer))),
                      ),
                    ),
                  )
                  .returning({ id: members.boardId });
              case "remove": {
                const target = db
                  .select({ id: users.id })
                  .from(users)
                  .where(and(eq(users.login, command.login), ne(users.id, viewer)));
                // Invalidate the old code atomically so a removed member can't rejoin with it.
                const isMember = db
                  .select({ id: members.userId })
                  .from(members)
                  .where(and(eq(members.boardId, id), inArray(members.userId, target)));
                const [, removed] = await db.batch([
                  db
                    .update(boards)
                    .set({ inviteCode: inviteCode() })
                    .where(and(owned, exists(isMember))),
                  db
                    .delete(members)
                    .where(
                      and(
                        inArray(members.userId, target),
                        inArray(
                          members.boardId,
                          db.select({ id: boards.id }).from(boards).where(owned),
                        ),
                      ),
                    )
                    .returning({ id: members.boardId }),
                ]);
                return removed;
              }
            }
          })
          .pipe(Effect.orDie);
        if (!changed.length) return yield* Effect.fail(new Forbidden());
      }),
    });
  }),
);

export { BoardService, BoardServiceLive };
