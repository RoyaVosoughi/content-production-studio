import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Evaluation, WritingModel } from "@/lib/ai/types";
import type { Db } from "@/lib/db/client";
import { evaluations, ideas, pieces, pieceVersions, postResults, publications } from "@/lib/db/schema";
import { approveEvaluation, currentEvaluation, dashboardBrief, earlierPlans, evaluatePeriod, reopenEvaluation, saveEvaluationEdit } from "@/lib/evaluation";
import { collectStats, periodFor, recordFollowers } from "@/lib/evaluation-stats";
import type { Platform } from "@/lib/platforms";
import { StudioError } from "@/lib/errors";
import { studioDb } from "./fixtures/brand";

let db: Db;
let evaluate: ReturnType<typeof vi.fn>;
const writer = () => ({ evaluate, learn: vi.fn() }) as unknown as WritingModel;
const NOW = new Date();
const daysAgo = (days: number) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - days, 10, 0);

const REPLY: Evaluation = {
  good: ["  The reel got 900 views, well above your usual.  ", ""],
  weak: ["The Telegram post got 10 views."],
  focus: ["Make more reels about ordering."],
  why: "Only a few posts, so treat this as a hint.",
};

async function live(platform: Platform, postedAt: Date, views: number) {
  const [idea] = await db
    .insert(ideas)
    .values({ language: "en", title: "Idea", hook: "H", angle: "A", whyNow: "N", pillar: "Baking", sources: [], status: "approved" })
    .returning();
  const [piece] = await db.insert(pieces).values({ ideaId: idea.id, platform, currentVersion: 1 }).returning();
  await db.insert(pieceVersions).values({ pieceId: piece.id, version: 1, content: { body: "Body text" }, origin: "ai", scenarioVersion: 1 });
  await db.insert(publications).values({ pieceId: piece.id, version: 1, status: "posted", postedAt });
  await db.insert(postResults).values({ pieceId: piece.id, numbers: { views } });
}

beforeEach(async () => {
  db = await studioDb();
  evaluate = vi.fn(async () => REPLY);
});

describe("the dashboard the AI reads", () => {
  it("lists the numbers, followers and each post, and says what is not known", async () => {
    await live("telegram", daysAgo(1), 120);
    await recordFollowers(db, "telegram", 50, daysAgo(0));
    const brief = dashboardBrief(await collectStats(db, periodFor("week")));
    expect(brief).toContain("Published: 1 posts, 1 of them with numbers.");
    expect(brief).toContain("Total views: 120.");
    expect(brief).toContain("New followers: not known");
    expect(brief).toContain("Telegram followers: 50 to 50 (one reading only).");
    expect(brief).toContain("views 120");
  });
});

