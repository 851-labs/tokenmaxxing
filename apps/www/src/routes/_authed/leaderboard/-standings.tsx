import { CrownSimple } from "@phosphor-icons/react/ssr";
import { Link } from "@tanstack/react-router";
import type { BoardStandings, LeaderboardMetric } from "@tokenmaxxing/api-contract";

import { AnimatedNumber } from "../../../components/animated-value";
import { StatCard } from "../../../components/stat-card";
import { Avatar } from "../../../components/ui/avatar";
import { cn } from "../../../lib/cn";
import { formatInteger, formatTokens, formatUsd } from "../../../lib/format";

interface StandingsProps {
  entries: BoardStandings["entries"];
  login: string;
  owner: string;
  metric: LeaderboardMetric;
}

function Standings({ entries: rows, login, owner, metric }: StandingsProps) {
  const tokens = metric === "tokens";
  const key = tokens ? "totalTokens" : "spendUsd";
  const totalTokens = rows.reduce((sum, row) => sum + row.totalTokens, 0);
  const spend = rows.reduce((sum, row) => sum + row.spendUsd, 0);
  const total = tokens ? totalTokens : spend;
  const mine = rows.findIndex((row) => row.user.login === login);
  const rank = (i: number) => (rows[i]?.activeDays ? "#" + formatInteger(i + 1) : "—");
  return (
    <>
      <div className="grid grid-cols-2 gap-px bg-border lg:grid-cols-4">
        <StatCard label="Your rank" value={rank(mine)} />
        <StatCard
          label={tokens ? "Your tokens" : "Your spend"}
          value={<AnimatedNumber kind={tokens ? "tokens" : "usd"} value={rows[mine]?.[key] ?? 0} />}
        />
        <StatCard
          label="Group tokens"
          value={<AnimatedNumber kind="tokens" value={totalTokens} />}
        />
        <StatCard label="Group spend" value={<AnimatedNumber kind="usd" value={spend} />} />
      </div>
      <table aria-label="Standings" className="w-full table-fixed text-left text-sm">
        <thead className="border-y border-border bg-muted/50 font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
          <tr>
            <th scope="col" className="w-10 py-2 pl-3 font-normal sm:w-20 sm:pl-6">
              <span className="sm:hidden">#</span>
              <span className="hidden sm:inline">Rank</span>
            </th>
            <th scope="col" className="py-2 font-normal">
              Member
            </th>
            <th scope="col" className="hidden w-[22%] py-2 font-normal md:table-cell">
              Group share
            </th>
            <th scope="col" className="hidden w-[15%] py-2 text-right font-normal md:table-cell">
              Active days
            </th>
            <th scope="col" className="hidden w-[15%] py-2 text-right font-normal sm:table-cell">
              {tokens ? "Spend" : "Tokens"}
            </th>
            <th
              scope="col"
              aria-sort="descending"
              className="w-24 py-2 pr-3 text-right font-normal sm:w-[18%] sm:pr-6"
            >
              {tokens ? "Tokens" : "Spend"} ↓
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const user = row.user;
            const self = user.login === login;
            const share = total ? row[key] / total : 0;
            return (
              <tr
                key={user.login}
                className={cn(
                  "border-b border-border",
                  self ? "bg-accent/[0.065]" : "hover:bg-muted/35",
                )}
              >
                <td
                  className={cn(
                    "py-3 pl-3 font-mono text-xs sm:pl-6",
                    self ? "text-recap-accent" : "text-muted-foreground",
                  )}
                >
                  {rank(i)}
                </td>
                <th scope="row" className="py-3 pr-1 font-normal">
                  <div className="flex min-w-0 items-center gap-2 sm:gap-3">
                    <Link
                      to="/$user"
                      params={{ user: user.login }}
                      className="flex min-w-0 items-center gap-2 hover:underline sm:gap-3"
                    >
                      <Avatar size={26} src={user.avatarUrl} />
                      <span className="truncate">{user.login}</span>
                    </Link>
                    {user.login === owner && (
                      <CrownSimple
                        aria-label="Board owner"
                        weight="fill"
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                    )}
                    {self && <span className="text-xs text-recap-accent">You</span>}
                  </div>
                </th>
                <td className="hidden md:table-cell">
                  <div className="flex items-center gap-4">
                    <div aria-hidden="true" className="h-1.5 grow bg-border">
                      <div
                        className={cn("h-full", self ? "bg-accent" : "bg-muted-foreground/75")}
                        style={{ width: share * 100 + "%" }}
                      />
                    </div>
                    <span className="w-12 text-right font-mono text-xs text-muted-foreground">
                      {(share * 100).toFixed(1)}%
                    </span>
                  </div>
                </td>
                <td className="hidden text-right font-mono text-muted-foreground md:table-cell">
                  {row.activeDays}
                </td>
                <td className="hidden text-right font-mono text-muted-foreground sm:table-cell">
                  {tokens ? formatUsd(row.spendUsd) : formatTokens(row.totalTokens)}
                </td>
                <td
                  className="pr-3 text-right font-mono sm:pr-6"
                  title={formatInteger(row.totalTokens) + " tokens"}
                >
                  {tokens ? formatTokens(row.totalTokens) : formatUsd(row.spendUsd)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
export { Standings };
