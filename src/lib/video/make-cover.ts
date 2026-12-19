import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Language } from "../language";
import { COVER_SIZE, coverHtml, frameScore, type CoverTitle } from "./cover";
import type { VideoBrand } from "./overlays";
import { chromeDraw, type DrawCards } from "./render";
import { FFMPEG, run } from "./tools";

// Server half of the cover: frames come from the clip with FFmpeg, the cover is drawn by Chrome.

const SMALL = { width: 180, height: 320 };

async function withTemp<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), "studio-cover-"));
  try {
    return await work(dir);
  } finally {
    await rm(/*turbopackIgnore: true*/ dir, { recursive: true, force: true });
  }
}

/** One frame of the clip at a time in seconds, cropped to fill width × height, as JPEG bytes. */
export async function frameAt(source: string, at: number, size: { width: number; height: number } = COVER_SIZE): Promise<Buffer> {
  return withTemp(async (dir) => {
    const file = path.join(/*turbopackIgnore: true*/ dir, "frame.jpg");
    await run(FFMPEG(), [
      "-hide_banner", "-y", "-ss", Math.max(0, at).toFixed(2), "-i", source, "-frames:v", "1",
      "-vf", `scale=${size.width}:${size.height}:force_original_aspect_ratio=increase,crop=${size.width}:${size.height}`,
      "-q:v", "2", file,
    ]);
    return readFile(/*turbopackIgnore: true*/ file);
  });
}

/** The sharpest, best-lit of the candidate moments. Null when no frame could be read. */
export async function bestFrameTime(source: string, times: number[]): Promise<number | null> {
  if (times.length === 0) return null;
  return withTemp(async (dir) => {
    let best: { at: number; score: number } | null = null;
    for (const [index, at] of times.entries()) {
      const file = path.join(/*turbopackIgnore: true*/ dir, `f${index}.gray`);
      try {
        await run(FFMPEG(), [
          "-hide_banner", "-y", "-ss", at.toFixed(2), "-i", source, "-frames:v", "1",
          "-vf", `scale=${SMALL.width}:${SMALL.height}:force_original_aspect_ratio=increase,crop=${SMALL.width}:${SMALL.height},format=gray`,
          "-f", "rawvideo", file,
        ]);
        const gray = new Uint8Array(await readFile(/*turbopackIgnore: true*/ file));
        if (gray.length < SMALL.width * SMALL.height) continue;
        const score = frameScore(gray, SMALL.width, SMALL.height);
        if (!best || score > best.score) best = { at, score };
      } catch {
        // A frame FFmpeg can't read is skipped; the others still count.
      }
    }
    return best?.at ?? null;
  });
}

/** Draws the cover over a picture (JPEG or PNG bytes), with your logo when you have one, and returns it as JPEG bytes. */
export async function drawCover(
  input: {
    title: CoverTitle;
    picture: { bytes: Buffer; type: string } | null;
    logo?: { bytes: Buffer; type: string } | null;
    language: Language;
    brand: VideoBrand;
  },
  draw: DrawCards = chromeDraw,
): Promise<Buffer> {
  const src = (picture: { bytes: Buffer; type: string } | null | undefined) =>
    picture ? `data:${picture.type};base64,${picture.bytes.toString("base64")}` : null;
  const pictureSrc = src(input.picture);
  const logoSrc = src(input.logo);
  return withTemp(async (dir) => {
    const file = path.join(/*turbopackIgnore: true*/ dir, "cover.jpg");
    await draw([{ html: coverHtml({ title: input.title, pictureSrc, logoSrc, language: input.language, brand: input.brand }), file, ...COVER_SIZE, element: null }]);
    return readFile(/*turbopackIgnore: true*/ file);
  });
}
