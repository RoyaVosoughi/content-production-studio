import { and, eq, sql } from "drizzle-orm";
import { agentForPlatform } from "./agents/roster";
import { recordOwnerFeedback, recordSignal } from "./agents/team";
import { captionWithTags, parseHashtags } from "./carousel";
import type { Db } from "./db/client";
import { studioItems, templates } from "./db/schema";
import type { PieceContent, ReelData, ScriptPart } from "./db/schema";
import { StudioError } from "./errors";
import { cleanHooks, hookLimit } from "./hooks";
import type { Language } from "./language";
import { isGoal, type ReelStep } from "./pipeline-steps";
import { BODY_LIMITS, INSTAGRAM_HASHTAG_LIMIT, VIDEO_TITLE_LIMIT } from "./platforms";
import { cleanImage } from "./post-image";
import { hasPlaceholder } from "./scenario";
import { writingContext, type StudioDeps } from "./studio";
import { TEMPLATE_SIZE } from "./templates";

// The Reels tab's steps after the angle: new video or one you have, the hook, the script, the
// caption, the hashtags, the cover title and the cover. Everything is kept on the item's `reel`
// field. The raw video, its transcript, the edit, the captions and the render are done on the post
// the item becomes, with the video editor that already exists there.

type Item = typeof studioItems.$inferSelect;

const STALE = "This reel changed since you opened it. Reload and review the latest version.";
const COVER_TITLES = 3;
export const SCRIPT_LIMITS = { parts: 10, say: 400, show: 240 } as const;
const COVER_TITLE_LIMIT = 90;

export const EMPTY_REEL: ReelData = {
  branch: null,
  hooks: [],
  hook: null,
  script: null,
  previousScript: null,
  scriptApproved: false,
  caption: null,
  captionApproved: false,
  hashtags: [],
  hashtagsDone: false,
  coverTitles: [],
  coverTitle: null,
  cover: null,
  styleName: "",
  coverDone: false,
  editBrief: "",
  intro: false,
  outro: false,
  briefDone: false,
  storyboardDone: false,
};

export const reelOf = (item: Pick<Item, "reel">): ReelData => ({ ...EMPTY_REEL, ...item.reel });

/** The steps in the order they come, and the answers each one leaves behind. */
const ANSWERS: Partial<Record<ReelStep, Partial<ReelData>>> = {
  // What you wrote in the brief stays; only the agreement to it is asked for again.
  storyboard: { storyboardDone: false },
  brief: { briefDone: false, storyboardDone: false },
  cover: { cover: null, styleName: "", coverDone: false },
  titles: { coverTitle: null, cover: null, styleName: "", coverDone: false },
  hashtags: { hashtagsDone: false },
  caption: { caption: null, captionApproved: false, hashtags: [], hashtagsDone: false },
  script: { script: null, scriptApproved: false },
  hook: { hook: null },
  branch: { branch: null, hooks: [] },
};
const ORDER: ReelStep[] = ["branch", "hook", "script", "caption", "hashtags", "titles", "cover", "brief", "storyboard"];

/** What a step's answer clears, and every step after it. */
function clearedFrom(step: ReelStep): Partial<ReelData> {
  return ORDER.slice(ORDER.indexOf(step)).reduce((all, id) => ({ ...all, ...ANSWERS[id] }), {} as Partial<ReelData>);
}

async function openReel(db: Db, id: string): Promise<Item> {
  const [item] = await db.select().from(studioItems).where(eq(studioItems.id, id));
  if (!item) throw new StudioError("This item no longer exists.");
  if (item.channel !== "reels") throw new StudioError("This isn't a reel.");
  if (item.pieceId) throw new StudioError("This was already sent to publish. Change it on its post.");
  return item;
}

async function save(db: Db, id: string, data: ReelData) {
  await db.update(studioItems).set({ reel: data, updatedAt: new Date() }).where(eq(studioItems.id, id));
}

/** Writes the script only if nobody changed it since you opened the page. */
async function saveFrom(db: Db, item: Item, data: ReelData) {
  const moved = await db
    .update(studioItems)
    .set({ reel: data, version: sql`${studioItems.version} + 1`, updatedAt: new Date() })
    .where(and(eq(studioItems.id, item.id), eq(studioItems.version, item.version)))
    .returning({ id: studioItems.id });
  if (moved.length === 0) throw new StudioError(STALE);
}

