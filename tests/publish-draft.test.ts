import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { studioDb } from "./fixtures/brand";
import type { Db } from "@/lib/db/client";
import { ideas, pieces, pieceVersions, publications, scheduledPosts } from "@/lib/db/schema";
import type { Platform } from "@/lib/platforms";
import type { PublishDeps } from "@/lib/content";
import { currentDraft, makeDraft } from "@/lib/publish-draft";
import { chooseMode, publishQueue } from "@/lib/publish-queue";
import { PublishRejected, type Publisher } from "@/lib/publishers/types";

let db: Db;
let publish: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>>;
let createDraft: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>>;
let discardDraft: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<void>>>;
let deps: PublishDeps;

async function post(platform: Platform) {
  const [idea] = await db
    .insert(ideas)
    .values({ pairId: crypto.randomUUID(), language: "en", title: "Agents", hook: "H", angle: "A", whyNow: "N", pillar: "P", sources: [], status: "approved" })
    .returning();
  const [piece] = await db.insert(pieces).values({ ideaId: idea.id, platform, currentVersion: 1 }).returning();
  await db.insert(pieceVersions).values({ pieceId: piece.id, version: 1, content: platform === "instagram" ? { body: "A post about agents", slides: [{ title: "Agents", text: "What they do" }] } : { body: "A post about agents" }, origin: "ai", scenarioVersion: 1 });
  return piece.id;
}

beforeEach(async () => {
  db = await studioDb();
  publish = vi.fn(async () => ({ externalId: "1", url: null }));
  createDraft = vi.fn(async () => ({ draftId: "urn:li:share:9", previewUrl: null, expiresAt: null }));
  const plain = { missingSettings: () => [], publish: (...a: unknown[]) => publish(...a) } as Publisher;
  discardDraft = vi.fn(async () => {});
  const withDrafts = { ...plain, createDraft: (...a: unknown[]) => createDraft(...a), discardDraft: (...a: unknown[]) => discardDraft(...a) } as Publisher;
  const shortLived = { ...withDrafts, draftLifetimeHours: 24 } as Publisher;
  deps = {
    db,
    publishers: { telegram: plain, linkedin: withDrafts, instagram: shortLived } as unknown as Record<Platform, Publisher>,
    slideImages: async () => [],
    postImage: async () => Buffer.from("x"),
  };
});

