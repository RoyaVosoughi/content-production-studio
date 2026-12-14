import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Evaluation, WritingModel } from "@/lib/ai/types";
import type { Db } from "@/lib/db/client";
import { evaluations, ideas, pieces, pieceVersions, postResults, publications } from "@/lib/db/schema";
import { getEvaluationRun, isRunDue, runEvaluationIfDue, runPeriod, saveEvaluationRun, waitingPlans } from "@/lib/evaluation-run";
import { dayKey } from "@/lib/evaluation-stats";
import { StudioError } from "@/lib/errors";
import { studioDb } from "./fixtures/brand";

let db: Db;
let evaluate: ReturnType<typeof vi.fn>;
const writer = () => ({ evaluate, learn: vi.fn() }) as unknown as WritingModel;
const NOW = new Date();
const REPLY: Evaluation = { good: ["Good one"], weak: ["Weak one"], focus: ["More of this"], why: "Hint." };
const base = { every: "weekly" as const, date: null, language: "en" as const, lastRunDay: null, lastTriedDay: null, lastOutcome: null, lastMessage: "" };
const daysAgo = (days: number) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - days, 10, 0);
const key = (days: number) => dayKey(daysAgo(days));

async function live() {
  const [idea] = await db.insert(ideas).values({ language: "en", title: "I", hook: "H", angle: "A", whyNow: "N", pillar: "P", sources: [], status: "approved" }).returning();
  const [piece] = await db.insert(pieces).values({ ideaId: idea.id, platform: "telegram", currentVersion: 1 }).returning();
  await db.insert(pieceVersions).values({ pieceId: piece.id, version: 1, content: { body: "Body" }, origin: "ai", scenarioVersion: 1 });
  await db.insert(publications).values({ pieceId: piece.id, version: 1, status: "posted", postedAt: daysAgo(1) });
  await db.insert(postResults).values({ pieceId: piece.id, numbers: { views: 50 } });
}

beforeEach(async () => {
  db = await studioDb();
  evaluate = vi.fn(async () => REPLY);
});

describe("when a run is due", () => {
  it("never when off, and at once the first time when on", () => {
    expect(isRunDue({ ...base, every: "off" }, NOW)).toBe(false);
    for (const every of ["daily", "weekly", "biweekly", "monthly"] as const) expect(isRunDue({ ...base, every }, NOW)).toBe(true);
  });

  it("waits out each interval after the last run", () => {
    expect(isRunDue({ ...base, every: "daily", lastRunDay: key(0) }, NOW)).toBe(false);
    expect(isRunDue({ ...base, every: "daily", lastRunDay: key(1) }, NOW)).toBe(true);
    expect(isRunDue({ ...base, every: "weekly", lastRunDay: key(6) }, NOW)).toBe(false);
    expect(isRunDue({ ...base, every: "weekly", lastRunDay: key(7) }, NOW)).toBe(true);
    expect(isRunDue({ ...base, every: "biweekly", lastRunDay: key(13) }, NOW)).toBe(false);
    expect(isRunDue({ ...base, every: "biweekly", lastRunDay: key(14) }, NOW)).toBe(true);
    expect(isRunDue({ ...base, every: "monthly", lastRunDay: key(20) }, NOW)).toBe(false);
    expect(isRunDue({ ...base, every: "monthly", lastRunDay: key(32) }, NOW)).toBe(true);
  });

  it("does not try twice in a day, even after a failure", () => {
    expect(isRunDue({ ...base, every: "daily", lastTriedDay: key(0) }, NOW)).toBe(false);
    expect(isRunDue({ ...base, every: "daily", lastTriedDay: key(1) }, NOW)).toBe(true);
  });

  it("runs once on a chosen day, on or after it", () => {
    expect(isRunDue({ ...base, every: "date", date: dayKey(new Date(NOW.getTime() + 2 * 86400000)) }, NOW)).toBe(false);
    expect(isRunDue({ ...base, every: "date", date: key(0) }, NOW)).toBe(true);
    expect(isRunDue({ ...base, every: "date", date: key(1), lastRunDay: key(0) }, NOW)).toBe(false);
  });

  it("covers a week, two weeks or a month", () => {
    const days = (every: Parameters<typeof runPeriod>[0]) => Math.round((runPeriod(every, NOW).to.getTime() - runPeriod(every, NOW).from.getTime()) / 86400000);
    expect([days("daily"), days("weekly"), days("biweekly"), days("monthly")]).toEqual([7, 7, 14, 30]);
  });
});

describe("saving the run time", () => {
  it("keeps it, and refuses an unknown choice or a day in the past", async () => {
    await saveEvaluationRun(db, { every: "monthly", language: "fa" });
    expect(await getEvaluationRun(db)).toMatchObject({ every: "monthly", language: "fa" });
    await expect(saveEvaluationRun(db, { every: "hourly", language: "en" })).rejects.toThrow(StudioError);
    await expect(saveEvaluationRun(db, { every: "date", date: "2020-01-01", language: "en" })).rejects.toThrow(StudioError);
    await expect(saveEvaluationRun(db, { every: "date", date: "", language: "en" })).rejects.toThrow(StudioError);
  });
});

describe("the scheduled run", () => {
  it("does nothing while off", async () => {
    expect(await runEvaluationIfDue({ db, writer: writer() }, NOW)).toBeNull();
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("leaves a draft waiting, never an approved plan, and does not run again that day", async () => {
    await live();
    await saveEvaluationRun(db, { every: "daily", language: "en" });
    expect(await runEvaluationIfDue({ db, writer: writer() }, NOW)).toBe("made");
    const [row] = await db.select().from(evaluations);
    expect(row.status).toBe("draft");
    expect((await waitingPlans(db, "en")).length).toBe(1);
    expect(await runEvaluationIfDue({ db, writer: writer() }, NOW)).toBeNull();
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(await getEvaluationRun(db)).toMatchObject({ lastRunDay: key(0), lastOutcome: "made" });
  });

  it("records an empty period and tries again tomorrow, not today", async () => {
    await saveEvaluationRun(db, { every: "daily", language: "en" });
    expect(await runEvaluationIfDue({ db, writer: writer() }, NOW)).toBe("empty");
    expect(evaluate).not.toHaveBeenCalled();
    expect(await getEvaluationRun(db)).toMatchObject({ lastRunDay: null, lastTriedDay: key(0), lastOutcome: "empty" });
    expect(await runEvaluationIfDue({ db, writer: writer() }, NOW)).toBeNull();
  });

  it("records an AI failure and keeps the run due for the next day", async () => {
    await live();
    evaluate.mockRejectedValueOnce(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await saveEvaluationRun(db, { every: "daily", language: "en" });
    expect(await runEvaluationIfDue({ db, writer: writer() }, NOW)).toBe("failed");
    expect(await getEvaluationRun(db)).toMatchObject({ lastRunDay: null, lastOutcome: "failed" });
  });

  it("leaves an existing plan for the period alone", async () => {
    await live();
    await saveEvaluationRun(db, { every: "daily", language: "en" });
    await runEvaluationIfDue({ db, writer: writer() }, NOW);
    await db.update((await import("@/lib/db/schema")).teamSettings).set({ evaluationRun: { ...(await getEvaluationRun(db)), lastRunDay: null, lastTriedDay: null } });
    expect(await runEvaluationIfDue({ db, writer: writer() }, NOW)).toBe("existing");
    expect(evaluate).toHaveBeenCalledTimes(1);
  });
});
