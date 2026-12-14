import { beforeEach, describe, expect, it } from "vitest";
import { studioDb } from "./fixtures/brand";
import type { Db } from "@/lib/db/client";
import { ideas, pieces, pieceVersions, publications } from "@/lib/db/schema";
import { StudioError } from "@/lib/errors";
import type { Platform } from "@/lib/platforms";
import { chooseMode, clearChoice, publishQueue } from "@/lib/publish-queue";

let db: Db;
const now = new Date(2026, 11, 14, 10, 0);
const HOUR = 3_600_000;

async function post(platform: Platform = "telegram") {
  const [idea] = await db
    .insert(ideas)
    .values({ pairId: crypto.randomUUID(), language: "en", title: `Post ${platform}`, hook: "H", angle: "A", whyNow: "N", pillar: "P", sources: [], status: "approved" })
    .returning();
  const [piece] = await db.insert(pieces).values({ ideaId: idea.id, platform, currentVersion: 1 }).returning();
  await db.insert(pieceVersions).values({ pieceId: piece.id, version: 1, content: { body: "Hello" }, origin: "ai", scenarioVersion: 1 });
  return piece.id;
}

beforeEach(async () => {
  db = await studioDb();
});

describe("publish queue, choosing how a post goes out", () => {
  it("lists a waiting post with no choice and a suggested time", async () => {
    const id = await post();
    const [entry] = await publishQueue(db, "en", 1, now);
    expect(entry).toMatchObject({ pieceId: id, state: "waiting", choice: null });
    expect(entry.suggestedAt.getTime()).toBeGreaterThan(now.getTime());
  });

  it("saves now and a scheduled time, and the second choice replaces the first", async () => {
    const id = await post();
    await chooseMode(db, id, 1, { mode: "now" }, now);
    expect((await publishQueue(db, "en", 1, now))[0].choice).toMatchObject({ mode: "now", at: null, audience: "followers" });
    const at = new Date(now.getTime() + 5 * HOUR);
    await chooseMode(db, id, 1, { mode: "schedule", at }, now);
    expect((await publishQueue(db, "en", 1, now))[0].choice).toMatchObject({ mode: "schedule", at });
  });

  it("refuses a time in the past, a missing time and a time too far away", async () => {
    const id = await post();
    await expect(chooseMode(db, id, 1, { mode: "schedule", at: new Date(now.getTime() - HOUR) }, now)).rejects.toThrow(StudioError);
    await expect(chooseMode(db, id, 1, { mode: "schedule", at: null }, now)).rejects.toThrow("Choose a date and time");
    await expect(chooseMode(db, id, 1, { mode: "schedule", at: new Date(now.getTime() + 100 * 24 * HOUR) }, now)).rejects.toThrow("90 days");
  });

  it("lets only a Reel go out as a Trial", async () => {
    const text = await post("telegram");
    const reel = await post("reel");
    await expect(chooseMode(db, text, 1, { mode: "now", audience: "trial" }, now)).rejects.toThrow("Only a Reel");
    await chooseMode(db, reel, 1, { mode: "now", audience: "trial" }, now);
    const entry = (await publishQueue(db, "en", 1, now)).find((e) => e.pieceId === reel)!;
    expect(entry.choice?.audience).toBe("trial");
  });

  it("forgets the choice when the post changes, and refuses a choice for an old version", async () => {
    const id = await post();
    await chooseMode(db, id, 1, { mode: "now" }, now);
    await db.insert(pieceVersions).values({ pieceId: id, version: 2, content: { body: "Changed" }, origin: "edit", scenarioVersion: 1 });
    await db.update(pieces).set({ currentVersion: 2 }).where((await import("drizzle-orm")).eq(pieces.id, id));
    expect((await publishQueue(db, "en", 1, now))[0].choice).toBeNull();
    await expect(chooseMode(db, id, 1, { mode: "now" }, now)).rejects.toThrow("changed");
  });

  it("drops a live post from the queue and refuses to choose for it", async () => {
    const id = await post();
    await db.insert(publications).values({ pieceId: id, version: 1, status: "posted", postedAt: now });
    expect(await publishQueue(db, "en", 1, now)).toHaveLength(0);
    await expect(chooseMode(db, id, 1, { mode: "now" }, now)).rejects.toThrow("already live");
  });

  it("clears a choice", async () => {
    const id = await post();
    await chooseMode(db, id, 1, { mode: "now" }, now);
    await clearChoice(db, id);
    expect((await publishQueue(db, "en", 1, now))[0].choice).toBeNull();
  });
});
