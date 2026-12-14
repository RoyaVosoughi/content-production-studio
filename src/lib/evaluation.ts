import { and, desc, eq, lt, sql } from "drizzle-orm";
import { recordOwnerFeedback } from "./agents/team";
import type { Evaluation } from "./ai/types";
import type { Db } from "./db/client";
import { evaluations, type EvaluationContent } from "./db/schema";
import { ACCOUNT_NAMES, collectStats, dayKey, type Period, type PeriodStats } from "./evaluation-stats";
import { StudioError } from "./errors";
import type { Language } from "./language";
import { PLATFORM_NAMES } from "./platforms";
import { writingContext, type StudioDeps } from "./studio";

// Evaluation, step 3: the AI evaluator reads one period's dashboard and the plans you approved
// before, and says what was strong, what was weak and what to work on more. It is a draft until
// you approve it (step 4). Ask again with feedback and it writes a new draft.

const MAX_POINTS = 8;
const MAX_POINT_LENGTH = 400;
const MAX_POSTS_SHOWN = 30;
const EARLIER_PLANS = 3;
const FEEDBACK_LENGTH = 1000;

export type StoredEvaluation = typeof evaluations.$inferSelect;

/** The dashboard as plain lines, so the AI reads the same numbers the page shows. */
export function dashboardBrief(stats: PeriodStats): string {
  const last = new Date(stats.period.to.getTime() - 1);
  const lines = [
    `Period: ${dayKey(stats.period.from)} to ${dayKey(last)}`,
    `Published: ${stats.published} posts, ${stats.measured} of them with numbers.`,
    `Total views: ${stats.views}.`,
    stats.newFollowers === null ? "New followers: not known (fewer than two daily readings)." : `New followers: ${stats.newFollowers}.`,
    ...stats.followers.map((entry) => `${ACCOUNT_NAMES[entry.platform]} followers: ${entry.start} to ${entry.end}${entry.known ? "" : " (one reading only)"}.`),
    `Posts by goal: ${stats.mix.map((entry) => `${entry.goal ?? "no goal (made another way)"} ${entry.posts}`).join(", ")}.`,
    "Posts, newest first (standing is against the owner's own usual on that network; early means too few posts to compare):",
  ];
  for (const row of stats.posts.slice(0, MAX_POSTS_SHOWN)) {
    const numbers = row.numbers
      ? Object.entries(row.numbers)
          .map(([name, value]) => `${name} ${value}`)
          .join(", ")
      : "no numbers yet";
    const standing = row.standing ? `${row.standing}${row.score !== null ? ` ${row.score.toFixed(1)}` : ""}` : "unscored";
    lines.push(
      `- ${PLATFORM_NAMES[row.platform]}, ${row.postedAt ? dayKey(row.postedAt) : "?"}, goal ${row.goal ?? "none"}, topic "${row.pillar}", "${row.opening.slice(0, 100)}": ${numbers}; ${standing}`,
    );
  }
  if (stats.posts.length > MAX_POSTS_SHOWN) lines.push(`(${stats.posts.length - MAX_POSTS_SHOWN} older posts not listed)`);
  return lines.join("\n");
}

