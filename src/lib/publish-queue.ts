import { and, asc, eq } from "drizzle-orm";
import { currentDraft, type DraftInfo } from "./publish-draft";
import { getWeekPlan, loadWeek } from "./calendar";
import type { Db } from "./db/client";
import { ideas, pieceVersions, pieces, publications, publishChoices, scheduledPosts, studioItems, type PieceContent } from "./db/schema";
import { StudioError } from "./errors";
import { isPlatform, type Platform } from "./platforms";

// The Publish stage, step 1: every package sent from a tab waits here, and you choose how it goes
// out. Nothing is sent from this step; the choice is kept for the steps after it.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MAX_DAYS_AHEAD = 90;
/** How many weeks of the calendar are searched for a suggested time. */
const SUGGEST_WEEKS = 4;

export type PublishMode = "now" | "schedule";
export type Audience = "followers" | "trial";

/** Only a Reel can be shown to people who don't follow yet. */
export const TRIAL_PLATFORMS: readonly Platform[] = ["reel"];

export type QueueEntry = {
  pieceId: string;
  ideaId: string;
  title: string;
  platform: Platform;
  version: number;
  goal: string | null;
  /** What the post is doing now: waiting in the queue, scheduled, being sent, or a send that needs attention. */
  state: "waiting" | "scheduled" | "sending" | "failed" | "unknown";
  error: string | null;
  /** The choice for this exact version, or null when none is made or it was made for an older version. */
  choice: { mode: PublishMode; at: Date | null; audience: Audience } | null;
  /** The time the weekly calendar would give this post, or the next usual time. */
  /** The draft made in step 2 for this version, or null. */
  draft: DraftInfo | null;
  /** The exact content of this version, shown for the check in step 3. */
  content: PieceContent;
  /** When the post is scheduled to go out, once it is. */
  scheduledAt: Date | null;
  suggestedAt: Date;
  createdAt: Date;
};

/** Saves how this version should go out. Choosing again replaces the earlier choice. */
export async function chooseMode(
  db: Db,
  pieceId: string,
  version: number,
  input: { mode: string; at?: Date | null; audience?: string },
  now = new Date(),
) {
  const [piece] = await db.select().from(pieces).where(eq(pieces.id, pieceId));
  if (!piece) throw new StudioError("This post no longer exists.");
  if (piece.currentVersion !== version) throw new StudioError("This post changed since you opened it. Reload and review the latest version.");
  const [publication] = await db.select().from(publications).where(eq(publications.pieceId, pieceId));
  if (publication?.status === "posted") throw new StudioError("This post is already live.");

  if (input.mode !== "now" && input.mode !== "schedule") throw new StudioError("Choose whether to post now or at a time.");
  let at: Date | null = null;
  if (input.mode === "schedule") {
    at = input.at ?? null;
    if (!at || Number.isNaN(at.getTime())) throw new StudioError("Choose a date and time.");
    if (at.getTime() < now.getTime() + MINUTE) throw new StudioError("Choose a time in the future, or post it now.");
    if (at.getTime() > now.getTime() + MAX_DAYS_AHEAD * DAY) throw new StudioError(`Choose a time within the next ${MAX_DAYS_AHEAD} days.`);
  }
  const audience = (input.audience || "followers") as Audience;
  if (audience !== "followers" && audience !== "trial") throw new StudioError("Choose followers or Trial.");
  if (audience === "trial" && !TRIAL_PLATFORMS.includes(piece.platform as Platform)) {
    throw new StudioError("Only a Reel can go out as a Trial.");
  }
  const values = { version, mode: input.mode as PublishMode, at, audience, updatedAt: new Date() };
  await db
    .insert(publishChoices)
    .values({ pieceId, ...values })
    .onConflictDoUpdate({ target: publishChoices.pieceId, set: values });
}

/** Takes a choice back, so the post asks for it again. */
export async function clearChoice(db: Db, pieceId: string) {
  await db.delete(publishChoices).where(eq(publishChoices.pieceId, pieceId));
}

/** The next time the weekly pattern would use, tomorrow or later, for posts the calendar doesn't place. */
function nextUsualTime(time: string, now: Date): Date {
  const [hour, minute] = time.split(":").map(Number);
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
  if (at.getTime() < now.getTime() + 60 * MINUTE) at.setDate(at.getDate() + 1);
  return at;
}

/** Everything sent from the tabs that is not live yet, oldest first, in one content language. */
export async function publishQueue(db: Db, language: string, firstDay: number, now = new Date()): Promise<QueueEntry[]> {
  const rows = await db
    .select({ piece: pieces, idea: ideas, publication: publications, schedule: scheduledPosts, choice: publishChoices, item: studioItems, version: pieceVersions.content })
    .from(pieces)
    .innerJoin(ideas, eq(ideas.id, pieces.ideaId))
    .leftJoin(publications, eq(publications.pieceId, pieces.id))
    .leftJoin(scheduledPosts, eq(scheduledPosts.pieceId, pieces.id))
    .leftJoin(publishChoices, eq(publishChoices.pieceId, pieces.id))
    .leftJoin(studioItems, eq(studioItems.pieceId, pieces.id))
    .innerJoin(pieceVersions, and(eq(pieceVersions.pieceId, pieces.id), eq(pieceVersions.version, pieces.currentVersion)))
    .where(and(eq(ideas.language, language)))
    .orderBy(asc(pieces.createdAt));

  // The calendar's own suggestions, looked up once for the next few weeks.
  const suggested = new Map<string, Date>();
  const plan = await getWeekPlan(db);
  for (let week = 0; week < SUGGEST_WEEKS; week++) {
    const { days } = await loadWeek(db, language, firstDay, week, now);
    for (const day of days) {
      for (const slot of day.slots) if (slot.kind === "suggested") suggested.set(slot.post.pieceId, slot.at);
    }
  }

  const entries: QueueEntry[] = [];
  for (const { piece, idea, publication, schedule, choice, item, version } of rows) {
    if (!isPlatform(piece.platform) || publication?.status === "posted") continue;
    let state: QueueEntry["state"] = "waiting";
    if (publication?.status === "sending") state = "sending";
    else if (publication?.status === "failed") state = "failed";
    else if (publication?.status === "unknown") state = "unknown";
    else if (schedule && schedule.status === "waiting" && schedule.version === piece.currentVersion) state = "scheduled";
    entries.push({
      pieceId: piece.id,
      ideaId: idea.id,
      title: idea.title,
      platform: piece.platform as Platform,
      version: piece.currentVersion,
      goal: item?.goal ?? null,
      state,
      error: publication?.error ?? null,
      choice:
        choice && choice.version === piece.currentVersion ? { mode: choice.mode, at: choice.at, audience: choice.audience } : null,
      draft: await currentDraft(db, piece.id, now),
      content: version,
      scheduledAt: state === "scheduled" ? schedule!.at : null,
      suggestedAt: suggested.get(piece.id) ?? nextUsualTime(plan.time, now),
      createdAt: piece.createdAt,
    });
  }
  return entries;
}