const clip = (value: string, limit: number) => value.replace(/\r\n/g, "\n").trim().slice(0, limit);

function sourceOf(item: Item) {
  return item.sourceUrl || item.article
    ? { url: item.sourceUrl, title: item.sourceTitle, summary: item.summary, text: item.article ?? "" }
    : null;
}

/** The goal, the source and your view, which every step from the branch on needs answered. */
function needAngle(item: Item) {
  const goal = item.goal ?? "";
  if (!isGoal(goal) || item.article === null || item.angle === null) throw new StudioError("Finish the steps before this one first.");
  return { goal, angle: item.angle };
}

function needBranch(item: Item) {
  const data = reelOf(item);
  if (!data.branch) throw new StudioError("Choose new video or existing video first.");
  return data;
}

/** Step 4: a new video or one you have. Then the three hooks are written. */
export async function chooseBranch(deps: StudioDeps, id: string, branch: string) {
  const item = await openReel(deps.db, id);
  needAngle(item);
  if (branch !== "new" && branch !== "existing") throw new StudioError("Choose new video or existing video.");
  await save(deps.db, id, { ...reelOf(item), ...clearedFrom("branch"), branch });
  await writeHooks(deps, id);
}

/** Step 5: three openings of different kinds, written again whenever you ask. */
export async function writeHooks({ db, writer }: StudioDeps, id: string) {
  const item = await openReel(db, id);
  const { angle } = needAngle(item);
  const data = needBranch(item);
  const post = [item.topic, angle, item.summary, item.article?.slice(0, 1500)].filter(Boolean).join("\n\n");
  const options = cleanHooks("reel", await writer.writeHooks(await writingContext(db, item.language as Language), { platform: "reel", content: { body: post } }));
  if (options.length === 0) throw new StudioError("No hooks came back. Please try again.");
  await save(db, id, { ...data, hooks: options });
}

/** Step 5: the hook you picked or wrote. Whatever was built on the old one is done again. */
export async function chooseHook(db: Db, id: string, text: string) {
  const item = await openReel(db, id);
  const data = needBranch(item);
  const hook = text.replace(/\s+/g, " ").trim();
  if (!hook) throw new StudioError("Choose a hook or write your own.");
  if (hook.length > hookLimit("reel")) throw new StudioError(`The hook can be up to ${hookLimit("reel")} characters, so it shows before "see more".`);
  if (hasPlaceholder({ body: hook })) throw new StudioError("Replace the text in square brackets first.");
  if (hook === data.hook) return;
  await save(db, id, { ...data, ...clearedFrom("script"), hook });
  // Which kind you keep is what the writers learn from.
  const kind = data.hooks.find((option) => option.text === hook);
  const language = item.language as Language;
  if (kind) {
    const others = data.hooks.filter((option) => option !== kind).map((option) => `${option.kind}: "${option.text}"`);
    await recordSignal(db, {
      agent: agentForPlatform("reel"),
      language,
      kind: "hook-pick",
      detail: `{OWNER} picked the ${kind.kind} hook for an Instagram Reel: "${hook}". They passed over ${others.join(" and ") || "no other"}.`,
    });
  } else {
    await recordOwnerFeedback(db, { agent: agentForPlatform("reel"), language, subject: item.id, kind: "edit", detail: `{OWNER} wrote their own hook for an Instagram Reel: "${hook}"` });
  }
}

/** Keeps what the script can hold: parts with words to say. */
export function cleanScript(value: unknown): ScriptPart[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((raw): ScriptPart | null => {
      if (!raw || typeof raw !== "object") return null;
      const { say, show } = raw as Record<string, unknown>;
      const part = { say: clip(typeof say === "string" ? say : "", SCRIPT_LIMITS.say), show: clip(typeof show === "string" ? show : "", SCRIPT_LIMITS.show) };
      return part.say ? part : null;
    })
    .filter((part): part is ScriptPart => part !== null)
    .slice(0, SCRIPT_LIMITS.parts);
}

