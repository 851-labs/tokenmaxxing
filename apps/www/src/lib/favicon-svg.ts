import emberDataUrl from "../../public/favicon.png?inline";
import { escapeXml } from "./xml";

const FAVICON_LAYOUT = {
  avatar: { notchGap: 5, size: 40, x: 24, y: 24 },
  canvasSize: 64,
  tile: { radius: 8, profileMarkSize: 36 },
} as const;

const TILE_CLIP_PATH = buildTileClipPath();

const FAVICON_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=3600";
const TRANSIENT_FAVICON_CACHE_CONTROL = "public, max-age=30, stale-while-revalidate=300";
const MAX_AVATAR_BYTES = 64 * 1024;
const AVATAR_FETCH_SIZE = 64;
const SUPPORTED_AVATAR_TYPES = new Set([
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

type FaviconSource = "default" | "fallback" | "profile";
type FaviconFallbackReason =
  | "avatar-fetch-failed"
  | "avatar-response-rejected"
  | "avatar-url-rejected"
  | "identity-load-failed";

function buildTileClipPath(): string {
  const { avatar, canvasSize, tile } = FAVICON_LAYOUT;
  const avatarCenter = avatar.x + avatar.size / 2;
  const notchRadius = avatar.size / 2 + avatar.notchGap;
  const shoulderStart = avatarCenter - notchRadius - 2;
  const arcStartX = avatarCenter + (notchRadius * 3) / 5;
  const arcStartY = avatarCenter - (notchRadius * 4) / 5;
  const arcEndX = arcStartY;
  const arcEndY = arcStartX;

  return [
    `M${tile.radius} 0H${canvasSize - tile.radius}`,
    `Q${canvasSize} 0 ${canvasSize} ${tile.radius}`,
    `V${shoulderStart}`,
    `C${canvasSize} ${shoulderStart + 6} ${arcStartX + 4} ${arcStartY + 1} ${arcStartX} ${arcStartY}`,
    `A${notchRadius} ${notchRadius} 0 0 0 ${arcEndX} ${arcEndY}`,
    `C${arcEndX + 1} ${arcEndY + 4} ${shoulderStart + 6} ${canvasSize} ${shoulderStart} ${canvasSize}`,
    `H${tile.radius}`,
    `Q0 ${canvasSize} 0 ${canvasSize - tile.radius}`,
    `V${tile.radius}`,
    `Q0 0 ${tile.radius} 0Z`,
  ].join("");
}

function buildFaviconSvg(avatarDataUrl: string | null): string {
  const { avatar, canvasSize, tile } = FAVICON_LAYOUT;
  const avatarCenterX = avatar.x + avatar.size / 2;
  const avatarCenterY = avatar.y + avatar.size / 2;
  const avatarMarkup =
    avatarDataUrl === null
      ? ""
      : `<image id="avatar" href="${escapeXml(avatarDataUrl)}" x="${avatar.x}" y="${avatar.y}" width="${avatar.size}" height="${avatar.size}" preserveAspectRatio="xMidYMid slice" clip-path="url(#avatar-clip)"/>`;
  // Position the full Double X above the avatar notch on profile pages.
  const size = avatarDataUrl === null ? canvasSize : tile.profileMarkSize;
  const tileClipMarkup =
    avatarDataUrl === null
      ? `<rect width="${canvasSize}" height="${canvasSize}" rx="${tile.radius}"/>`
      : `<path d="${TILE_CLIP_PATH}"/>`;

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasSize}" height="${canvasSize}" viewBox="0 0 ${canvasSize} ${canvasSize}">`,
    "<defs>",
    `<clipPath id="tile-clip">${tileClipMarkup}</clipPath>`,
    `<clipPath id="avatar-clip"><circle cx="${avatarCenterX}" cy="${avatarCenterY}" r="${avatar.size / 2}"/></clipPath>`,
    "</defs>",
    '<g clip-path="url(#tile-clip)">',
    avatarDataUrl === null
      ? ""
      : `<rect width="${canvasSize}" height="${canvasSize}" fill="#151419"/>`,
    `<image id="ember" href="${emberDataUrl}" width="${size}" height="${size}"/>`,
    "</g>",
    avatarMarkup,
    "</svg>",
  ].join("");
}

async function responseImageDataUrl(response: Response): Promise<string | null> {
  if (!response.ok) {
    return null;
  }

  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType === undefined || !SUPPORTED_AVATAR_TYPES.has(contentType)) {
    return null;
  }

  const contentLengthHeader = response.headers.get("content-length");
  const contentLength = contentLengthHeader === null ? null : Number(contentLengthHeader);
  if (
    contentLength !== null &&
    Number.isFinite(contentLength) &&
    contentLength > MAX_AVATAR_BYTES
  ) {
    return null;
  }

  const bytes = await readBoundedBytes(response, MAX_AVATAR_BYTES);
  if (bytes === null || bytes.length === 0 || !hasExpectedImageSignature(bytes, contentType)) {
    return null;
  }

  return `data:${contentType};base64,${bytesToBase64(bytes)}`;
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return null;
  }

  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    length += value.byteLength;
    if (length > maxBytes) {
      await reader.cancel("avatar exceeds favicon byte limit");
      return null;
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function avatarFetchUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    return null;
  }

  if (url.hostname === "avatars.githubusercontent.com") {
    url.searchParams.set("s", String(AVATAR_FETCH_SIZE));
    return url.toString();
  }

  if (url.hostname === "googleusercontent.com" || url.hostname.endsWith(".googleusercontent.com")) {
    url.pathname = url.pathname.replace(/=s\d+(?:-c)?$/, `=s${AVATAR_FETCH_SIZE}-c`);
    return url.toString();
  }

  return null;
}

function hasExpectedImageSignature(bytes: Uint8Array, contentType: string): boolean {
  switch (contentType) {
    case "image/avif":
      return ascii(bytes, 4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(bytes, 8, 12));
    case "image/gif":
      return ["GIF87a", "GIF89a"].includes(ascii(bytes, 0, 6));
    case "image/jpeg":
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/png":
      return (
        bytes[0] === 0x89 &&
        ascii(bytes, 1, 4) === "PNG" &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      );
    case "image/webp":
      return ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP";
    default:
      return false;
  }
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

function faviconSvgResponse(
  svg: string,
  cacheControl: string,
  source: FaviconSource,
  fallbackReason?: FaviconFallbackReason,
): Response {
  const headers = new Headers({
    "cache-control": cacheControl,
    "content-security-policy": "default-src 'none'; img-src data:",
    "content-type": "image/svg+xml; charset=utf-8",
    "x-favicon-source": source,
  });
  if (fallbackReason !== undefined) {
    headers.set("x-favicon-fallback", fallbackReason);
  }

  return new Response(svg, {
    headers,
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }

  return btoa(binary);
}

export {
  buildFaviconSvg,
  avatarFetchUrl,
  FAVICON_LAYOUT,
  faviconSvgResponse,
  TILE_CLIP_PATH,
  MAX_AVATAR_BYTES,
  FAVICON_CACHE_CONTROL,
  responseImageDataUrl,
  TRANSIENT_FAVICON_CACHE_CONTROL,
};

export type { FaviconFallbackReason, FaviconSource };
