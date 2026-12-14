import { and, asc, desc, eq, lt } from "drizzle-orm";
import type { Db } from "./db/client";
import { followerCounts } from "./db/schema";
import { GOALS, type Goal } from "./pipeline-steps";
import type { Platform } from "./platforms";
import { resultsOverview, type RankedRow } from "./results";

// Evaluation, step 1: collect the stats. Follower counts are read once a day and kept, and for any
// period the studio can say what went out, what it earned and how many people followed. Worked out
// by code, so it costs nothing; the dashboard (step 2) and the AI evaluator (step 3) read this.

const DAY = 24 * 3600 * 1000;

/** The platforms whose follower count the studio can read by itself. */
export const FOLLOWER_PLATFORMS: Platform[] = ["instagram", "telegram"];

/** Followers belong to the account, not to a kind of post, so these are the accounts' own names. */
export const ACCOUNT_NAMES: Partial<Record<Platform, string>> = { instagram: "Instagram", telegram: "Telegram" };

export type FollowerReaders = Partial<Record<Platform, () => Promise<number>>>;

export type PeriodKind = "week" | "month" | "custom";

/** A stretch of whole local days: `from` is its first moment, `to` is the moment after its last. */
export type Period = { kind: PeriodKind; from: Date; to: Date };

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** The local day as YYYY-MM-DD. */
export function dayKey(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** "This week" is the last seven days up to today; "this month" is the last thirty. Custom is whole days. */
export function periodFor(kind: "week" | "month", now = new Date()): Period {
  const to = new Date(startOfDay(now).getTime() + DAY);
  const days = kind === "week" ? 7 : 30;
  return { kind, from: new Date(to.getFullYear(), to.getMonth(), to.getDate() - days), to };
}

/** A custom period from two YYYY-MM-DD days, both included. Null when either is not a real day or they are in the wrong order. */
export function customPeriod(first: string, last: string): Period | null {
  const read = (value: string) => {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return dayKey(date) === value ? date : null;
  };
  const from = read(first);
  const lastDay = read(last);
  if (!from || !lastDay || lastDay < from) return null;
  return { kind: "custom", from, to: new Date(lastDay.getFullYear(), lastDay.getMonth(), lastDay.getDate() + 1) };
}

/** Saves a day's follower count; reading again the same day replaces it. */
export async function recordFollowers(db: Db, platform: Platform, count: number, now = new Date()) {
  if (!Number.isInteger(count) || count < 0) return;
  const values = { count, readAt: now };
  await db
    .insert(followerCounts)
    .values({ platform, day: dayKey(now), ...values })
    .onConflictDoUpdate({ target: [followerCounts.platform, followerCounts.day], set: values });
}

export type FollowerRead = { read: number; failed: number; firstError: string | null };

/** Reads every network that can be read and saves today's counts. One network failing doesn't stop the rest. */
export async function snapshotFollowers(db: Db, readers: FollowerReaders, now = new Date()): Promise<FollowerRead> {
  const report: FollowerRead = { read: 0, failed: 0, firstError: null };
  for (const platform of FOLLOWER_PLATFORMS) {
    const reader = readers[platform];
    if (!reader) continue;
    try {
      await recordFollowers(db, platform, await reader(), now);
      report.read++;
    } catch (error) {
      report.failed++;
      report.firstError ??= `${ACCOUNT_NAMES[platform]}: ${error instanceof Error ? error.message : "no answer."}`;
    }
  }
  return report;
}

export type FollowerChange = {
  platform: Platform;
  /** The count on the last day read before the period, or the first day inside it when there was none. */
  start: number;
  end: number;
  /** end - start; negative when people left. */
  change: number;
  /** False when the period has fewer than two readings, so the change is not known. */
  known: boolean;
};

async function followerChange(db: Db, platform: Platform, period: Period): Promise<FollowerChange | null> {
  const first = dayKey(period.from);
  const last = dayKey(new Date(period.to.getTime() - DAY / 2));
  const inside = (await db.select().from(followerCounts).where(eq(followerCounts.platform, platform)).orderBy(asc(followerCounts.day))).filter(
    (row) => row.day >= first && row.day <= last,
  );
  if (inside.length === 0) return null;
  const [before] = await db
    .select()
    .from(followerCounts)
    .where(and(eq(followerCounts.platform, platform), lt(followerCounts.day, first)))
    .orderBy(desc(followerCounts.day))
    .limit(1);
  const start = before?.count ?? inside[0].count;
  const end = inside[inside.length - 1].count;
  return { platform, start, end, change: end - start, known: before !== undefined || inside.length > 1 };
}

export type GoalMix = { goal: Goal | null; posts: number };

export type PeriodStats = {
  period: Period;
  /** Everything that went live in the period, newest first, with its numbers if any. */
  posts: RankedRow[];
  published: number;
  /** Posts with numbers, so the totals can say how complete they are. */
  measured: number;
  views: number;
  followers: FollowerChange[];
  /** Total of the known changes across networks; null when no network's change is known. */
  newFollowers: number | null;
  /** How many posts served each goal; `goal: null` is posts made another way. */
  mix: GoalMix[];
};

/** Collects what the studio knows about one period. Posts are scored against all your posts, not only these. */
export async function collectStats(db: Db, period: Period): Promise<PeriodStats> {
  const all = await resultsOverview(db);
  const posts = all.filter((row) => row.postedAt && row.postedAt >= period.from && row.postedAt < period.to);
  const measured = posts.filter((row) => row.numbers);
  const followers: FollowerChange[] = [];
  for (const platform of FOLLOWER_PLATFORMS) {
    const change = await followerChange(db, platform, period);
    if (change) followers.push(change);
  }
  const known = followers.filter((entry) => entry.known);
  return {
    period,
    posts,
    published: posts.length,
    measured: measured.length,
    views: measured.reduce((sum, row) => sum + (row.numbers?.views ?? 0), 0),
    followers,
    newFollowers: known.length > 0 ? known.reduce((sum, entry) => sum + entry.change, 0) : null,
    mix: [...GOALS, null]
      .map((goal) => ({ goal, posts: posts.filter((row) => row.goal === goal).length }))
      .filter((entry) => entry.goal !== null || entry.posts > 0),
  };
}
