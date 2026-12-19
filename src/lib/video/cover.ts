import type { Phrase } from "../db/schema";
import { brandFonts, brandPalette } from "../brand-style";
import { languageInfo, type Language } from "../language";
import type { VideoBrand } from "./overlays";
import type { Range } from "./edit";

// The cover that goes out with a filmed Reel, made after the edit: a photo of you, or the best frame
// of the video (put in your office by the picture model when you ask), with your logo at the top left
// and the cover title stacked in a column beside you. One layout for every cover, so
// the profile grid reads as one brand.

export const COVER_SIZE = { width: 1080, height: 1920 } as const;
/** Survives the full 9:16 view, the 3:4 profile grid and the 1:1 feed crop, clear of the Reel buttons. */
export const COVER_SAFE = { left: 90, right: 990, top: 420, bottom: 1300 } as const;
/** Your logo at the top left, below the Reels header and inside the 3:4 profile grid crop. */
export const COVER_LOGO = { left: 112, top: 270, height: 110, maxWidth: 300 } as const;
export const COVER_LINES = { min: 1, max: 5 } as const;
export const COVER_LINE_LIMIT = 30;

export type CoverTitle = { lines: string[]; highlight: string; why?: string };

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

/** A title the AI or you wrote, made safe to draw: 1 to 5 non-empty lines, and a highlight that is really in one of them. */
export function cleanCoverTitle(title: { lines?: unknown; highlight?: unknown; why?: unknown }): CoverTitle | null {
  const lines = (Array.isArray(title.lines) ? title.lines : [])
    .map((line) => String(line ?? "").replace(/\s+/g, " ").trim().slice(0, COVER_LINE_LIMIT))
    .filter(Boolean)
    .slice(0, COVER_LINES.max);
  if (lines.length < COVER_LINES.min) return null;
  const wanted = String(title.highlight ?? "").trim();
  const highlight = wanted && lines.some((line) => line.includes(wanted)) ? wanted : "";
  const why = String(title.why ?? "").trim().slice(0, 200);
  return { lines, highlight, ...(why ? { why } : {}) };
}

/** Lines typed one per row, as on the cover form. */
export function coverTitleFromText(text: string, highlight: string): CoverTitle | null {
  return cleanCoverTitle({ lines: text.split(/\r?\n/), highlight });
}

/**
 * Shrinks the title until every line fits its column and the block ends inside the safe zone, never
 * below 72px. Runs in the page as soon as the fonts are in, before the studio takes the picture, and
 * leaves data-fits on the body for a check.
 */
const FIT_SCRIPT = `document.fonts.ready.then(() => {
  const block = document.getElementById('block');
  const head = block.querySelector('.head');
  let size = parseFloat(getComputedStyle(head).fontSize);
  const fits = () => [...head.querySelectorAll('.line')].every((line) => line.scrollWidth <= block.clientWidth + 1)
    && block.getBoundingClientRect().bottom <= ${COVER_SAFE.bottom + 1};
  while (!fits() && size > 72) { size -= 4; head.style.fontSize = size + 'px'; }
  document.body.dataset.fits = String(fits());
});`;

/**
 * The cover page, drawn by Chrome at 1080 × 1920. The picture fills the frame, with you on its right
 * half; the title is stacked in a column on the left, over the darker side, in every language: the
 * layout of the covers it was measured from.
 */
