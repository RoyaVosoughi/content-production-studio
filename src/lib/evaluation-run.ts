import { and, desc, eq } from "drizzle-orm";
import { getTeamSettings } from "./agents/team";
import type { Db } from "./db/client";
import { evaluations, teamSettings, type EvaluationRun } from "./db/schema";
import { StudioError } from "./errors";
import { currentEvaluation, evaluatePeriod, type StoredEvaluation } from "./evaluation";
import { customPeriod, dayKey, periodFor, type Period } from "./evaluation-stats";
import type { Language } from "./language";
import type { StudioDeps } from "./studio";

// Evaluation, step 6: the run time. You choose how often the studio evaluates by itself. When it
// is due, the scheduler makes the evaluation (steps 1 to 3) and leaves it as a draft waiting for
// you. It never approves a plan: that stays yours (step 4).

export const EVERY = ["off", "daily", "weekly", "biweekly", "monthly", "date"] as const;
export type Every = (typeof EVERY)[number];

const DAY = 24 * 3600 * 1000;
const NONE: EvaluationRun = { every: "off", date: null, language: "en", lastRunDay: null, lastTriedDay: null, lastOutcome: null, lastMessage: "" };

const dayAt = (key: string) => {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
};

export async function getEvaluationRun(db: Db): Promise<EvaluationRun> {
  return { ...NONE, ...((await getTeamSettings(db)).evaluationRun ?? {}) };
}

/** Saves how often to evaluate. Changing it keeps the record of the last run, so a new setting does not repeat today's work. */
export async function saveEvaluationRun(db: Db, input: { every: string; date?: string; language: Language }): Promise<EvaluationRun> {
  if (!(EVERY as readonly string[]).includes(input.every)) throw new StudioError("Choose how often to evaluate.");
  const every = input.every as Every;
  let date: string | null = null;
  if (every === "date") {
    date = input.date ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || dayKey(dayAt(date)) !== date) throw new StudioError("Choose a real day to evaluate on.");
    if (date < dayKey(new Date())) throw new StudioError("Choose today or a day in the future.");
  }
  const run: EvaluationRun = { ...(await getEvaluationRun(db)), every, date, language: input.language === "fa" ? "fa" : "en" };
  await db.update(teamSettings).set({ evaluationRun: run }).where(eq(teamSettings.id, 1));
  return run;
}

/** The days a run covers: a week for daily and weekly, two weeks, or a month. */
export function runPeriod(every: Every, now = new Date()): Period {
  if (every === "biweekly") {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const first = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 13);
    return customPeriod(dayKey(first), dayKey(today)) as Period;
  }
  return periodFor(every === "monthly" || every === "date" ? "month" : "week", now);
}

/** Is a run due today? Pure, so it can be tested without a clock. A first run is due as soon as the setting is on. */
export function isRunDue(run: EvaluationRun, now = new Date()): boolean {
  const today = dayKey(now);
  if (run.every === "off" || run.lastTriedDay === today) return false;
  if (run.every === "date") return !!run.date && today >= run.date && (!run.lastRunDay || run.lastRunDay < run.date);
  if (!run.lastRunDay) return true;
  const last = dayAt(run.lastRunDay);
  if (run.every === "daily") return run.lastRunDay < today;
  if (run.every === "weekly") return now.getTime() - last.getTime() >= 7 * DAY;
  if (run.every === "biweekly") return now.getTime() - last.getTime() >= 14 * DAY;
  return dayKey(new Date(last.getFullYear(), last.getMonth() + 1, last.getDate())) <= today;
}

async function record(db: Db, run: EvaluationRun, change: Partial<EvaluationRun>) {
  await db.update(teamSettings).set({ evaluationRun: { ...run, ...change } }).where(eq(teamSettings.id, 1));
}

/**
 * Makes the evaluation if one is due and leaves it as a draft. Returns what happened, or null when
 * nothing was due. An existing plan for the period is never rewritten, and nothing is approved.
 */
export async function runEvaluationIfDue(deps: Pick<StudioDeps, "db" | "writer">, now = new Date()): Promise<EvaluationRun["lastOutcome"]> {
  const { db } = deps;
  const run = await getEvaluationRun(db);
  if (!isRunDue(run, now)) return null;
  const today = dayKey(now);
  const period = runPeriod(run.every, now);
  const tried = (lastOutcome: NonNullable<EvaluationRun["lastOutcome"]>, lastMessage: string, ran: boolean) =>
    record(db, run, { lastTriedDay: today, lastOutcome, lastMessage, ...(ran && { lastRunDay: today }) });
  try {
    if (await currentEvaluation(db, run.language, period)) {
      await tried("existing", "A plan for this period already existed, so it was left as it is.", true);
      return "existing";
    }
    await evaluatePeriod(deps, period, run.language);
    await tried("made", "", true);
    return "made";
  } catch (error) {
    const expected = error instanceof StudioError;
    const message = expected ? error.message : "The evaluation could not be made. It will be tried again tomorrow.";
    if (!expected) console.error("The scheduled evaluation failed:", error);
    // Nothing live in the period is not a failure: it is tried again tomorrow, when there may be posts.
    const empty = expected && /nothing went live/i.test(error.message);
    await tried(empty ? "empty" : "failed", message, false);
    return empty ? "empty" : "failed";
  }
}

/** Plans still waiting for your approval (made by the schedule or by you), newest first. */
export async function waitingPlans(db: Db, language: Language): Promise<StoredEvaluation[]> {
  return db
    .select()
    .from(evaluations)
    .where(and(eq(evaluations.status, "draft"), eq(evaluations.language, language)))
    .orderBy(desc(evaluations.createdAt))
    .limit(5);
}
