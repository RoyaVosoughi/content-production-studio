import { and, eq } from "drizzle-orm";
import { approveAndPublish, checkPostable, publishInput, type PublishDeps } from "./content";
import { ideas, pieces, platformDrafts, publications, publishChoices, scheduledPosts, studioItems } from "./db/schema";
import { onePerPost } from "./in-flight";
import { StudioError } from "./errors";
import { PLATFORM_NAMES, type Platform } from "./platforms";
import { schedulePost } from "./schedule";
import { PublishRejected } from "./publishers/types";

// The Publish stage, step 2: the post is made on the platform itself, but not published. A platform
// without drafts gets a studio draft, the exact package held here. Nothing in this step goes live.

/** Makes (or makes again) the draft for the post's current version. It needs the step 1 choice first. */
export function makeDraft(deps: Draftable, pieceId: string, version: number, now = new Date()) {
  return onePerPost(`draft:${pieceId}`, () => makeDraftNow(deps, pieceId, version, now), "A draft for this post is already being made. Wait for it to finish, then reload the page.");
}

type Draftable = Pick<PublishDeps, "db" | "publishers" | "slideImages" | "postImage">;

async function makeDraftNow(deps: Draftable, pieceId: string, version: number, now: Date) {
  const { db } = deps;
  const { piece, content, publisher } = await checkPostable(deps, pieceId, version);
  const [publication] = await db.select().from(publications).where(eq(publications.pieceId, pieceId));
  if (publication && publication.status !== "failed") {
    throw new StudioError(publication.status === "posted" ? "This post is already live." : "This post is being sent or may already have gone out. Check the platform first.");
  }
  const [choice] = await db.select().from(publishChoices).where(eq(publishChoices.pieceId, pieceId));
  if (!choice || choice.version !== version) throw new StudioError("Choose how this post goes out first.");
  const [old] = await db.select().from(platformDrafts).where(eq(platformDrafts.pieceId, pieceId));
  const [idea] = await db.select().from(ideas).where(eq(ideas.id, piece.ideaId));

  const save = (values: Omit<typeof platformDrafts.$inferInsert, "pieceId" | "version">) =>
    db
      .insert(platformDrafts)
      .values({ pieceId, version, ...values })
      .onConflictDoUpdate({ target: platformDrafts.pieceId, set: { version, previewUrl: null, expiresAt: null, externalId: null, error: null, approvedAt: null, createdAt: new Date(), ...values } });

  if (!publisher.createDraft) {
    await save({ kind: "studio", status: "ready" });
    return;
  }
  try {
    const draft = await publisher.createDraft(await publishInput(deps, { id: pieceId, platform: piece.platform as Platform }, idea, content, version));
    // The draft made before is replaced, so it shouldn't stay behind on the platform.
    if (old?.kind === "platform" && old.status === "ready" && old.externalId && publisher.discardDraft) {
      await publisher.discardDraft(old.externalId).catch((error) => console.error("An old draft couldn't be deleted:", error));
    }
    await save({ kind: "platform", status: "ready", externalId: draft.draftId, previewUrl: draft.previewUrl, expiresAt: draft.expiresAt });
  } catch (error) {
    // A draft is never public, so whatever went wrong, nothing went out.
    const reason =
      error instanceof PublishRejected || error instanceof StudioError
        ? error.message
        : `The connection to ${PLATFORM_NAMES[piece.platform as Platform]} was lost, so no draft was saved.`;
    if (!(error instanceof PublishRejected || error instanceof StudioError)) console.error("Making a draft failed:", error);
    await save({ kind: "platform", status: "failed", error: reason });
  }
}

/**
 * Publish step 4, now: the approved draft goes live. A draft held on the platform is released there, so the
 * post is exactly what you checked. A draft held in the studio is sent as saved. It goes through the same
 * safeguards as any post: the attempt is recorded first, and after a lost connection nothing is sent again
 * until you have checked the platform.
 */
export async function publishDraftNow(deps: PublishDeps, pieceId: string, version: number, { checkedNotPosted = false }: { checkedNotPosted?: boolean } = {}, now = new Date()) {
  const { db } = deps;
  const [choice] = await db.select().from(publishChoices).where(eq(publishChoices.pieceId, pieceId));
  const [row] = await db.select({ draft: platformDrafts, version: pieces.currentVersion }).from(platformDrafts).innerJoin(pieces, eq(pieces.id, platformDrafts.pieceId)).where(eq(platformDrafts.pieceId, pieceId));
  if (!row || row.version !== version || row.draft.version !== version) throw new StudioError("The draft is out of date. Make it again and approve it.");
  if (row.draft.status !== "ready") throw new StudioError("The draft failed. Make it again and approve it.");
  if (!row.draft.approvedAt) throw new StudioError("Approve the draft first.");
  if (row.draft.expiresAt && row.draft.expiresAt.getTime() <= now.getTime()) throw new StudioError("The draft expired. Make it again and approve it.");
  if (!choice || choice.version !== version) throw new StudioError("Choose how this post goes out first.");
  if (choice.mode !== "now") throw new StudioError("This post is chosen for a later time. Change the choice to post it now.");
  await approveAndPublish(deps, pieceId, version, {
    checkedNotPosted,
    draftId: row.draft.kind === "platform" && row.draft.externalId ? row.draft.externalId : undefined,
  });
  const [publication] = await db.select().from(publications).where(eq(publications.pieceId, pieceId));
  // The draft has served its purpose once the post is live.
  if (publication?.status === "posted") await db.delete(platformDrafts).where(eq(platformDrafts.pieceId, pieceId));
}

/**
 * Publish step 5: the approved draft is scheduled for the time chosen in step 1. The studio's clock then
 * releases it at that time. A draft that the platform has deleted by then (Instagram keeps one for 24 hours)
 * is not a problem: the same approved version is sent again, exactly as you checked it.
 */