/** The script always opens with the hook you chose. */
function openWithHook(script: ScriptPart[], hook: string): ScriptPart[] {
  if (script.length === 0 || script[0].say.startsWith(hook)) return script;
  return [{ ...script[0], say: hook }, ...script.slice(1)];
}

/** Step 6 (new video): the script, spoken to camera, from the hook; or a change you asked for. */
export async function writeScript({ db, writer }: StudioDeps, id: string, request = "") {
  const item = await openReel(db, id);
  const { goal, angle } = needAngle(item);
  const data = needBranch(item);
  if (data.branch !== "new" || data.hook === null) throw new StudioError("Choose the hook first.");
  const previous = request && data.script ? data.script : null;
  if (previous) {
    await recordOwnerFeedback(db, {
      agent: agentForPlatform("reel"),
      language: item.language as Language,
      subject: item.id,
      kind: "ai-change",
      detail: `{OWNER} asked for a change to the Reel's script: ${request}`,
    });
  }
  const written = await writer.writeReelScript(await writingContext(db, item.language as Language), {
    topic: item.topic,
    goal,
    angle,
    source: sourceOf(item),
    hook: data.hook,
    previous,
    request,
  });
  const script = openWithHook(cleanScript(written.script), data.hook);
  if (script.length === 0) throw new StudioError("No script came back. Please try again.");
  await saveFrom(db, item, { ...data, ...clearedFrom("script"), script, previousScript: data.script });
}

/** Step 6, editing the script yourself. The writer learns from the change. */
export async function saveScript(db: Db, id: string, basedOn: number, value: unknown) {
  const item = await openReel(db, id);
  if (item.version !== basedOn) throw new StudioError(STALE);
  const data = needBranch(item);
  if (!data.script || data.hook === null) throw new StudioError("Write the script first.");
  const script = cleanScript(value);
  if (script.length === 0) throw new StudioError("The script is empty.");
  if (!script[0].say.startsWith(data.hook)) throw new StudioError("The script must open with your hook. Change the hook step to use another.");
  if (JSON.stringify(script) === JSON.stringify(data.script)) return;
  await saveFrom(db, item, { ...data, ...clearedFrom("script"), script, previousScript: data.script });
  const lines = (parts: ScriptPart[]) => JSON.stringify(parts).slice(0, 700);
  await recordOwnerFeedback(db, {
    agent: agentForPlatform("reel"),
    language: item.language as Language,
    subject: item.id,
    kind: "edit",
    detail: `{OWNER} edited the Reel's script themselves.\nBefore: ${lines(data.script)}\nAfter: ${lines(script)}`,
  });
}

/** Back to the script before the last change. */
export async function undoScript(db: Db, id: string, basedOn: number) {
  const item = await openReel(db, id);
  if (item.version !== basedOn) throw new StudioError(STALE);
  const data = needBranch(item);
  if (!data.previousScript) throw new StudioError("There is no earlier script.");
  await saveFrom(db, item, { ...data, ...clearedFrom("script"), script: data.previousScript, previousScript: data.script });
}

/** The script must be approved before anything is built on it. */
export async function approveScript(db: Db, id: string, basedOn: number) {
  const item = await openReel(db, id);
  if (item.version !== basedOn) throw new StudioError(STALE);
  const data = needBranch(item);
  if (!data.script) throw new StudioError("Write the script first.");
  if (hasPlaceholder({ script: data.script })) throw new StudioError("Replace the text in square brackets, save, then approve.");
  await save(db, id, { ...data, scriptApproved: true });
}

function captionProblem(caption: string, tags: string[]): string | null {
  if (!caption.trim()) return "The caption is empty.";
  if (captionWithTags(caption, tags).length > BODY_LIMITS.reel) return `The caption and its hashtags can be up to ${BODY_LIMITS.reel} characters together.`;
  return null;
}

/** What the later steps are built from: the hook and, for a new video, its approved script. */
function readyForCaption(item: Item) {
  const data = needBranch(item);
  if (data.hook === null) throw new StudioError("Choose the hook first.");
  if (data.branch === "new" && !data.scriptApproved) throw new StudioError("Approve the script first.");
  return { data, hook: data.hook };
}

