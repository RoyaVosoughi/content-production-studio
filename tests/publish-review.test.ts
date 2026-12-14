import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { studioDb } from "./fixtures/brand";
import type { Db } from "@/lib/db/client";
import { ideas, pieces, pieceVersions, platformDrafts, publications, studioItems } from "@/lib/db/schema";
import type { Platform } from "@/lib/platforms";
import type { PublishDeps } from "@/lib/content";
import { approveDraft, currentDraft, makeDraft, rejectDraft } from "@/lib/publish-draft";
import { chooseMode, publishQueue } from "@/lib/publish-queue";
import type { Publisher } from "@/lib/publishers/types";

let db: Db;
let publish: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>>;
let discardDraft: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<void>>>;
let deps: PublishDeps;

async function post(platform: Platform) {
  const [idea] = await db
    .insert(ideas)
    .values({ pairId: crypto.randomUUID(), language: "en", title: "Agents", hook: "H", angle: "A", whyNow: "N", pillar: "P", sources: [], status: "approved" })
    .returning();
  const [piece] = await db.insert(pieces).values({ ideaId: idea.id, platform, currentVersion: 1 }).returning();
  await db.insert(pieceVersions).values({ pieceId: piece.id, version: 1, content: { body: "A post about agents" }, origin: "ai", scenarioVersion: 1 });
  return { pieceId: piece.id, ideaId: idea.id };
}

async function drafted(platform: Platform = "linkedin") {
  const made = await post(platform);
  await chooseMode(db, made.pieceId, 1, { mode: "now" });
  await makeDraft(deps, made.pieceId, 1);
  return made;
}

beforeEach(async () => {
  db = await studioDb();
  publish = vi.fn(async () => ({ externalId: "1", url: null }));
  discardDraft = vi.fn(async () => {});
  const plain = { missingSettings: () => [], publish: (...a: unknown[]) => publish(...a) } as Publisher;
  const withDrafts = {
    ...plain,
    createDraft: async () => ({ draftId: "urn:li:share:9", previewUrl: null, expiresAt: null }),
    discardDraft: (...a: unknown[]) => discardDraft(...a),
  } as Publisher;
  deps = {
    db,
    publishers: { telegram: plain, linkedin: withDrafts } as unknown as Record<Platform, Publisher>,
    slideImages: async () => [],
    postImage: async () => Buffer.from("x"),
  };
});

describe("publish step 3: check and approve the draft", () => {
  it("needs a draft first", async () => {
    const { pieceId } = await post("linkedin");
    await expect(approveDraft(db, pieceId, 1)).rejects.toThrow("no draft");
  });

  it("saves the approval without publishing", async () => {
    const { pieceId } = await drafted();
    expect((await currentDraft(db, pieceId))?.approvedAt).toBeNull();
    await approveDraft(db, pieceId, 1);
    expect((await currentDraft(db, pieceId))?.approvedAt).toBeInstanceOf(Date);
    expect(publish).not.toHaveBeenCalled();
    expect(await db.select().from(publications).where(eq(publications.pieceId, pieceId))).toHaveLength(0);
  });

  it("is cleared when the draft is made again", async () => {
    const { pieceId } = await drafted();
    await approveDraft(db, pieceId, 1);
    await makeDraft(deps, pieceId, 1);
    expect((await currentDraft(db, pieceId))?.approvedAt).toBeNull();
  });

  it("refuses a draft that failed, and a stale version", async () => {
    const { pieceId } = await drafted();
    await expect(approveDraft(db, pieceId, 2)).rejects.toThrow("changed");
    await db.update(platformDrafts).set({ status: "failed", error: "no" }).where(eq(platformDrafts.pieceId, pieceId));
    await expect(approveDraft(db, pieceId, 1)).rejects.toThrow("failed");
  });

  it("refuses a post that is already live", async () => {
    const { pieceId } = await drafted();
    await db.insert(publications).values({ pieceId, version: 1, status: "posted" });
    await expect(approveDraft(db, pieceId, 1)).rejects.toThrow("already");
  });

  it("shows the exact content in the queue", async () => {
    const { pieceId } = await drafted();
    const entry = (await publishQueue(db, "en", 1)).find((e) => e.pieceId === pieceId);
    expect(entry?.content.body).toBe("A post about agents");
  });
});

describe("publish step 3: reject", () => {
  it("deletes the platform draft and the post, and gives back the card in its tab", async () => {
    const { pieceId, ideaId } = await drafted();
    const [item] = await db.insert(studioItems).values({ channel: "posts", topic: "Agents", language: "en", pieceId } as typeof studioItems.$inferInsert).returning();
    const back = await rejectDraft(deps, pieceId, 1);
    expect(back).toEqual({ channel: "posts", itemId: item.id });
    expect(discardDraft).toHaveBeenCalledWith("urn:li:share:9");
    expect(await db.select().from(pieces).where(eq(pieces.id, pieceId))).toHaveLength(0);
    expect(await db.select().from(ideas).where(eq(ideas.id, ideaId))).toHaveLength(0);
    const [after] = await db.select().from(studioItems).where(eq(studioItems.id, item.id));
    expect(after.pieceId).toBeNull();
    expect(publish).not.toHaveBeenCalled();
  });

  it("still rejects when the platform can't delete the draft", async () => {
    const { pieceId } = await drafted();
    discardDraft.mockRejectedValueOnce(new Error("offline"));
    await rejectDraft(deps, pieceId, 1);
    expect(await db.select().from(pieces).where(eq(pieces.id, pieceId))).toHaveLength(0);
  });

  it("refuses a post that is live", async () => {
    const { pieceId } = await drafted();
    await db.insert(publications).values({ pieceId, version: 1, status: "posted" });
    await expect(rejectDraft(deps, pieceId, 1)).rejects.toThrow("already");
    expect(await db.select().from(pieces).where(eq(pieces.id, pieceId))).toHaveLength(1);
  });
});
