import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Db } from "../db/client";
import { footage } from "../db/schema";
import { StudioError } from "../errors";
import type { Language } from "../language";
import { PAUSES_VERSION, simplePlan } from "./edit";
import type { EditPlan } from "../db/schema";
import { DATA_DIR, FFMPEG, FOOTAGE_DIR, probe, run } from "./tools";

/** Every slide stays on screen this long. */
export const SLIDE_SECONDS = 4;
export const AUDIO_EXTENSIONS = ["mp3", "m4a", "wav", "aac", "ogg"];
/** Music or a voice for the slides goes through a form, which allows 9 MB. */
export const MAX_AUDIO_BYTES = 8 * 1024 ** 2;

/**
 * The slide pictures one after another as a silent or scored video, as tall as the slides.
 * The sound, when there is one, is cut to the video's length and fades out at the end.
 */
export async function makeSlideshow(input: { images: Buffer[]; audio: string | null; out: string }): Promise<number> {
  const { images, audio, out } = input;
  const total = images.length * SLIDE_SECONDS;
  const work = path.join(/*turbopackIgnore: true*/ DATA_DIR(), `slideshow-${randomUUID()}`);
  await mkdir(/*turbopackIgnore: true*/ work, { recursive: true });
  try {
    const files = await Promise.all(
      images.map(async (bytes, index) => {
        const file = path.join(/*turbopackIgnore: true*/ work, `${index}.jpg`);
        await writeFile(/*turbopackIgnore: true*/ file, bytes);
        return file;
      }),
    );
    const args = ["-y", "-v", "error"];
    for (const file of files) args.push("-loop", "1", "-framerate", "30", "-t", String(SLIDE_SECONDS), "-i", file);
    // A video without sound plays everywhere, but a sound track keeps the editor's later steps simple.
    if (audio) args.push("-stream_loop", "-1", "-i", audio);
    else args.push("-f", "lavfi", "-t", String(total), "-i", "anullsrc=r=44100:cl=stereo");
    const joined = files.map((_, index) => `[${index}:v]`).join("");
    const filter = `${joined}concat=n=${files.length}:v=1:a=0,format=yuv420p[v];[${files.length}:a]atrim=0:${total},afade=t=out:st=${Math.max(0, total - 1)}:d=1[a]`;
    const part = `${out}.part.mp4`;
    args.push("-filter_complex", filter, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-b:a", "160k", "-t", String(total), "-movflags", "+faststart", part);
    await run(FFMPEG(), args);
    await rename(/*turbopackIgnore: true*/ part, out);
    return total;
  } finally {
    await rm(/*turbopackIgnore: true*/ work, { recursive: true, force: true });
  }
}

/** The plan for a video that is only pictures: nothing to cut or caption, the whole picture shown, no cards on top. */
export function slideshowPlan(): EditPlan {
  return { ...simplePlan(""), captions: false, endCard: false, titleCard: "", framing: "fit" };
}

/** Makes the slideshow and files it as a clip that is already read, so the video editor can finish it like any other. */
export async function addSlideshowClip(
  db: Db,
  input: { pairId: string; language: Language; images: Buffer[]; audio: string | null; name: string },
): Promise<string> {
  const file = `${randomUUID()}.mp4`;
  await mkdir(/*turbopackIgnore: true*/ FOOTAGE_DIR(), { recursive: true });
  const target = path.join(/*turbopackIgnore: true*/ FOOTAGE_DIR(), file);
  try {
    await makeSlideshow({ images: input.images, audio: input.audio, out: target });
    const info = await probe(target);
    const [row] = await db
      .insert(footage)
      .values({
        pairId: input.pairId,
        language: input.language,
        file,
        originalName: input.name.slice(0, 200),
        size: 0,
        duration: info.duration,
        width: info.width,
        height: info.height,
        status: "ready",
        phrases: [],
        pauses: [],
        pausesVersion: PAUSES_VERSION,
      })
      .returning({ id: footage.id });
    return row.id;
  } catch (error) {
    await rm(/*turbopackIgnore: true*/ target, { force: true });
    throw error;
  }
}

const AUDIO_FILE = /^[0-9a-f-]{36}\.(mp3|m4a|wav|aac|ogg)$/;
const AUDIO_DIR = () => path.join(/*turbopackIgnore: true*/ DATA_DIR(), "slide-audio");

/** Where a saved music or voice file is, or null for a name that isn't one of ours. */
export const slideAudioPath = (file: string): string | null => (AUDIO_FILE.test(file) ? path.join(/*turbopackIgnore: true*/ AUDIO_DIR(), file) : null);

/** Keeps the music or voice you chose for the slides, and returns its file name. */
export async function saveSlideAudio(file: File): Promise<string> {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!AUDIO_EXTENSIONS.includes(extension)) throw new StudioError("Use an MP3, M4A, WAV, AAC or OGG file.");
  if (file.size > MAX_AUDIO_BYTES) throw new StudioError("The audio can be up to 8 MB. Use a shorter or smaller file.");
  const name = `${randomUUID()}.${extension}`;
  await mkdir(/*turbopackIgnore: true*/ AUDIO_DIR(), { recursive: true });
  await writeFile(/*turbopackIgnore: true*/ path.join(AUDIO_DIR(), name), Buffer.from(await file.arrayBuffer()));
  return name;
}
