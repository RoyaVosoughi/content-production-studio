import { eq } from "drizzle-orm";
import { checkPostable, publishInput, type PublishDeps } from "./content";
import { ideas, pieces, platformDrafts, publications, publishChoices } from "./db/schema";
import { onePerPost } from "./in-flight";
import { StudioError } from "./errors";
import { PLATFORM_NAMES, type Platform } from "./platforms";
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
  // A draft that expires before the chosen time would be gone when it is needed.
  if (publisher.createDraft && publisher.draftLifetimeHours && choice.mode === "schedule" && choice.at) {
    const hours = publisher.draftLifetimeHours;
    if (choice.at.getTime() - now.getTime() > hours * 3600 * 1000) {
      throw new StudioError(`${PLATFORM_NAMES[piece.platform as Platform]} keeps a draft for ${hours} hours. Make the draft within a day of the time you chose.`);
    }
  }
  const [old] = await db.select().from(platformDrafts).where(eq(platformDrafts.pieceId, pieceId));
  const [idea] = await db.select().from(ideas).where(eq(ideas.id, piece.ideaId));

  const save = (values: Omit<typeof platformDrafts.$inferInsert, "pieceId" | "version">) =>
    db
      .insert(platformDrafts)
      .values({ pieceId, version, ...values })
      .onConflictDoUpdate({ target: platformDrafts.pieceId, set: { version, previewUrl: null, expiresAt: null, externalId: null, error: null, createdAt: new Date(), ...values } });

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

export type DraftInfo = { kind: "platform" | "studio"; status: "ready" | "failed"; error: string | null; expiresAt: Date | null; previewUrl: string | null };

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
  const { kind, status, error, expiresAt, previewUrl } = row.draft;
  return { kind, status, error, expiresAt, previewUrl };
}
