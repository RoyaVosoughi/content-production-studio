import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { studioDb } from "./fixtures/brand";
import type { Db } from "@/lib/db/client";
import { ideas, pieces, pieceVersions, platformDrafts, publications, studioItems } from "@/lib/db/schema";
import { runDueSchedules } from "@/lib/schedule";
import type { Platform } from "@/lib/platforms";
import type { PublishDeps } from "@/lib/content";
import { approveDraft, currentDraft, makeDraft, publishDraftNow, rejectDraft, scheduleDraft } from "@/lib/publish-draft";
import { chooseMode, publishQueue } from "@/lib/publish-queue";
import type { Publisher } from "@/lib/publishers/types";

let db: Db;
let publish: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>>;
let releaseDraft: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>>;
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
  releaseDraft = vi.fn(async () => ({ externalId: "urn:li:share:9", url: "https://example.com/p" }));
  const plain = { missingSettings: () => [], publish: (...a: unknown[]) => publish(...a) } as Publisher;
  const withDrafts = {
    ...plain,
    createDraft: async () => ({ draftId: "urn:li:share:9", previewUrl: null, expiresAt: null }),
    discardDraft: (...a: unknown[]) => discardDraft(...a),
    releaseDraft: (...a: unknown[]) => releaseDraft(...a),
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

describe("publish step 4: publish now", () => {
  it("releases the approved draft instead of sending the post again", async () => {
    const { pieceId } = await drafted();
    await approveDraft(db, pieceId, 1);
    await publishDraftNow(deps, pieceId, 1);
    expect(releaseDraft).toHaveBeenCalledWith("urn:li:share:9");
    expect(publish).not.toHaveBeenCalled();
    const [publication] = await db.select().from(publications).where(eq(publications.pieceId, pieceId));
    expect(publication).toMatchObject({ status: "posted", externalId: "urn:li:share:9", url: "https://example.com/p" });
    expect(await currentDraft(db, pieceId)).toBeNull();
  });

  it("sends a studio draft as saved, once", async () => {
    const { pieceId } = await drafted("telegram");
    await approveDraft(db, pieceId, 1);
    await publishDraftNow(deps, pieceId, 1);
    expect(publish).toHaveBeenCalledOnce();
    expect(releaseDraft).not.toHaveBeenCalled();
    await expect(publishDraftNow(deps, pieceId, 1)).rejects.toThrow();
    expect(publish).toHaveBeenCalledOnce();
  });

  it("needs the approval first", async () => {
    const { pieceId } = await drafted();
    await expect(publishDraftNow(deps, pieceId, 1)).rejects.toThrow("Approve the draft first");
    expect(releaseDraft).not.toHaveBeenCalled();
  });

  it("does not release a post chosen for a later time", async () => {
    const { pieceId } = await drafted();
    await chooseMode(db, pieceId, 1, { mode: "schedule", at: new Date(Date.now() + 3 * 3600_000) });
    await makeDraft(deps, pieceId, 1);
    await approveDraft(db, pieceId, 1);
    await expect(publishDraftNow(deps, pieceId, 1)).rejects.toThrow("later time");
  });

  it("records a refusal as failed, and the draft stays so it can be tried again", async () => {
    const { pieceId } = await drafted();
    await approveDraft(db, pieceId, 1);
    const { PublishRejected } = await import("@/lib/publishers/types");
    releaseDraft.mockRejectedValueOnce(new PublishRejected("LinkedIn no longer has this draft."));
    await publishDraftNow(deps, pieceId, 1);
    const [publication] = await db.select().from(publications).where(eq(publications.pieceId, pieceId));
    expect(publication).toMatchObject({ status: "failed", error: "LinkedIn no longer has this draft." });
    expect(await currentDraft(db, pieceId)).not.toBeNull();
    await publishDraftNow(deps, pieceId, 1);
    expect((await db.select().from(publications).where(eq(publications.pieceId, pieceId)))[0].status).toBe("posted");
  });

  it("calls a lost connection unknown and never releases twice", async () => {
    const { pieceId } = await drafted();
    await approveDraft(db, pieceId, 1);
    releaseDraft.mockRejectedValueOnce(new Error("socket hang up"));
    await publishDraftNow(deps, pieceId, 1);
    const [publication] = await db.select().from(publications).where(eq(publications.pieceId, pieceId));
    expect(publication.status).toBe("unknown");
    await expect(publishDraftNow(deps, pieceId, 1)).rejects.toThrow("may already have gone out");
    expect(releaseDraft).toHaveBeenCalledOnce();
  });

  it("refuses a draft that expired", async () => {
    const { pieceId } = await drafted();
    await approveDraft(db, pieceId, 1);
    await db.update(platformDrafts).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(platformDrafts.pieceId, pieceId));
    await expect(publishDraftNow(deps, pieceId, 1)).rejects.toThrow("expired");
  });
});

