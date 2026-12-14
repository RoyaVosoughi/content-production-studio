import { and, desc, eq, lt } from "drizzle-orm";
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