describe("evaluating a period", () => {
  it("refuses a period with no posts and never calls the AI", async () => {
    await expect(evaluatePeriod({ db, writer: writer() }, periodFor("week"), "en")).rejects.toThrow(StudioError);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("saves a draft with tidy points and gives the AI the dashboard", async () => {
    await live("telegram", daysAgo(1), 120);
    const row = await evaluatePeriod({ db, writer: writer() }, periodFor("week"), "en");
    expect(row.status).toBe("draft");
    expect(row.content.good).toEqual(["The reel got 900 views, well above your usual."]);
    expect(evaluate.mock.calls[0][1].dashboard).toContain("Total views: 120.");
    expect((await currentEvaluation(db, "en", periodFor("week")))?.id).toBe(row.id);
    expect(await currentEvaluation(db, "fa", periodFor("week"))).toBeNull();
  });

  it("with feedback, writes a new draft that remembers the old one and sends both to the AI", async () => {
    await live("telegram", daysAgo(1), 120);
    const first = await evaluatePeriod({ db, writer: writer() }, periodFor("week"), "en");
    evaluate.mockResolvedValueOnce({ ...REPLY, weak: [] });
    const second = await evaluatePeriod({ db, writer: writer() }, periodFor("week"), "en", "Ignore the Telegram post");
    expect(second.id).toBe(first.id);
    expect(second.version).toBe(2);
    expect(second.previous?.weak).toEqual(["The Telegram post got 10 views."]);
    expect(second.feedback).toBe("Ignore the Telegram post");
    expect(evaluate.mock.calls[1][1].revise).toMatchObject({ request: "Ignore the Telegram post" });
    expect(await db.select().from(evaluations)).toHaveLength(1);
  });

  it("refuses feedback before there is an evaluation, and any change once approved", async () => {
    await live("telegram", daysAgo(1), 120);
    await expect(evaluatePeriod({ db, writer: writer() }, periodFor("week"), "en", "Change it")).rejects.toThrow(/first/);
    await evaluatePeriod({ db, writer: writer() }, periodFor("week"), "en");
    await db.update(evaluations).set({ status: "approved" });
    await expect(evaluatePeriod({ db, writer: writer() }, periodFor("week"), "en", "Change it")).rejects.toThrow(/already approved/);
  });

  it("refuses an answer with nothing in it and keeps nothing", async () => {
    await live("telegram", daysAgo(1), 120);
    evaluate.mockResolvedValue({ good: [" "], weak: [], focus: [], why: "" });
    await expect(evaluatePeriod({ db, writer: writer() }, periodFor("week"), "en")).rejects.toThrow(/No evaluation/);
    expect(await db.select().from(evaluations)).toHaveLength(0);
  });

  it("refuses to overwrite a draft that changed while the AI was working", async () => {
    await live("telegram", daysAgo(1), 120);
    await evaluatePeriod({ db, writer: writer() }, periodFor("week"), "en");
    evaluate.mockImplementationOnce(async () => {
      await db.update(evaluations).set({ version: 5 });
      return REPLY;
    });
    await expect(evaluatePeriod({ db, writer: writer() }, periodFor("week"), "en", "Again")).rejects.toThrow(/changed/);
  });

  it("gives the AI only approved plans from earlier periods", async () => {
    await live("telegram", daysAgo(1), 120);
    const old = { language: "en", periodKind: "custom", content: { good: ["Old good"], weak: [], focus: ["Old focus"], why: "" } };
    await db.insert(evaluations).values({ ...old, periodFrom: daysAgo(40), periodTo: daysAgo(33), status: "approved" });
    await db.insert(evaluations).values({ ...old, periodFrom: daysAgo(30), periodTo: daysAgo(23), status: "draft" });
    await evaluatePeriod({ db, writer: writer() }, periodFor("week"), "en");
    const plans = evaluate.mock.calls[0][1].earlierPlans as string[];
    expect(plans).toHaveLength(1);
    expect(plans[0]).toContain("Work more on: Old focus");
    expect(await earlierPlans(db, "fa", new Date())).toEqual([]);
  });
});

describe("approving the plan", () => {
  async function draft() {
    await live("telegram", daysAgo(1), 120);
    return evaluatePeriod({ db, writer: writer() }, periodFor("week"), "en");
  }

  it("keeps your own wording and counts it as a new version", async () => {
    const row = await draft();
    const saved = await saveEvaluationEdit(db, row.id, row.version, { good: [" Mine "], weak: [], focus: ["Do more reels", "Do more reels  "], why: "" });
    expect(saved.content).toEqual({ good: ["Mine"], weak: [], focus: ["Do more reels", "Do more reels"], why: "" });
    expect(saved.version).toBe(row.version + 1);
    expect(saved.previous).toEqual(row.content);
    await expect(saveEvaluationEdit(db, row.id, saved.version, { good: [], weak: [], focus: [], why: "x" })).rejects.toThrow(/at least one/);
  });

  it("refuses a change made from an out-of-date page", async () => {
    const row = await draft();
    await saveEvaluationEdit(db, row.id, row.version, { good: ["A"], weak: [], focus: [], why: "" });
    await expect(approveEvaluation(db, row.id, row.version)).rejects.toThrow(/changed since/);
    await expect(saveEvaluationEdit(db, row.id, row.version, { good: ["B"], weak: [], focus: [], why: "" })).rejects.toThrow(/changed since/);
  });

  it("approves exactly the version you saw, then locks it", async () => {
    const row = await draft();
    const approved = await approveEvaluation(db, row.id, row.version);
    expect(approved.status).toBe("approved");
    expect(approved.approvedAt).not.toBeNull();
    await expect(approveEvaluation(db, row.id, approved.version)).rejects.toThrow(/already approved/);
    await expect(saveEvaluationEdit(db, row.id, approved.version, { good: ["A"], weak: [], focus: [], why: "" })).rejects.toThrow(/already approved/);
  });

  it("an approved plan is read by the next period's evaluation, and can be reopened", async () => {
    const row = await draft();
    await db.update(evaluations).set({ periodFrom: daysAgo(40), periodTo: daysAgo(33) });
    await approveEvaluation(db, row.id, row.version);
    expect(await earlierPlans(db, "en", new Date())).toHaveLength(1);
    const reopened = await reopenEvaluation(db, row.id);
    expect(reopened.status).toBe("draft");
    expect(reopened.approvedAt).toBeNull();
    expect(await earlierPlans(db, "en", new Date())).toHaveLength(0);
    await expect(reopenEvaluation(db, row.id)).rejects.toThrow(/not approved/);
  });
});
