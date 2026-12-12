import { and, asc, eq } from "drizzle-orm";
import { rm } from "node:fs/promises";
import type { Db } from "./db/client";
import { libraryClips } from "./db/schema";
import { StudioError } from "./errors";
import { footagePath } from "./video/footage";
import { probe } from "./video/tools";

// Short clips to open or close your videos with. They are uploaded once, approved, and chosen in the
// Reels tab's edit brief; the finished video is the clip, then your video, then the clip.

export const CLIP_KINDS = ["intro", "outro"] as const;
export type ClipKind = (typeof CLIP_KINDS)[number];
export const isClipKind = (value: unknown): value is ClipKind => CLIP_KINDS.includes(value as ClipKind);

/** An opening or closing clip is a few seconds; anything longer is a video of its own. */
export const LIBRARY_CLIP_SECONDS = 12;
export const LIBRARY_CLIP_BYTES = 200 * 1024 ** 2;
export const CLIP_NAME_LIMIT = 60;

export type LibraryClip = typeof libraryClips.$inferSelect;

/** Keeps an uploaded clip in the library, not yet approved, after checking that it is a short video. */
export async function addLibraryClip(db: Db, kind: string, rawName: string, upload: { file: string }): Promise<string> {
  const reject = async (message: string): Promise<never> => {
    const path = footagePath(upload.file);
    if (path) await rm(path, { force: true });
    throw new StudioError(message);
  };
  if (!isClipKind(kind)) return reject("Choose an intro or an outro.");
  const name = rawName.replace(/\s+/g, " ").trim().slice(0, CLIP_NAME_LIMIT);
  if (!name) return reject("Give the clip a name.");
  const path = footagePath(upload.file);
  if (!path) return reject("The upload didn't work. Please try again.");
  const info = await probe(path).catch((error) => reject(error instanceof StudioError ? error.message : "This file doesn't look like a video the studio can read."));
  if (info.duration > LIBRARY_CLIP_SECONDS) return reject(`An ${kind} clip can be up to ${LIBRARY_CLIP_SECONDS} seconds. This one is ${Math.round(info.duration)}.`);
  const [taken] = await db.select({ id: libraryClips.id }).from(libraryClips).where(and(eq(libraryClips.kind, kind), eq(libraryClips.name, name)));
  if (taken) return reject(`You already have ${kind === "intro" ? "an intro" : "an outro"} called "${name}".`);
  const [row] = await db
    .insert(libraryClips)
    .values({ kind, name, file: upload.file, duration: info.duration, width: info.width, height: info.height })
    .returning({ id: libraryClips.id });
  return row.id;
}

export async function listLibraryClips(db: Db, options: { kind?: ClipKind; approvedOnly?: boolean } = {}): Promise<LibraryClip[]> {
  const rows = await db.select().from(libraryClips).orderBy(asc(libraryClips.name));
  return rows.filter((clip) => (!options.kind || clip.kind === options.kind) && (!options.approvedOnly || clip.approved));
}

export async function approveLibraryClip(db: Db, id: string, approved: boolean) {
  const moved = await db.update(libraryClips).set({ approved }).where(eq(libraryClips.id, id)).returning({ id: libraryClips.id });
  if (moved.length === 0) throw new StudioError("That clip no longer exists.");
}

export async function deleteLibraryClip(db: Db, id: string) {
  const [clip] = await db.select().from(libraryClips).where(eq(libraryClips.id, id));
  if (!clip) return;
  await db.delete(libraryClips).where(eq(libraryClips.id, id));
  const path = footagePath(clip.file);
  if (path) await rm(path, { force: true });
}

/** The approved clip with this id, or a plain reason it can't be used. */
export async function approvedLibraryClip(db: Db, id: string, kind: ClipKind): Promise<LibraryClip> {
  const [clip] = await db.select().from(libraryClips).where(eq(libraryClips.id, id));
  if (!clip || clip.kind !== kind || !clip.approved) throw new StudioError(`Choose an approved ${kind} clip from the library.`);
  return clip;
}