export async function scheduleDraft(deps: PublishDeps, pieceId: string, version: number, now = new Date()) {
  const { db } = deps;
  const [choice] = await db.select().from(publishChoices).where(eq(publishChoices.pieceId, pieceId));
  const [row] = await db.select({ draft: platformDrafts, version: pieces.currentVersion }).from(platformDrafts).innerJoin(pieces, eq(pieces.id, platformDrafts.pieceId)).where(eq(platformDrafts.pieceId, pieceId));
  if (!row || row.version !== version || row.draft.version !== version) throw new StudioError("The draft is out of date. Make it again and approve it.");
  if (row.draft.status !== "ready") throw new StudioError("The draft failed. Make it again and approve it.");
  if (!row.draft.approvedAt) throw new StudioError("Approve the draft first.");
  if (!choice || choice.version !== version) throw new StudioError("Choose how this post goes out first.");
  if (choice.mode !== "schedule" || !choice.at) throw new StudioError("This post is chosen to go out now. Change the choice to schedule it.");
  await schedulePost(deps, pieceId, version, choice.at, now);
}

export type DraftInfo = { kind: "platform" | "studio"; status: "ready" | "failed"; error: string | null; expiresAt: Date | null; previewUrl: string | null; approvedAt: Date | null };

/** The draft for the post's current version, or null when there is none or it is out of date. */
export async function currentDraft(db: PublishDeps["db"], pieceId: string, now = new Date()): Promise<DraftInfo | null> {
  const [row] = await db
    .select({ draft: platformDrafts, version: pieces.currentVersion })
    .from(platformDrafts)
    .innerJoin(pieces, eq(pieces.id, platformDrafts.pieceId))
    .where(eq(platformDrafts.pieceId, pieceId));
  if (!row || row.draft.version !== row.version) return null;
  // A platform removes its draft when it expires, so an expired one is gone.
  if (row.draft.expiresAt && row.draft.expiresAt.getTime() <= now.getTime()) return null;
  const { kind, status, error, expiresAt, previewUrl, approvedAt } = row.draft;
  return { kind, status, error, expiresAt, previewUrl, approvedAt };
}

/** Publish step 3: you checked the draft and approve it. It is saved for this exact version; nothing goes live yet. */
export async function approveDraft(db: PublishDeps["db"], pieceId: string, version: number, now = new Date()) {
  const [piece] = await db.select().from(pieces).where(eq(pieces.id, pieceId));
  if (!piece) throw new StudioError("This post no longer exists.");
  if (piece.currentVersion !== version) throw new StudioError("This post changed since you opened it. Reload and check the latest draft.");
  const draft = await currentDraft(db, pieceId, now);
  if (!draft) throw new StudioError("There is no draft to approve. Make the draft first.");
  if (draft.status !== "ready") throw new StudioError("The draft failed. Make it again before approving.");
  const [publication] = await db.select().from(publications).where(eq(publications.pieceId, pieceId));
  if (publication && publication.status !== "failed") throw new StudioError("This post is already sent or live.");
  await db.update(platformDrafts).set({ approvedAt: now }).where(and(eq(platformDrafts.pieceId, pieceId), eq(platformDrafts.version, version)));
}

/**
 * Publish step 3, the other answer: the draft is rejected. It is deleted from the platform, and the post goes back
 * to its card in its tab, to be changed there. Returns where the card is, or null for a post made without a tab.
 */
export async function rejectDraft(
  { db, publishers }: Pick<PublishDeps, "db" | "publishers">,
  pieceId: string,
  version: number,
): Promise<{ channel: string; itemId: string } | null> {
  return onePerPost(`draft:${pieceId}`, async () => {
    const [piece] = await db.select().from(pieces).where(eq(pieces.id, pieceId));
    if (!piece) throw new StudioError("This post no longer exists.");
    if (piece.currentVersion !== version) throw new StudioError("This post changed since you opened it. Reload and check the latest draft.");
    const [publication] = await db.select().from(publications).where(eq(publications.pieceId, pieceId));
    if (publication && publication.status !== "failed") throw new StudioError("This post is already sent or live, so it can't go back.");
    const [schedule] = await db.select().from(scheduledPosts).where(eq(scheduledPosts.pieceId, pieceId));
    if (schedule && schedule.status !== "cancelled") throw new StudioError("This post is scheduled. Cancel the schedule on the calendar first.");

    const [draft] = await db.select().from(platformDrafts).where(eq(platformDrafts.pieceId, pieceId));
    const publisher = publishers[piece.platform as Platform];
    if (draft?.kind === "platform" && draft.status === "ready" && draft.externalId && publisher?.discardDraft) {
      // A draft that stays behind is never public, and an Instagram one expires by itself, so this doesn't stop the rejection.
      await publisher.discardDraft(draft.externalId).catch((error) => console.error("A rejected draft couldn't be deleted:", error));
    }
    const [item] = await db.select().from(studioItems).where(eq(studioItems.pieceId, pieceId));
    // The post, its versions, choice and draft go; the card in the tab is kept and is open again.
    const [idea] = await db.select({ id: ideas.id }).from(ideas).where(eq(ideas.id, piece.ideaId));
    await db.delete(pieces).where(eq(pieces.id, pieceId));
    if (idea) {
      const [other] = await db.select({ id: pieces.id }).from(pieces).where(eq(pieces.ideaId, idea.id)).limit(1);
      if (!other && item) await db.delete(ideas).where(eq(ideas.id, idea.id));
    }
    return item ? { channel: item.channel, itemId: item.id } : null;
  }, "This post is being changed right now. Wait for it to finish, then reload the page.");
}