function planText(row: StoredEvaluation): string {
  const { good, weak, focus, why } = row.content;
  return [
    `Plan for the period ${dayKey(row.periodFrom)} to ${dayKey(new Date(row.periodTo.getTime() - 1))}:`,
    ...good.map((line) => `Good: ${line}`),
    ...weak.map((line) => `Weak: ${line}`),
    ...focus.map((line) => `Work more on: ${line}`),
    why && `Why: ${why}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** The plans you approved for earlier periods, newest first. */
export async function earlierPlans(db: Db, language: Language, before: Date): Promise<string[]> {
  const rows = await db
    .select()
    .from(evaluations)
    .where(and(eq(evaluations.language, language), eq(evaluations.status, "approved"), lt(evaluations.periodFrom, before)))
    .orderBy(desc(evaluations.periodFrom))
    .limit(EARLIER_PLANS);
  return rows.map(planText);
}

export async function currentEvaluation(db: Db, language: Language, period: Period): Promise<StoredEvaluation | null> {
  const [row] = await db
    .select()
    .from(evaluations)
    .where(and(eq(evaluations.language, language), eq(evaluations.periodFrom, period.from), eq(evaluations.periodTo, period.to)));
  return row ?? null;
}

const clean = (lines: string[]) =>
  lines
    .map((line) => line.replace(/\s+/g, " ").trim().slice(0, MAX_POINT_LENGTH))
    .filter(Boolean)
    .slice(0, MAX_POINTS);

function cleanEvaluation(result: Evaluation): EvaluationContent {
  return { good: clean(result.good), weak: clean(result.weak), focus: clean(result.focus), why: result.why.replace(/\s+/g, " ").trim().slice(0, 1200) };
}

/**
 * Makes the period's evaluation, or a new draft of it when you give feedback. Refused when the
 * period had no posts, when the plan is already approved, or when it changed while the AI worked.
 */
export async function evaluatePeriod({ db, writer }: Pick<StudioDeps, "db" | "writer">, period: Period, language: Language, request = ""): Promise<StoredEvaluation> {
  const stats = await collectStats(db, period);
  if (stats.published === 0) throw new StudioError("Nothing went live in this period, so there is nothing to evaluate.");
  const existing = await currentEvaluation(db, language, period);
  if (existing?.status === "approved") throw new StudioError("This plan is already approved.");
  const feedback = request.trim().slice(0, FEEDBACK_LENGTH);
  if (feedback && !existing) throw new StudioError("Make the evaluation first, then ask for a change.");

  const result = await writer.evaluate(await writingContext(db, language), {
    dashboard: dashboardBrief(stats),
    earlierPlans: await earlierPlans(db, language, period.from),
    today: dayKey(new Date()),
    ...(feedback && existing && { revise: { previous: existing.content, request: feedback } }),
  });
  const content = cleanEvaluation(result);
  if (!content.good.length && !content.weak.length && !content.focus.length) {
    throw new StudioError("No evaluation came back. Please try again.");
  }

  if (!existing) {
    const [row] = await db
      .insert(evaluations)
      .values({ language, periodKind: period.kind, periodFrom: period.from, periodTo: period.to, content })
      .onConflictDoNothing()
      .returning();
    if (!row) throw new StudioError("Another evaluation was just made for this period. Reload the page.");
    return row;
  }
  const [row] = await db
    .update(evaluations)
    .set({ content, previous: existing.content, feedback, version: existing.version + 1, updatedAt: new Date() })
    .where(and(eq(evaluations.id, existing.id), eq(evaluations.version, existing.version), eq(evaluations.status, "draft")))
    .returning();
  if (!row) throw new StudioError("This evaluation changed while the AI was working. Reload the page.");
  await recordOwnerFeedback(db, {
    agent: "scout",
    language,
    kind: "refined",
    subject: existing.id,
    detail: `{OWNER} asked for a new evaluation of a period: ${feedback}`,
  });
  return row;
}

async function requireDraft(db: Db, id: string, version: number): Promise<StoredEvaluation> {
  const [row] = await db.select().from(evaluations).where(eq(evaluations.id, id));
  if (!row) throw new StudioError("This evaluation no longer exists.");
  if (row.status === "approved") throw new StudioError("This plan is already approved. Reopen it to change it.");
  if (row.version !== version) throw new StudioError("This evaluation changed since you opened it. Reload the page.");
  return row;
}

/** Your own wording for the plan's points, one per line. The scout learns from the change. */
export async function saveEvaluationEdit(
  db: Db,
  id: string,
  version: number,
  edit: { good: string[]; weak: string[]; focus: string[]; why: string },
): Promise<StoredEvaluation> {
  const row = await requireDraft(db, id, version);
  const content = cleanEvaluation(edit);
  if (!content.good.length && !content.weak.length && !content.focus.length) throw new StudioError("Write at least one point.");
  const [saved] = await db
    .update(evaluations)
    .set({ content, previous: row.content, version: row.version + 1, updatedAt: new Date() })
    .where(and(eq(evaluations.id, id), eq(evaluations.version, version), eq(evaluations.status, "draft")))
    .returning();
  if (!saved) throw new StudioError("This evaluation changed since you opened it. Reload the page.");
  await recordOwnerFeedback(db, {
    agent: "scout",
    language: row.language as Language,
    kind: "edit",
    subject: id,
    detail: `{OWNER} rewrote the action plan by hand. It said: ${JSON.stringify(row.content)}. They made it: ${JSON.stringify(content)}.`,
  });
  return saved;
}

/** Approves the plan exactly as you see it. Only an approved plan is used by the scout and by later evaluations. */
export async function approveEvaluation(db: Db, id: string, version: number): Promise<StoredEvaluation> {
  const row = await requireDraft(db, id, version);
  const [approved] = await db
    .update(evaluations)
    .set({ status: "approved", approvedAt: new Date(), version: row.version + 1, updatedAt: new Date() })
    .where(and(eq(evaluations.id, id), eq(evaluations.version, version), eq(evaluations.status, "draft")))
    .returning();
  if (!approved) throw new StudioError("This evaluation changed since you opened it. Reload the page.");
  await recordOwnerFeedback(db, {
    agent: "scout",
    language: row.language as Language,
    kind: "approved",
    subject: id,
    detail: "{OWNER} approved the action plan for the next period.",
  });
  return approved;
}

/** Takes an approved plan back to a draft, so a mistake can be put right. */
export async function reopenEvaluation(db: Db, id: string): Promise<StoredEvaluation> {
  const [row] = await db
    .update(evaluations)
    .set({ status: "draft", approvedAt: null, version: sql`${evaluations.version} + 1`, updatedAt: new Date() })
    .where(and(eq(evaluations.id, id), eq(evaluations.status, "approved")))
    .returning();
  if (!row) throw new StudioError("This plan is not approved.");
  return row;
}

/** The newest plan you approved, preferring the language the scout is working in. Null when none is approved. */
export async function latestApprovedPlan(db: Db, language: Language): Promise<StoredEvaluation | null> {
  const rows = await db.select().from(evaluations).where(eq(evaluations.status, "approved")).orderBy(desc(evaluations.periodTo), desc(evaluations.approvedAt)).limit(10);
  return rows.find((row) => row.language === language) ?? rows[0] ?? null;
}

/** The approved plan as lines for the scout to weigh. They carry the period, so an old plan reads as old. */
export function approvedPlanLines(plan: StoredEvaluation | null): string[] {
  if (!plan) return [];
  const period = `${dayKey(plan.periodFrom)} to ${dayKey(new Date(plan.periodTo.getTime() - 1))}`;
  const { good, weak, focus } = plan.content;
  return [
    ...good.map((line) => `Approved plan (${period}), was good: ${line}`),
    ...weak.map((line) => `Approved plan (${period}), was weak: ${line}`),
    ...focus.map((line) => `Approved plan (${period}), work more on: ${line}`),
  ];
}
