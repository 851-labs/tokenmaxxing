import { avatarFetchUrl } from "../../lib/favicon-svg";
import { DEFAULT_FAVICON_URL } from "../../lib/favicon";
import { formatInteger, formatTokens, formatUsd } from "../../lib/format";
import { SITE_NAME } from "../../lib/site";
import { getIdenticonGrid, getSeriesLegendModels, type WrappedSummary } from "../../lib/wrapped";

type CardFinish = "dark" | "light";
type CardFormat = "og" | "square" | "story";

interface Palette {
  accent: string;
  bg: string;
  border: string;
  cardBg: string;
  fg: string;
  muted: string;
}

const FINISH_PALETTES: Record<CardFinish, Palette> = {
  dark: {
    accent: "#f06400",
    bg: "#101116",
    border: "#282a34",
    cardBg: "#15161d",
    fg: "#ecece8",
    muted: "#8b8d98",
  },
  light: {
    accent: "#e55d00",
    bg: "#fcfcfa",
    border: "#e2e1dc",
    cardBg: "#f5f4f0",
    fg: "#1a1b20",
    muted: "#6b6d76",
  },
};

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const timer = window.setTimeout(() => resolve(null), 2500);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

async function renderWrappedCardPng(
  summary: WrappedSummary,
  finish: CardFinish,
  format: CardFormat,
): Promise<Blob | null> {
  const width = format === "og" ? 1200 : 1080;
  const height = format === "og" ? 630 : format === "story" ? 1920 : 1080;
  const dpr = 2;

  const canvas = document.createElement("canvas");
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  const ctx = canvas.getContext("2d");
  if (ctx === null) {
    return null;
  }

  ctx.scale(dpr, dpr);
  const p = FINISH_PALETTES[finish];

  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, width, height);

  const headerH = format === "og" ? 72 : 84;
  const footerH = format === "og" ? 56 : 68;
  const padX = format === "og" ? 36 : 44;

  ctx.strokeStyle = p.border;
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, width - 1, height - 1);

  const line = (x1: number, y1: number, x2: number, y2: number) => {
    ctx.beginPath();
    ctx.moveTo(x1 + 0.5, y1 + 0.5);
    ctx.lineTo(x2 + 0.5, y2 + 0.5);
    ctx.stroke();
  };

  line(0, headerH, width, headerH);
  line(0, height - footerH, width, height - footerH);

  const avatarUrl = summary.avatarUrl && avatarFetchUrl(summary.avatarUrl);
  const [icon, avatar] = await Promise.all([
    loadImage(DEFAULT_FAVICON_URL),
    avatarUrl ? loadImage(avatarUrl) : null,
  ]);
  if (icon !== null) {
    ctx.drawImage(icon, padX, (headerH - 32) / 2, 32, 32);
  }

  ctx.fillStyle = p.fg;
  ctx.font = '600 20px "Geist Sans", system-ui, sans-serif';
  ctx.textBaseline = "middle";
  ctx.fillText(SITE_NAME, padX + 44, headerH / 2);

  ctx.fillStyle = p.muted;
  ctx.font = '500 14px "Geist Sans", system-ui, sans-serif';
  ctx.textAlign = "right";
  ctx.fillText(`${summary.year} Wrapped`, width - padX, headerH / 2);
  ctx.textAlign = "left";

  const identityH = format === "og" ? 100 : 120;
  const contentTop = headerH;
  line(0, contentTop + identityH, width, contentTop + identityH);

  const avSize = format === "og" ? 52 : 60;
  const avX = padX;
  const avY = contentTop + (identityH - avSize) / 2;

  if (avatar !== null) {
    ctx.drawImage(avatar, avX, avY, avSize, avSize);
    ctx.strokeStyle = p.border;
    ctx.strokeRect(avX + 0.5, avY + 0.5, avSize - 1, avSize - 1);
  } else {
    ctx.fillStyle = p.cardBg;
    ctx.fillRect(avX, avY, avSize, avSize);
    ctx.strokeStyle = p.border;
    ctx.strokeRect(avX + 0.5, avY + 0.5, avSize - 1, avSize - 1);
    const grid = getIdenticonGrid(summary.login);
    const innerPad = Math.round(avSize * 0.16);
    const cellSize = (avSize - innerPad * 2) / 5;
    ctx.fillStyle = p.accent;
    for (let row = 0; row < 5; row += 1) {
      for (let col = 0; col < 5; col += 1) {
        if (grid[row]?.[col] === true) {
          ctx.fillRect(
            avX + innerPad + col * cellSize,
            avY + innerPad + row * cellSize,
            Math.ceil(cellSize),
            Math.ceil(cellSize),
          );
        }
      }
    }
  }

  ctx.fillStyle = p.fg;
  ctx.font = `600 ${format === "og" ? 30 : 34}px "Geist Sans", system-ui, sans-serif`;
  ctx.fillText(
    summary.login,
    avX + avSize + 20,
    avY + avSize / 2 - 9,
    width - 2 * padX - avSize - 20,
  );

  const subtitle =
    summary.leaderboardRank === null
      ? `${summary.year}`
      : `30-day rank #${formatInteger(summary.leaderboardRank)} · ${summary.year}`;
  ctx.fillStyle = p.muted;
  ctx.font = '500 14px "Geist Sans", system-ui, sans-serif';
  ctx.fillText(subtitle, avX + avSize + 20, avY + avSize / 2 + 18);

  const gridTop = contentTop + identityH;
  const topModelName = summary.models[0]?.model ?? "—";
  const metrics = [
    { label: "TOTAL SPEND", value: formatUsd(summary.totalSpendUsd) },
    { label: "TOTAL TOKENS", value: formatTokens(summary.totalTokens) },
    { label: "ALL-TIME SESSIONS", value: formatInteger(summary.lifetimeSessions) },
    { label: "TOP SPEND MODEL", value: topModelName },
    {
      label: "LONGEST STREAK",
      value: `${summary.longestStreakDays} ${summary.longestStreakDays === 1 ? "day" : "days"}`,
    },
    { label: "ACTIVE DAYS", value: formatInteger(summary.activeDays) },
  ];

  const cols = format === "og" ? 3 : 2;
  const rows = Math.ceil(metrics.length / cols);
  const cellW = width / cols;
  const cellH = format === "og" ? 120 : format === "story" ? 190 : 140;

  for (let index = 0; index < metrics.length; index += 1) {
    const metric = metrics[index]!;
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = col * cellW;
    const y = gridTop + row * cellH;

    if (col > 0) {
      line(x, y, x, y + cellH);
    }
    if (row > 0) {
      line(x, y, x + cellW, y);
    }

    ctx.fillStyle = p.muted;
    ctx.font = '500 12px "Geist Sans", system-ui, sans-serif';
    ctx.fillText(metric.label, x + padX, y + 36);

    ctx.fillStyle = p.fg;
    ctx.font = `600 ${format === "og" ? 28 : 34}px "Geist Sans", system-ui, sans-serif`;
    ctx.fillText(metric.value, x + padX, y + 80, cellW - 2 * padX);
  }

  const afterGridY = gridTop + rows * cellH;
  line(0, afterGridY, width, afterGridY);

  const chartBottom = height - footerH;
  const chartH = chartBottom - afterGridY;

  if (chartH > 96 && summary.dailySeries.length > 0) {
    ctx.fillStyle = p.fg;
    ctx.font = '500 14px "Geist Sans", system-ui, sans-serif';
    ctx.fillText("Daily spend", padX, afterGridY + 28);

    const legendModels = getSeriesLegendModels(summary.dailySeries).slice(0, 5);
    const legendY = chartBottom - 22;
    const legendWidth = (width - 2 * padX) / legendModels.length;
    let legendX = padX;
    for (const entry of legendModels) {
      ctx.fillStyle = entry.color;
      ctx.fillRect(legendX, legendY - 4, 8, 8);
      ctx.fillStyle = p.muted;
      ctx.font = '400 12px "Geist Sans", system-ui, sans-serif';
      ctx.fillText(entry.model, legendX + 14, legendY, legendWidth - 28);
      legendX += legendWidth;
    }

    const barAreaX = padX;
    const barAreaW = width - padX * 2;
    const barAreaTop = afterGridY + 48;
    const barAreaH = Math.max(24, legendY - 22 - barAreaTop);
    const maxUsd = Math.max(...summary.dailySeries.map((day) => day.totalUsd), 1);
    const step = barAreaW / summary.dailySeries.length;
    const barW = Math.min(40, step * 0.72);

    for (let idx = 0; idx < summary.dailySeries.length; idx += 1) {
      const day = summary.dailySeries[idx]!;
      if (day.totalUsd <= 0) {
        continue;
      }
      let yCursor = barAreaTop + barAreaH;
      const x = barAreaX + idx * step + (step - barW) / 2;
      for (const seg of day.segments) {
        const segH = (seg.usd / maxUsd) * barAreaH;
        ctx.fillStyle = seg.color;
        ctx.fillRect(x, yCursor - segH, barW, segH);
        yCursor -= segH;
      }
    }
  }

  ctx.fillStyle = p.muted;
  ctx.font = '400 13px "Geist Mono", monospace';
  ctx.fillText(`${SITE_NAME}/${summary.login}`, padX, height - footerH / 2);

  if (summary.leaderboardRank !== null) {
    ctx.textAlign = "right";
    ctx.font = '400 13px "Geist Sans", system-ui, sans-serif';
    ctx.fillText(
      `30-day rank #${formatInteger(summary.leaderboardRank)}`,
      width - padX,
      height - footerH / 2,
    );
    ctx.textAlign = "left";
  }

  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

export { renderWrappedCardPng };
export type { CardFinish, CardFormat };