describe("publish step 5: schedule", () => {
  const at = () => new Date(Date.now() + 3 * 3600_000);
  async function scheduled(platform: Platform = "linkedin") {
    const made = await post(platform);
    await chooseMode(db, made.pieceId, 1, { mode: "schedule", at: at() });
    await makeDraft(deps, made.pieceId, 1);
    await approveDraft(db, made.pieceId, 1);
    await scheduleDraft(deps, made.pieceId, 1);
    return made.pieceId;
  }
  const afterTheTime = () => new Date(Date.now() + 3 * 3600_000 + 60_000);

  it("needs the approval and a time chosen", async () => {
    const made = await post("linkedin");
    await chooseMode(db, made.pieceId, 1, { mode: "schedule", at: at() });
    await makeDraft(deps, made.pieceId, 1);
    await expect(scheduleDraft(deps, made.pieceId, 1)).rejects.toThrow("Approve the draft first");
    const now = await drafted();
    await approveDraft(db, now.pieceId, 1);
    await expect(scheduleDraft(deps, now.pieceId, 1)).rejects.toThrow("go out now");
  });

  it("waits in the queue and sends nothing before its time", async () => {
    const id = await scheduled();
    const entry = (await publishQueue(db, "en", 1)).find((e) => e.pieceId === id);
    expect(entry?.state).toBe("scheduled");
    await runDueSchedules(deps);
    expect(releaseDraft).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("releases the approved draft at its time", async () => {
    const id = await scheduled();
    await runDueSchedules(deps, afterTheTime());
    expect(releaseDraft).toHaveBeenCalledWith("urn:li:share:9");
    expect(publish).not.toHaveBeenCalled();
    expect((await db.select().from(publications).where(eq(publications.pieceId, id)))[0].status).toBe("posted");
    expect(await currentDraft(db, id)).toBeNull();
  });

  it("sends the same approved post again when the platform dropped the draft", async () => {
    const id = await scheduled();
    await db.update(platformDrafts).set({ expiresAt: new Date(Date.now() + 1000) }).where(eq(platformDrafts.pieceId, id));
    await runDueSchedules(deps, afterTheTime());
    expect(releaseDraft).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledOnce();
    expect((await db.select().from(publications).where(eq(publications.pieceId, id)))[0].status).toBe("posted");
  });

  it("keeps the draft when the send fails", async () => {
    const id = await scheduled();
    const { PublishRejected } = await import("@/lib/publishers/types");
    releaseDraft.mockRejectedValueOnce(new PublishRejected("LinkedIn is down."));
    await runDueSchedules(deps, afterTheTime());
    expect((await db.select().from(publications).where(eq(publications.pieceId, id)))[0].status).toBe("failed");
    expect(await db.select().from(platformDrafts).where(eq(platformDrafts.pieceId, id))).toHaveLength(1);
  });

  it("can't be rejected while scheduled", async () => {
    const id = await scheduled();
    await expect(rejectDraft(deps, id, 1)).rejects.toThrow("scheduled");
  });
});