/** Step 7: the caption and its hashtags, or a change you asked for. */
export async function writeCaption({ db, writer }: StudioDeps, id: string, request = "") {
  const item = await openReel(db, id);
  const { goal } = needAngle(item);
  const { data, hook } = readyForCaption(item);
  const previous = request && data.caption !== null ? { caption: data.caption, hashtags: data.hashtags } : null;
  if (previous) {
    await recordOwnerFeedback(db, {
      agent: agentForPlatform("reel"),
      language: item.language as Language,
      subject: item.id,
      kind: "ai-change",
      detail: `{OWNER} asked for a change to the Reel's caption: ${request}`,
    });
  }
  const written = await writer.writeReelCaption(await writingContext(db, item.language as Language), {
    topic: item.topic,
    goal,
    hook,
    script: data.script,
    previous,
    request,
  });
  const caption = clip(written.caption, BODY_LIMITS.reel);
  if (!caption) throw new StudioError("No caption came back. Please try again.");
  const { tags } = parseHashtags(written.hashtags.join(" "));
  // Past the limit, the last ones are left off so the caption can still be approved.
  await save(db, id, { ...data, ...clearedFrom("caption"), caption, hashtags: tags.slice(0, INSTAGRAM_HASHTAG_LIMIT) });
}

/** Step 7, your own words for the caption. */
export async function saveCaption(db: Db, id: string, caption: string) {
  const item = await openReel(db, id);
  const data = needBranch(item);
  if (data.caption === null) throw new StudioError("There is no caption yet.");
  const text = clip(caption, BODY_LIMITS.reel);
  const problem = captionProblem(text, data.hashtags);
  if (problem) throw new StudioError(problem);
  if (text === data.caption) return;
  await save(db, id, { ...data, ...clearedFrom("hashtags"), caption: text, captionApproved: false });
  await recordOwnerFeedback(db, {
    agent: agentForPlatform("reel"),
    language: item.language as Language,
    subject: item.id,
    kind: "edit",
    detail: `{OWNER} edited the Reel's caption themselves.\nBefore: ${data.caption.slice(0, 700)}\nAfter: ${text.slice(0, 700)}`,
  });
}

export async function approveCaption(db: Db, id: string) {
  const item = await openReel(db, id);
  const data = needBranch(item);
  if (data.caption === null) throw new StudioError("There is no caption yet.");
  if (hasPlaceholder({ caption: data.caption })) throw new StudioError("Replace the text in square brackets, save, then approve.");
  const problem = captionProblem(data.caption, data.hashtags);
  if (problem) throw new StudioError(problem);
  await save(db, id, { ...data, captionApproved: true });
}

/** Step 8: your hashtags. The count is checked by code, never by the AI. */
export async function saveHashtags(db: Db, id: string, text: string) {
  const item = await openReel(db, id);
  const data = needBranch(item);
  if (data.caption === null || !data.captionApproved) throw new StudioError("Approve the caption first.");
  const { tags, problem } = parseHashtags(text);
  if (problem) throw new StudioError(problem);
  const tooLong = captionProblem(data.caption, tags);
  if (tooLong) throw new StudioError(tooLong);
  await save(db, id, { ...data, ...clearedFrom("titles"), hashtags: tags, hashtagsDone: true });
}

/** Step 9: three cover titles to choose from, or three new ones after you asked for a change. */
export async function proposeCoverTitles({ db, writer }: StudioDeps, id: string, request = "") {
  const item = await openReel(db, id);
  const data = needBranch(item);
  if (!data.hashtagsDone || data.hook === null) throw new StudioError("Finish the hashtags first.");
  const { titles } = await writer.writeReelCoverTitles(await writingContext(db, item.language as Language), {
    topic: item.topic,
    hook: data.hook,
    script: data.script,
    request,
  });
  const clean = [...new Set(titles.map((title) => clip(title, COVER_TITLE_LIMIT)).filter(Boolean))].slice(0, COVER_TITLES);
  if (clean.length === 0) throw new StudioError("No titles came back. Please try again.");
  await save(db, id, { ...data, coverTitles: clean });
}

