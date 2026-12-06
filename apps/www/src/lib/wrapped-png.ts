import { assignModelColors } from "../components/charts/model-colors";
import { avatarFetchUrl } from "./favicon-svg";
import { formatInteger, formatMonthLong, formatPercent, formatTokens, formatUsd } from "./format";
import { barPercent, peakBar, wrappedWeekdayName, type WrappedRecap } from "./wrapped";

async function loadAvatar(avatarUrl: string | null): Promise<ImageBitmap | null> {
  const url = avatarUrl === null ? null : avatarFetchUrl(avatarUrl);
  if (url === null) return null;
  try {
    const response = await fetch(url, {
      credentials: "omit",
      signal: AbortSignal.timeout(2500),
    });
    return response.ok ? await createImageBitmap(await response.blob()) : null;
  } catch {
    return null;
  }
}

async function downloadWrappedPng(
  recap: WrappedRecap,
  label: string,
  slug: string,
  avatarUrl: string | null,
) {
  const canvas = document.createElement("canvas");
  canvas.width = 1240;
  canvas.height = 720;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("PNG export is unavailable.");

  const theme = getComputedStyle(document.documentElement);
  const background = theme.getPropertyValue("--background");
  const foreground = theme.getPropertyValue("--foreground");
  const muted = theme.getPropertyValue("--muted-foreground");
  const border = theme.getPropertyValue("--border");
  const track = theme.getPropertyValue("--muted");
  const accent = theme.getPropertyValue("--accent");
  const [avatar] = await Promise.all([
    loadAvatar(avatarUrl),
    Promise.allSettled(
      [400, 600].map((weight) => document.fonts.load(`${weight} 32px "Geist Sans"`)),
    ),
  ]);

  function font(size: number, weight = 400) {
    return `${weight} ${size}px "Geist Sans", sans-serif`;
  }

  ctx.fillStyle = background;
  ctx.fillRect(0, 0, 1240, 720);
  ctx.strokeStyle = border;
  ctx.lineWidth = 2;
  ctx.strokeRect(20, 20, 1200, 680);

  ctx.save();
  ctx.beginPath();
  ctx.arc(100, 92, 40, 0, 2 * Math.PI);
  ctx.clip();
  if (avatar !== null) {
    const edge = Math.min(avatar.width, avatar.height);
    ctx.drawImage(
      avatar,
      (avatar.width - edge) / 2,
      (avatar.height - edge) / 2,
      edge,
      edge,
      60,
      52,
      80,
      80,
    );
    avatar.close();
  } else if (slug === "community") {
    ctx.fillStyle = track;
    ctx.fillRect(60, 52, 80, 80);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.strokeRect(80, 85, 40, 10);
    ctx.strokeRect(83, 95, 34, 20);
    ctx.beginPath();
    ctx.moveTo(100, 115);
    ctx.lineTo(100, 85);
    ctx.bezierCurveTo(76, 84, 89, 62, 100, 85);
    ctx.bezierCurveTo(111, 62, 124, 84, 100, 85);
    ctx.stroke();
  } else {
    ctx.fillStyle = track;
    ctx.fillRect(60, 52, 80, 80);
    ctx.fillStyle = foreground;
    ctx.font = font(32, 600);
    ctx.textAlign = "center";
    ctx.fillText(label.replace(/^@/, "").slice(0, 1).toUpperCase(), 100, 104);
  }
  ctx.restore();

  ctx.fillStyle = foreground;
  ctx.font = font(40, 600);
  ctx.fillText(label.replace(/^@/, ""), 164, 107, 660);
  ctx.textAlign = "right";
  ctx.font = font(28, 600);
  ctx.fillText("tokenmaxxing.sh", 1180, 86);
  ctx.fillStyle = muted;
  ctx.font = font(22);
  ctx.fillText(`Wrapped ${recap.year}`, 1180, 122);
  ctx.textAlign = "left";

  const peak = peakBar(recap.months);
  const weekday = peakBar(recap.weekdays);
  ctx.strokeRect(20, 160, 1200, 145);
  ctx.fillStyle = accent;
  ctx.fillRect(60, 190, 5, 85);
  ctx.fillStyle = muted;
  ctx.font = font(20, 600);
  ctx.fillText("TOKENS THIS YEAR", 82, 205);
  ctx.fillStyle = foreground;
  ctx.font = font(72, 600);
  ctx.fillText(formatTokens(recap.totalTokens), 82, 274);

  if (peak !== null) {
    const monthKey = String(recap.months.indexOf(peak) + 1).padStart(2, "0");
    ctx.fillStyle = foreground;
    ctx.font = font(33, 600);
    ctx.fillText(formatMonthLong(`${recap.year}-${monthKey}`), 750, 222);
    ctx.fillStyle = muted;
    ctx.font = font(23);
    ctx.fillText(
      `Peak month · ${formatPercent((peak.value / recap.totalTokens) * 100)} of tokens`,
      750,
      261,
    );
  }

  const facts = [
    { label: "Spend", value: formatUsd(recap.spendUsd) },
    { label: "Active days", value: formatInteger(recap.activeDays) },
    { label: "Longest streak", value: `${formatInteger(recap.longestStreak)} days` },
    { label: "Top weekday", value: weekday ? wrappedWeekdayName(recap.weekdays, weekday) : "—" },
  ];

  for (const [index, fact] of facts.entries()) {
    const x = 20 + index * 300;
    ctx.strokeRect(x, 305, 300, 91);
    ctx.fillStyle = muted;
    ctx.font = font(18, 600);
    ctx.fillText(fact.label.toUpperCase(), x + 40, 338);
    ctx.fillStyle = foreground;
    ctx.font = font(32, 600);
    ctx.fillText(fact.value, x + 40, 375);
  }

  const modelNames = recap.models.map((model) => model.label);
  const colors = assignModelColors([modelNames]);
  ctx.fillStyle = foreground;
  ctx.font = font(23, 600);
  ctx.fillText("Monthly tokens", 60, 446);
  if (recap.models[0]) {
    ctx.textAlign = "right";
    ctx.fillText(`Top model · ${recap.models[0].label}`, 1180, 446, 780);
    ctx.textAlign = "left";
  }
  let hasOther = false;
  for (const [index, bar] of recap.months.entries()) {
    const x = 60 + index * 94;
    const height = barPercent(bar, peak?.value ?? 0) * 1.28;
    ctx.fillStyle = track;
    ctx.fillRect(x, 476, 84, 128);
    let y = 604;
    for (const model of modelNames) {
      const tokens = recap.monthlyModels[index]?.get(model) ?? 0;
      const segment = Math.min(
        y - 604 + height,
        barPercent({ label: model, value: tokens }, peak?.value ?? 0) * 1.28,
      );
      ctx.fillStyle = colors.get(model) ?? accent;
      ctx.fillRect(x, y - segment, 84, segment);
      y -= segment;
    }
    ctx.fillStyle = muted;
    const otherHeight = Math.max(0, y - 604 + height);
    hasOther ||= otherHeight > 0.01;
    ctx.fillRect(x, 604 - height, 84, otherHeight);
    ctx.fillStyle = muted;
    ctx.font = font(20);
    ctx.textAlign = "center";
    ctx.fillText(bar.label, x + 42, 632);
  }

  ctx.textAlign = "left";
  ctx.font = font(17);
  const legend = hasOther ? [...modelNames, "Other"] : modelNames;
  for (const [index, model] of legend.entries()) {
    const x = 60 + (index % 3) * 375;
    const y = 650 + Math.floor(index / 3) * 24;
    ctx.fillStyle = colors.get(model) ?? muted;
    ctx.fillRect(x, y, 12, 12);
    ctx.fillStyle = foreground;
    ctx.fillText(model, x + 20, y + 12, 345);
  }

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (blob === null) throw new Error("PNG export failed.");

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `tokenmaxxing-wrapped-${slug}-${recap.year}.png`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export { downloadWrappedPng };