describe("publish step 2: the draft", () => {
  it("needs the step 1 choice first", async () => {
    const id = await post("linkedin");
    await expect(makeDraft(deps, id, 1)).rejects.toThrow("Choose how");
    expect(createDraft).not.toHaveBeenCalled();
  });

  it("saves a draft on the platform and never publishes", async () => {
    const id = await post("linkedin");
    await chooseMode(db, id, 1, { mode: "now" });
    await makeDraft(deps, id, 1);
    expect(createDraft).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
    expect(await currentDraft(db, id)).toMatchObject({ kind: "platform", status: "ready" });
    expect(await db.select().from(publications).where(eq(publications.pieceId, id))).toHaveLength(0);
  });

  it("keeps the exact post in the studio when the platform has no drafts", async () => {
    const id = await post("telegram");
    await chooseMode(db, id, 1, { mode: "now" });
    await makeDraft(deps, id, 1);
    expect(await currentDraft(db, id)).toMatchObject({ kind: "studio", status: "ready" });
    expect(publish).not.toHaveBeenCalled();
  });

  it("records a refusal and lets you make the draft again", async () => {
    const id = await post("linkedin");
    await chooseMode(db, id, 1, { mode: "now" });
    createDraft.mockRejectedValueOnce(new PublishRejected("LinkedIn refused the post."));
    await makeDraft(deps, id, 1);
    expect(await currentDraft(db, id)).toMatchObject({ status: "failed", error: "LinkedIn refused the post." });
    await makeDraft(deps, id, 1);
    expect(await currentDraft(db, id)).toMatchObject({ status: "ready", error: null });
  });

  it("calls a lost connection a failed draft, with nothing posted", async () => {
    const id = await post("linkedin");
    await chooseMode(db, id, 1, { mode: "now" });
    createDraft.mockRejectedValueOnce(new Error("socket hang up"));
    await makeDraft(deps, id, 1);
    expect((await currentDraft(db, id))?.status).toBe("failed");
    expect(publish).not.toHaveBeenCalled();
  });

  it("goes out of date when the post changes, and shows in the queue", async () => {
    const id = await post("telegram");
    await chooseMode(db, id, 1, { mode: "now" });
    await makeDraft(deps, id, 1);
    expect((await publishQueue(db, "en", 1))[0].draft?.kind).toBe("studio");
    await db.insert(pieceVersions).values({ pieceId: id, version: 2, content: { body: "New" }, origin: "edit", scenarioVersion: 1 });
    await db.update(pieces).set({ currentVersion: 2 }).where(eq(pieces.id, id));
    expect(await currentDraft(db, id)).toBeNull();
  });

  it("refuses a post that is already live, and one being sent", async () => {
    const live = await post("telegram");
    await chooseMode(db, live, 1, { mode: "now" });
    await db.insert(publications).values({ pieceId: live, version: 1, status: "posted", postedAt: new Date() });
    await expect(makeDraft(deps, live, 1)).rejects.toThrow("already live");
    const sending = await post("telegram");
    await chooseMode(db, sending, 1, { mode: "now" });
    await db.insert(publications).values({ pieceId: sending, version: 1, status: "sending" });
    await expect(makeDraft(deps, sending, 1)).rejects.toThrow("being sent");
  });

  it("makes one draft when pressed twice at once", async () => {
    const id = await post("linkedin");
    await chooseMode(db, id, 1, { mode: "now" });
    createDraft.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve({ draftId: "a", previewUrl: null, expiresAt: null }), 50)));
    const [first, second] = await Promise.allSettled([makeDraft(deps, id, 1), makeDraft(deps, id, 1)]);
    expect(first.status).toBe("fulfilled");
    expect(second).toMatchObject({ status: "rejected" });
    expect(createDraft).toHaveBeenCalledOnce();
  });

  it("refuses a draft that would expire before the chosen time", async () => {
    const id = await post("instagram");
    const now = new Date(2026, 11, 14, 10, 0);
    await chooseMode(db, id, 1, { mode: "schedule", at: new Date(now.getTime() + 3 * 24 * 3600_000) }, now);
    await expect(makeDraft(deps, id, 1, now)).rejects.toThrow("24 hours");
    await chooseMode(db, id, 1, { mode: "schedule", at: new Date(now.getTime() + 5 * 3600_000) }, now);
    await makeDraft(deps, id, 1, now);
    expect(createDraft).toHaveBeenCalledOnce();
  });

  it("treats an expired draft as gone", async () => {
    const id = await post("instagram");
    await chooseMode(db, id, 1, { mode: "now" });
    createDraft.mockResolvedValueOnce({ draftId: "a:b", previewUrl: null, expiresAt: new Date(Date.now() + 3600_000) });
    await makeDraft(deps, id, 1);
    expect((await currentDraft(db, id))?.status).toBe("ready");
    expect(await currentDraft(db, id, new Date(Date.now() + 2 * 3600_000))).toBeNull();
  });

  it("deletes the earlier draft on the platform when it is made again", async () => {
    const id = await post("linkedin");
    await chooseMode(db, id, 1, { mode: "now" });
    await makeDraft(deps, id, 1);
    expect(discardDraft).not.toHaveBeenCalled();
    createDraft.mockResolvedValueOnce({ draftId: "urn:li:share:10", previewUrl: null, expiresAt: null });
    await makeDraft(deps, id, 1);
    expect(discardDraft).toHaveBeenCalledWith("urn:li:share:9");
  });

  it("shows the real scheduled time, not the suggestion", async () => {
    const id = await post("telegram");
    const at = new Date(Date.now() + 40 * 3600_000);
    await db.insert(scheduledPosts).values({ pieceId: id, version: 1, at, status: "waiting" });
    const [entry] = await publishQueue(db, "en", 1);
    expect(entry).toMatchObject({ state: "scheduled" });
    expect(entry.scheduledAt?.getTime()).toBe(at.getTime());
  });
});