export function coverHtml(input: {
  title: CoverTitle;
  pictureSrc: string | null;
  logoSrc?: string | null;
  language: Language;
  brand: VideoBrand;
  columnWidth?: number;
}): string {
  const { title, pictureSrc, language, brand } = input;
  const logoSrc = input.logoSrc ?? null;
  const info = languageInfo(language);
  const fonts = brandFonts(language, brand.headingStyle);
  const colors = brandPalette(brand.colors);
  const fa = info.script === "arabic";
  const width = Math.min(640, Math.max(400, input.columnWidth ?? 470));
  const lines = title.lines
    .map((line) => {
      let html = escape(line);
      if (title.highlight && line.includes(title.highlight)) {
        const mark = escape(title.highlight);
        html = html.replace(mark, `<span class="hl">${mark}</span>`);
      }
      return `<div class="line">${html}</div>`;
    })
    .join("");
  return `<!doctype html><html lang="${language}" dir="${info.dir}"><head><meta charset="utf-8">
<link rel="stylesheet" href="${fonts.stylesheet}">
<style>
/* The shade is a neutral near-black, not the brand's dark colour, so a warm photo stays warm. */
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${COVER_SIZE.width}px;height:${COVER_SIZE.height}px;overflow:hidden;background:${colors.deep}}
body{position:relative;font-family:${fonts.display}}
.picture{position:absolute;inset:0;background:${pictureSrc ? `url("${pictureSrc}") center/cover` : colors.deep}}
.shade{position:absolute;inset:0;background:linear-gradient(90deg,rgba(8,8,9,.78) 0%,rgba(8,8,9,.55) 36%,rgba(8,8,9,0) 60%)}
.vline{position:absolute;left:56px;top:${COVER_LOGO.top}px;bottom:${COVER_SIZE.height - 1660}px;width:3px;background:${colors.cobalt};opacity:.8}
#block{position:absolute;left:112px;top:${COVER_SAFE.top}px;width:${width}px;text-align:left;direction:${info.dir}}
.head{color:${colors.canvas};font-weight:800;font-size:128px;line-height:${fa ? 1.32 : 1.08};letter-spacing:${fa ? 0 : "-0.015em"};text-shadow:0 2px 18px rgba(0,0,0,.45)}
.head .line{white-space:nowrap}
.logo{position:absolute;left:${COVER_LOGO.left}px;top:${COVER_LOGO.top}px;height:${COVER_LOGO.height}px;max-width:${COVER_LOGO.maxWidth}px;object-fit:contain;object-position:left top}
.hl{color:${colors.cobalt}}
.rule{width:84px;height:6px;border-radius:3px;background:${colors.amber};margin-top:56px;margin-right:auto;margin-left:0}
</style></head><body><div class="picture"></div><div class="shade"></div><div class="vline"></div>${logoSrc ? `<img class="logo" src="${logoSrc}" alt="">` : ""}
<div id="block"><div class="head">${lines}</div><div class="rule"></div></div>
<script>${FIT_SCRIPT}</script></body></html>`;
}

/**
 * Moments worth looking at for the cover, as times in the clip: the short gaps between words in the
 * kept parts, where the mouth is most often closed and the picture is still. Spread over the video
 * and never in its last fifth, where people say goodbye.
 */
export function coverCandidates(phrases: Phrase[], cut: Set<number>, ranges: Range[], count = 14): number[] {
  const inKept = (time: number) => ranges.some((range) => time >= range.start + 0.05 && time <= range.end - 0.05);
  const total = ranges.length ? ranges[ranges.length - 1].end : 0;
  const times: number[] = [];
  phrases.forEach((phrase, index) => {
    if (cut.has(index)) return;
    phrase.words.forEach((word, at) => {
      const next = phrase.words[at + 1];
      const gapEnd = next ? next.start : phrase.end + 0.25;
      if (gapEnd - word.end >= 0.06) times.push((word.end + gapEnd) / 2);
    });
  });
  const usable = times.filter((time) => inKept(time) && time <= total * 0.8 && time >= 0.4);
  const pool = usable.length ? usable : ranges.map((range) => (range.start + range.end) / 2);
  if (pool.length <= count) return pool;
  return Array.from({ length: count }, (_, index) => pool[Math.floor((index * pool.length) / count)]);
}

/**
 * A score for a small greyscale frame: sharpness (the spread of the Laplacian), less for a frame
 * that is too dark or washed out. Higher is better.
 */
export function frameScore(gray: Uint8Array, width: number, height: number): number {
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  let light = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = y * width + x;
      const value = 4 * gray[at] - gray[at - 1] - gray[at + 1] - gray[at - width] - gray[at + width];
      sum += value;
      sumSq += value * value;
      light += gray[at];
      count++;
    }
  }
  if (count === 0) return 0;
  const mean = sum / count;
  const sharpness = sumSq / count - mean * mean;
  const brightness = light / count;
  const exposure = brightness < 40 || brightness > 225 ? 0.4 : 1;
  return sharpness * exposure;
}
