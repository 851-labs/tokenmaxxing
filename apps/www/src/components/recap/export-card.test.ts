import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { buildRecapSummary } from "../../lib/recap";
import { renderRecapCardPng } from "./export-card";

it.each(["og", "square", "story"] as const)(
  "draws the rank once and the year only in the %s footer",
  async (format) => {
    const text: string[] = [];
    const canvas = {
      getContext: () => ({
        beginPath() {},
        fillRect() {},
        fillText(value: string) {
          text.push(value);
        },
        lineTo() {},
        moveTo() {},
        scale() {},
        stroke() {},
        strokeRect() {},
      }),
      toBlob: (done: BlobCallback) => done(new Blob()),
    };
    vi.stubGlobal("document", { createElement: () => canvas });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    const summary = buildRecapSummary(
      { avatarUrl: null, login: "alice" },
      {
        days: [
          { date: "2026-01-02", key: "model", outputTokens: 10, spendUsd: 3, totalTokens: 40 },
        ],
        leaderboardRank: 58,
        range: { firstDate: "2026-01-01", lastDate: "2026-12-31" },
      },
      2026,
    );
    await renderRecapCardPng(summary, "dark", format);

    expect(text.slice(0, 2)).toEqual(["alice", "TOTAL SPEND"]);
    expect(text.slice(5, 7)).toEqual(["ANNUAL SPEND RANK", "#58"]);
    expect(text.filter((label) => label.includes("#"))).toEqual(["#58"]);
    expect(text.filter((label) => label.includes("2026"))).toEqual(["2026 Recap"]);
    expect(text.slice(-2)).toEqual(["tokenmaxxing.sh/alice", "2026 Recap"]);
  },
);
