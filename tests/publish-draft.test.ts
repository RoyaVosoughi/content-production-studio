import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { studioDb } from "./fixtures/brand";
import type { Db } from "@/lib/db/client";
import { ideas, pieces, pieceVersions, publications } from "@/lib/db/schema";
import type { Platform } from "@/lib/platforms";
import type { PublishDeps } from "@/lib/content";
import { currentDraft, makeDraft } from "@/lib/publish-draft";
import { chooseMode, publishQueue } from "@/lib/publish-queue";
import { PublishRejected, type Publisher } from "@/lib/publishers/types";

let db: Db;
let publish: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>>;
let createDraft: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>>;
let deps: PublishDeps;

async function post(platform: Platform) {
  const [idea] = await db
    .insert(ideas)
    .values({ pairId: crypto.randomUUID(), language: "en", title: "Agents", hook: "H", angle: "A", whyNow: "N", pillar: "P", sources: [], status: "approved" })
    .returning();
  const [piece] = await db.insert(pieces).values({ ideaId: idea.id, platform, currentVersion: 1 }).returning();
  await db.insert(pieceVersions).values({ pieceId: piece.id, version: 1, content: { body: "A post about agents" }, origin: "ai", scenarioVersion: 1 });
  return piece.id;
}

beforeEach(async () => {
  db = await studioDb();
  publish = vi.fn(async () => ({ externalId: "1", url: null }));
  createDraft = vi.fn(async () => ({ draftId: "urn:li:share:9", previewUrl: null, expiresAt: null }));
  const plain = { missingSettings: () => [], publish: (...a: unknown[]) => publish(...a) } as Publisher;
  const withDrafts = { ...plain, createDraft: (...a: unknown[]) => createDraft(...a) } as Publisher;
  deps = {
    db,
    publishers: { telegram: plain, linkedin: withDrafts } as unknown as Record<Platform, Publisher>,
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
});
