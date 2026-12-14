import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/client";
import { ideas, pieces, pieceVersions, postResults, publications, studioItems } from "@/lib/db/schema";
import { collectStats, customPeriod, dayKey, periodFor, recordFollowers, snapshotFollowers } from "@/lib/evaluation-stats";
import type { Platform } from "@/lib/platforms";
import { studioDb } from "./fixtures/brand";

let db: Db;
const NOW = new Date(2026, 11, 14, 15, 0);
const daysAgo = (days: number, hour = 10) => new Date(2026, 11, 14 - days, hour, 0);

async function live(platform: Platform, postedAt: Date, views: number | null, goal?: string) {
  const [idea] = await db
    .insert(ideas)
    .values({ language: "en", title: "Idea", hook: "H", angle: "A", whyNow: "N", pillar: "Baking", sources: [], status: "approved" })
    .returning();
  const [piece] = await db.insert(pieces).values({ ideaId: idea.id, platform, currentVersion: 1 }).returning();
  await db.insert(pieceVersions).values({ pieceId: piece.id, version: 1, content: { body: "Body" }, origin: "ai", scenarioVersion: 1 });
  await db.insert(publications).values({ pieceId: piece.id, version: 1, status: "posted", postedAt });
  if (views !== null) await db.insert(postResults).values({ pieceId: piece.id, numbers: { views } });
  if (goal) await db.insert(studioItems).values({ language: "en", channel: "linkedin", topic: "Topic", goal, pieceId: piece.id });
  return piece.id;
}

beforeEach(async () => {
  db = await studioDb();
});

describe("periods", () => {
  it("this week is the last seven days up to the end of today", () => {
    const week = periodFor("week", NOW);
    expect(dayKey(week.from)).toBe("2026-12-08");
    expect(dayKey(week.to)).toBe("2026-12-15");
  });

  it("a custom period includes both days and refuses nonsense", () => {
    const period = customPeriod("2026-12-01", "2026-12-03")!;
    expect(dayKey(period.from)).toBe("2026-12-01");
    expect(dayKey(period.to)).toBe("2026-12-04");
    expect(customPeriod("2026-12-03", "2026-12-01")).toBeNull();
    expect(customPeriod("2026-02-31", "2026-03-01")).toBeNull();
    expect(customPeriod("soon", "2026-03-01")).toBeNull();
  });
});

describe("follower counts", () => {
  it("keeps one reading per network per day, the latest", async () => {
    await recordFollowers(db, "instagram", 100, daysAgo(0, 8));
    await recordFollowers(db, "instagram", 104, daysAgo(0, 20));
    const stats = await collectStats(db, periodFor("week", NOW));
    expect(stats.followers).toEqual([{ platform: "instagram", start: 104, end: 104, change: 0, known: false }]);
  });

  it("measures growth against the last reading before the period", async () => {
    await recordFollowers(db, "instagram", 100, daysAgo(10));
    await recordFollowers(db, "instagram", 120, daysAgo(3));
    await recordFollowers(db, "instagram", 130, daysAgo(0));
    await recordFollowers(db, "telegram", 50, daysAgo(9));
    await recordFollowers(db, "telegram", 47, daysAgo(1));
    const stats = await collectStats(db, periodFor("week", NOW));
    expect(stats.followers.map((entry) => [entry.platform, entry.change, entry.known])).toEqual([
      ["instagram", 30, true],
      ["telegram", -3, true],
    ]);
    expect(stats.newFollowers).toBe(27);
  });

  it("with no earlier reading, growth starts at the first day inside the period", async () => {
    await recordFollowers(db, "instagram", 100, daysAgo(5));
    await recordFollowers(db, "instagram", 110, daysAgo(0));
    expect((await collectStats(db, periodFor("week", NOW))).newFollowers).toBe(10);
  });

  it("says growth is unknown rather than zero when nothing was read", async () => {
    expect((await collectStats(db, periodFor("week", NOW))).newFollowers).toBeNull();
  });

  it("ignores bad counts", async () => {
    await recordFollowers(db, "instagram", -1, NOW);
    await recordFollowers(db, "instagram", 1.5, NOW);
    expect((await collectStats(db, periodFor("week", NOW))).followers).toEqual([]);
  });

  it("a network that fails doesn't stop the others", async () => {
    const report = await snapshotFollowers(
      db,
      {
        instagram: async () => {
          throw new Error("token expired");
        },
        telegram: async () => 77,
      },
      NOW,
    );
    expect(report).toEqual({ read: 1, failed: 1, firstError: "Instagram: token expired" });
    expect((await collectStats(db, periodFor("week", NOW))).followers[0].end).toBe(77);
  });
});

describe("a period's posts", () => {
  it("counts only posts inside it, sums views and counts goals", async () => {
    await live("linkedin", daysAgo(1), 500, "attract");
    await live("linkedin", daysAgo(2), 300, "attract");
    await live("telegram", daysAgo(3), null);
    await live("telegram", daysAgo(20), 9999, "trust");
    const stats = await collectStats(db, periodFor("week", NOW));
    expect(stats.published).toBe(3);
    expect(stats.measured).toBe(2);
    expect(stats.views).toBe(800);
    expect(stats.mix.find((entry) => entry.goal === "attract")?.posts).toBe(2);
    expect(stats.mix.find((entry) => entry.goal === null)?.posts).toBe(1);
    expect(stats.mix.find((entry) => entry.goal === "trust")?.posts).toBe(0);
  });

  it("a post at the very end of the last day is in, the next midnight is out", async () => {
    await live("telegram", new Date(2026, 11, 14, 23, 59), 1);
    await live("telegram", new Date(2026, 11, 15, 0, 0), 1);
    expect((await collectStats(db, periodFor("week", NOW))).published).toBe(1);
  });
});