/** Step 9: the cover's title, ticked from the three or written by you. */
export async function chooseCoverTitle(db: Db, id: string, title: string) {
  const item = await openReel(db, id);
  const data = needBranch(item);
  if (!data.hashtagsDone) throw new StudioError("Finish the hashtags first.");
  const clean = clip(title, COVER_TITLE_LIMIT);
  if (!clean) throw new StudioError("The cover needs a title.");
  if (clean.length > VIDEO_TITLE_LIMIT) throw new StudioError(`The title can be up to ${VIDEO_TITLE_LIMIT} characters.`);
  await save(db, id, { ...data, ...clearedFrom("cover"), coverTitle: clean });
}

/**
 * Step 10: the cover, drawn from the title on a library template of the Reels cover kind (or the
 * brand's own look), with an optional photo behind. The look is copied, so changing or deleting
 * the template later changes nothing here.
 */
export async function makeCover(db: Db, id: string, templateId: string | null, photo?: string) {
  const item = await openReel(db, id);
  const data = needBranch(item);
  if (data.coverTitle === null) throw new StudioError("Choose the cover title first.");
  let look;
  let styleName = "";
  if (templateId) {
    const [template] = await db.select().from(templates).where(eq(templates.id, templateId));
    if (!template || !template.approved || template.type !== "reels_cover") throw new StudioError("Choose an approved Reels cover template.");
    look = template.look;
    styleName = template.name;
  }
  const cover = cleanImage({ kind: "cover", size: TEMPLATE_SIZE.reels_cover, heading: data.coverTitle, text: "", items: [], look, photo: photo ?? data.cover?.photo });
  if (!cover) throw new StudioError("The cover couldn't be made. Try again.");
  await save(db, id, { ...data, cover, styleName, coverDone: true });
}

export const BRIEF_LIMIT = 1500;

/** Step 11: what goes beside what, and whether the video opens and closes with a card. The brief may stay empty. */
export async function saveBrief(db: Db, id: string, brief: string, intro: boolean, outro: boolean) {
  const item = await openReel(db, id);
  const data = needBranch(item);
  if (!data.coverDone) throw new StudioError("Make the cover first.");
  const editBrief = clip(brief, BRIEF_LIMIT);
  await save(db, id, { ...data, editBrief, intro, outro, briefDone: true, storyboardDone: false });
}

/** Seconds a part takes to say, at a calm pace, never shorter than a moment. */
export const partSeconds = (say: string) => Math.max(2, Math.round(say.split(/\s+/).filter(Boolean).length / 2.5));

/** Step 12 (new video): you looked at the shots in order and agree to film them. */
export async function approveStoryboard(db: Db, id: string) {
  const item = await openReel(db, id);
  const data = needBranch(item);
  if (data.branch !== "new" || !data.script || !data.scriptApproved) throw new StudioError("A script has to be approved first.");
  if (!data.briefDone) throw new StudioError("Write the edit brief first.");
  await save(db, id, { ...data, storyboardDone: true });
}

/** Opens an earlier step again. Whatever was built on its answer is done again too. */
export async function reopenReel(db: Db, id: string, step: ReelStep) {
  const item = await openReel(db, id);
  const data = reelOf(item);
  if (step === "topic") return db.update(studioItems).set({ goal: null, angle: null, reel: null, updatedAt: new Date() }).where(eq(studioItems.id, id));
  if (step === "angle") return db.update(studioItems).set({ angle: null, reel: null, updatedAt: new Date() }).where(eq(studioItems.id, id));
  if (!ORDER.includes(step)) throw new StudioError("That step can't be opened again.");
  await save(db, id, { ...data, ...clearedFrom(step) });
}

/** What goes to the publish queue: the caption with its hashtags, the cover title and picture, and the script. */
export function reelContent(item: Pick<Item, "reel">): PieceContent {
  const data = reelOf(item);
  return {
    body: captionWithTags(data.caption ?? "", data.hashtags),
    title: data.coverTitle ?? "",
    ...(data.script ? { script: data.script } : {}),
    ...(data.cover ? { image: data.cover } : {}),
    ...(data.editBrief ? { editBrief: data.editBrief } : {}),
    ...(data.intro ? { intro: true } : {}),
    ...(data.outro ? { outro: true } : {}),
  };
}
