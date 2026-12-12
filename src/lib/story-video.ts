import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "./db/client";
import { footage, studioItems } from "./db/schema";
import type { PieceContent } from "./db/schema";
import { StudioError } from "./errors";
import { readyClip } from "./content";
import { simplePlan } from "./video/edit";
import { startProcessing, type Transcriber } from "./video/footage";
import { EMPTY_REEL, reelOf } from "./reels";

// A Story made from a video of your own: the clip is uploaded in the Story tab, the post it becomes
// is an Instagram Story video, and the video editor there plans the cuts and makes it 9:16.
// The clip's ids are kept in the item's `reel` field, which a story otherwise doesn't use.

type Item = typeof studioItems.$inferSelect;

/** The item's template while its story is your own video instead of a picture. */
export const STORY_VIDEO = "video";
export const isStoryVideo = (item: Pick<Item, "channel" | "template">) => item.channel === "story" && item.template === STORY_VIDEO;

async function openStory(db: Db, id: string): Promise<Item> {
  const [item] = await db.select().from(studioItems).where(eq(studioItems.id, id));
  if (!item) throw new StudioError("This item no longer exists.");
  if (item.channel !== "story") throw new StudioError("Only a story can be made from your video here.");
  if (item.pieceId) throw new StudioError("This story was already sent to publish.");
  if (!item.approved || item.draft === null) throw new StudioError("Approve the story's words first.");
  return item;
}

/** Records an uploaded clip for this story and starts reading it. A new clip replaces the one before. */
export async function attachStoryClip(db: Db, id: string, upload: { file: string; originalName: string; size: number }, transcribe?: Transcriber) {
  const item = await openStory(db, id);
  const data = reelOf(item);
  const pairId = data.pairId ?? randomUUID();
  const [clip] = await db
    .insert(footage)
    .values({ pairId, language: item.language, file: upload.file, originalName: upload.originalName.slice(0, 200), size: upload.size, status: "processing", stage: "reading" })
    .returning({ id: footage.id });
  // A different clip means the choice to use the video is asked again.
  await db
    .update(studioItems)
    .set({ reel: { ...EMPTY_REEL, ...item.reel, pairId, footageId: clip.id }, template: item.template === STORY_VIDEO ? null : item.template, imageApproved: false, updatedAt: new Date() })
    .where(eq(studioItems.id, id));
  startProcessing(db, clip.id, transcribe);
  return clip.id;
}

/** The story goes out as this video: it takes the place of the picture, so the story's last step is done. */
export async function useStoryVideo(db: Db, id: string) {
  const item = await openStory(db, id);
  const footageId = reelOf(item).footageId;
  if (!footageId) throw new StudioError("Upload your video first.");
  if (!(await readyClip(db, footageId))) throw new StudioError("Wait until the video has been read, then use it.");
  await db.update(studioItems).set({ template: STORY_VIDEO, image: null, imageApproved: true, updatedAt: new Date() }).where(eq(studioItems.id, id));
}

/** The post a story video becomes: the story's words, the clip, and a plan that fills the tall frame with the picture. */
export async function storyVideoContent(db: Db, item: Item): Promise<{ content: PieceContent; pairId: string }> {
  const { footageId, pairId } = reelOf(item);
  if (!footageId || !pairId || !(await readyClip(db, footageId))) throw new StudioError("Upload your video and wait until it has been read.");
  const body = (item.draft ?? "").trim();
  const title = (body.split(/\r?\n/)[0] ?? "").slice(0, 100);
  return { pairId, content: { body, title, footage: footageId, edit: { ...simplePlan(""), titleCard: "", endCard: false, framing: "fill" } } };
}
