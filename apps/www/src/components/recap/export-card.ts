import regular from "@fontsource/geist-sans/files/geist-sans-latin-400-normal.woff2?inline";
import medium from "@fontsource/geist-sans/files/geist-sans-latin-500-normal.woff2?inline";
import semibold from "@fontsource/geist-sans/files/geist-sans-latin-600-normal.woff2?inline";
import { avatarFetchUrl, responseImageDataUrl } from "../../lib/favicon-svg";
import { getIdenticonGrid, type RecapSummary } from "../../lib/recap";
import { SITE_NAME } from "../../lib/site";

// Lay out the slide at 3:4 before rasterizing it to 1080 × 1440.
const width = 432;
const height = 576;
const pixelRatio = 2.5;

// A standalone SVG has no access to the page's styles or external font files.
function slideStyles() {
  for (const sheet of Array.from(document.styleSheets)) {
    if (sheet.href && new URL(sheet.href).origin !== location.origin) continue;
    const rules = Array.from(sheet.cssRules);
    if (!rules.some((rule) => rule instanceof CSSStyleRule && rule.selectorText === ".tm-stage"))
      continue;
    const css = rules
      .filter((rule) => !(rule instanceof CSSFontFaceRule))
      .map((rule) => rule.cssText)
      .join("\n");
    const fonts = [regular, medium, semibold]
      .map(
        (url, i) =>
          `@font-face {font-family:"Geist Sans";font-weight:${400 + i * 100};src:url("${url}") format("woff2")}`,
      )
      .join("\n");
    return `${css}\n${fonts}
      * { animation:none!important; transition:none!important }
      .tm-stage { width:100%; height:100%; border:none; box-shadow:none; font-family:"Geist Sans",sans-serif; color:var(--foreground) }
      .tm-card { inset:0 0 56px; padding:24px; overflow:hidden }
      footer { position:absolute; bottom:0; width:100%; height:56px; display:flex; align-items:center; gap:8px; padding-inline:24px; border-top:1px solid var(--border); font-size:13px; font-weight:600 }
      footer img {width:24px;height:24px}
      footer span {min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
      footer small {margin-left:auto;font-size:12px;color:var(--muted-foreground);font-weight:500}`;
  }
  return null;
}

async function avatarData(summary: RecapSummary) {
  const url = summary.avatarUrl && avatarFetchUrl(summary.avatarUrl);
  if (url) {
    const image = await fetch(url, { signal: AbortSignal.timeout(2500) })
      .then(responseImageDataUrl)
      .catch(() => null);
    if (image) return image;
  }
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 100;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#f06400";
  getIdenticonGrid(summary.login).forEach((row, y) =>
    row.forEach((filled, x) => {
      if (filled) ctx.fillRect(x * 20, y * 20, 20, 20);
    }),
  );
  return canvas.toDataURL();
}

// Clone only the slide body. Use each counter's final value even on a mid-animation save.
function snapshotSlide(slide: HTMLElement, login: string, avatar: string | null) {
  const stage = document.createElement("div");
  stage.className = "tm-stage";
  const content = slide.cloneNode(true) as HTMLElement;
  content.removeAttribute("data-leaving");
  content.removeAttribute("inert");
  for (const node of content.querySelectorAll<HTMLElement>("[data-count]")) {
    node.textContent = node.dataset.count ?? "";
  }
  const footer = document.createElement("footer");
  if (avatar) {
    const icon = document.createElement("img");
    icon.src = avatar;
    footer.append(icon);
  }
  for (const image of content.querySelectorAll("img")) {
    if (avatar) image.src = avatar;
    else image.remove();
  }
  const name = document.createElement("span");
  name.textContent = `@${login}`;
  const site = document.createElement("small");
  site.textContent = SITE_NAME;
  footer.append(name, site);
  stage.append(content, footer);
  return stage;
}

async function renderSlide(slide: HTMLElement, summary: RecapSummary) {
  const css = slideStyles();
  if (!css) return null;
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  const stage = snapshotSlide(slide, summary.login, await avatarData(summary));
  const style = document.createElement("style");
  style.textContent = css;
  stage.prepend(style);
  const body = new XMLSerializer().serializeToString(stage);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${body}</foreignObject></svg>`;
  const image = new Image();
  image.style.colorScheme = scheme;
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = width * pixelRatio;
  canvas.height = height * pixelRatio;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
}

async function downloadSlide(slide: HTMLElement, summary: RecapSummary) {
  const blob = await renderSlide(slide, summary);
  if (!blob) return false;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `tokenmaxxing-${summary.year}-${summary.login}-${slide.dataset.card}.png`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  return true;
}

export { downloadSlide, snapshotSlide };
