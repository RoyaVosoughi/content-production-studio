import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { agentForPlatform } from "./agents/roster";
import { recordOwnerFeedback } from "./agents/team";
import type { Db } from "./db/client";
import { templates, studioItems } from "./db/schema";
import type { CarouselData, PieceContent, Slide } from "./db/schema";
import { slidePicturePrompt } from "./ai/picture-prompt";
import { StudioError } from "./errors";
import type { Language } from "./language";
import { isGoal, type CarouselStep } from "./pipeline-steps";
import { contentProblem, INSTAGRAM_HASHTAG_LIMIT, BODY_LIMITS, SLIDE_LIMITS } from "./platforms";
import { requireProfile } from "./profile";
import { renderSlides } from "./render";
import { hasPlaceholder } from "./scenario";
import { slideBrand } from "./slides";
import { addSlideshowClip, slideAudioPath, slideshowPlan } from "./video/slideshow";
import { writingContext, type StudioDeps } from "./studio";

// The Carousel tab's steps after the angle: slide texts, a picture for each slide, the look, the
// caption, the hashtags and the cover. Everything is kept on the item's `carousel` field.

type Item = typeof studioItems.$inferSelect;

const STALE = "This carousel changed since you opened it. Reload and review the latest version.";
const HASHTAG_LENGTH = 60;
const COVER_TITLES = 3;

export const EMPTY_CAROUSEL: CarouselData = {
  slides: null,
  previousSlides: null,
  slidesApproved: false,
  look: null,
  styleName: "",
  imagesDone: false,
  previewApproved: false,
  format: null,
  audio: null,
  caption: null,
  captionApproved: false,
  hashtags: [],
  hashtagsDone: false,
  coverTitles: [],
  coverDone: false,
};

export const carouselOf = (item: Pick<Item, "carousel">): CarouselData => ({ ...EMPTY_CAROUSEL, ...item.carousel });

/** The steps in the order they come, and the answers each one leaves behind. */
const ANSWERS: Partial<Record<CarouselStep, Partial<CarouselData>>> = {
  cover: { coverDone: false },
  hashtags: { hashtagsDone: false },
  caption: { caption: null, captionApproved: false, hashtags: [], hashtagsDone: false, coverTitles: [], coverDone: false },
  format: { format: null, audio: null },
  preview: { previewApproved: false },
  images: { imagesDone: false },
  slides: { slidesApproved: false },
};
const ORDER: CarouselStep[] = ["slides", "images", "preview", "format", "caption", "hashtags", "cover"];

/** What a step's answer clears, and every step after it. */
function clearedFrom(step: CarouselStep): Partial<CarouselData> {
  return ORDER.slice(ORDER.indexOf(step)).reduce((all, id) => ({ ...all, ...ANSWERS[id] }), {} as Partial<CarouselData>);
}

async function openCarousel(db: Db, id: string): Promise<Item> {
  const [item] = await db.select().from(studioItems).where(eq(studioItems.id, id));
  if (!item) throw new StudioError("This item no longer exists.");
  if (item.channel !== "carousel") throw new StudioError("This isn't a carousel.");
  if (item.pieceId) throw new StudioError("This was already sent to publish. Change it on its post.");
  return item;
}

async function save(db: Db, id: string, data: CarouselData) {
  await db.update(studioItems).set({ carousel: data, updatedAt: new Date() }).where(eq(studioItems.id, id));
}

/** Writes the slides only if nobody changed them since you opened the page. */
async function saveFrom(db: Db, item: Item, data: CarouselData) {
  const moved = await db
    .update(studioItems)
    .set({ carousel: data, version: sql`${studioItems.version} + 1`, updatedAt: new Date() })
    .where(and(eq(studioItems.id, item.id), eq(studioItems.version, item.version)))
    .returning({ id: studioItems.id });
  if (moved.length === 0) throw new StudioError(STALE);
}

const clip = (value: string, limit: number) => value.replace(/\r\n/g, "\n").trim().slice(0, limit);

/** Keeps what the slide template can draw, and the photos the slides already had. */
export function cleanSlides(value: unknown, keep: Slide[] = []): Slide[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((raw, index): Slide | null => {
      if (!raw || typeof raw !== "object") return null;
      const { title, text, photo } = raw as Record<string, unknown>;
      const slide: Slide = {
        title: clip(typeof title === "string" ? title : "", SLIDE_LIMITS.title),
        text: clip(typeof text === "string" ? text : "", SLIDE_LIMITS.text),
      };
      const kept = typeof photo === "string" ? photo : keep[index]?.photo;
      if (kept && /^[\w.-]+$/.test(kept)) slide.photo = kept;
      return slide;
    })
    .filter((slide): slide is Slide => slide !== null)
    .slice(0, SLIDE_LIMITS.max);
}

const textProblem = (slides: Slide[]) => contentProblem("instagram", { body: "-", slides });

/** The step before this one must be finished; says so plainly when it is not. */
function needSlides(data: CarouselData): Slide[] {
  if (!data.slides) throw new StudioError("Write the slides first.");
  return data.slides;
}

function sourceOf(item: Item) {
  return item.sourceUrl || item.article
    ? { url: item.sourceUrl, title: item.sourceTitle, summary: item.summary, text: item.article ?? "" }
    : null;
}

/** Step 3: the slides' texts, from the topic, source, goal and your view. */
export async function writeSlides({ db, writer }: StudioDeps, id: string, request = "") {
  const item = await openCarousel(db, id);
  const goal = item.goal ?? "";
  if (!isGoal(goal) || item.article === null || item.angle === null) throw new StudioError("Finish the steps before this one first.");
  const data = carouselOf(item);
  const slides = request && data.slides ? data.slides : null;
  if (request && slides) {
    await recordOwnerFeedback(db, {
      agent: agentForPlatform("instagram"),
      language: item.language as Language,
      subject: item.id,
      kind: "ai-change",
      detail: `{OWNER} asked for a change to the Instagram carousel's slides: ${request}`,
    });
  }
  const written = await writer.writeCarouselSlides(await writingContext(db, item.language as Language), {
    topic: item.topic,
    goal,
    angle: item.angle,
    source: sourceOf(item),
    previous: slides,
    request,
  });
  const next = cleanSlides(written.slides, slides ?? []);
  if (next.length === 0) throw new StudioError("No slides came back. Please try again.");
  await saveFrom(db, item, { ...data, ...clearedFrom("slides"), slides: next, previousSlides: data.slides });
}

/** Step 3, editing the texts yourself, adding or removing slides. The writer learns from the change. */
export async function saveSlides(db: Db, id: string, basedOn: number, value: unknown) {
  const item = await openCarousel(db, id);
  if (item.version !== basedOn) throw new StudioError(STALE);
  const data = carouselOf(item);
  const before = needSlides(data);
  const slides = cleanSlides(value, before);
  const problem = textProblem(slides);
  if (problem) throw new StudioError(problem);
  if (JSON.stringify(slides) === JSON.stringify(before)) return;
  await saveFrom(db, item, { ...data, ...clearedFrom("slides"), slides, previousSlides: before });
  await recordOwnerFeedback(db, {
    agent: agentForPlatform("instagram"),
    language: item.language as Language,
    subject: item.id,
    kind: "edit",
    detail: `{OWNER} edited the Instagram carousel's slides themselves.\nBefore: ${JSON.stringify(before.map(({ title, text }) => ({ title, text }))).slice(0, 700)}\nAfter: ${JSON.stringify(slides.map(({ title, text }) => ({ title, text }))).slice(0, 700)}`,
  });
}

/** Back to the texts before the last change. */
export async function undoSlides(db: Db, id: string, basedOn: number) {
  const item = await openCarousel(db, id);
  if (item.version !== basedOn) throw new StudioError(STALE);
  const data = carouselOf(item);
  if (!data.previousSlides) throw new StudioError("There is no earlier text.");
  await saveFrom(db, item, { ...data, ...clearedFrom("slides"), slides: data.previousSlides, previousSlides: data.slides });
}

export async function approveSlides(db: Db, id: string, basedOn: number) {
  const item = await openCarousel(db, id);
  if (item.version !== basedOn) throw new StudioError(STALE);
  const data = carouselOf(item);
  const slides = needSlides(data);
  if (hasPlaceholder({ slides })) throw new StudioError("Replace the text in square brackets, save, then approve.");
  const problem = textProblem(slides);
  if (problem) throw new StudioError(problem);
  await save(db, id, { ...data, slidesApproved: true });
}

async function approvedSlides(db: Db, id: string) {
  const item = await openCarousel(db, id);
  const data = carouselOf(item);
  if (!data.slidesApproved) throw new StudioError("Approve the slides' text first.");
  return { item, data, slides: needSlides(data) };
}

/** Step 4: a picture for one slide, or none. */
export async function setSlidePhoto(db: Db, id: string, index: number, photo: string | null) {
  const { data, slides } = await approvedSlides(db, id);
  if (!Number.isInteger(index) || index < 0 || index >= slides.length) throw new StudioError("That slide doesn't exist.");
  if (photo !== null && !/^[\w.-]+$/.test(photo)) throw new StudioError("The photo couldn't be read.");
  const next = slides.map((slide, at) => {
    if (at !== index) return slide;
    const { photo: _old, ...rest } = slide;
    return photo ? { ...rest, photo } : rest;
  });
  await save(db, id, { ...data, ...clearedFrom("images"), slides: next, imagesDone: false });
}

/** Step 4: an AI picture behind one slide, made from the slide's own words. */
export async function setSlideAiPicture(db: Db, id: string, index: number, generate: (prompt: string) => Promise<string>) {
  const { item, slides } = await approvedSlides(db, id);
  const slide = slides[index];
  if (!Number.isInteger(index) || !slide) throw new StudioError("That slide doesn't exist.");
  const photo = await generate(slidePicturePrompt(item.topic, slide.title, slide.text));
  await setSlidePhoto(db, id, index, photo);
}

/** Step 4: the look of every slide, from an approved carousel template in the library, or the brand's own. */
export async function chooseStyle(db: Db, id: string, templateId: string | null) {
  const { data } = await approvedSlides(db, id);
  if (!templateId) return save(db, id, { ...data, ...clearedFrom("images"), look: null, styleName: "" });
  const [template] = await db.select().from(templates).where(eq(templates.id, templateId));
  if (!template || !template.approved || template.type !== "carousel") throw new StudioError("Choose an approved carousel template.");
  // The look is copied, so changing or deleting the template later changes nothing here.
  await save(db, id, { ...data, ...clearedFrom("images"), look: template.look, styleName: template.name });
}

export async function finishImages(db: Db, id: string) {
  const { data } = await approvedSlides(db, id);
  await save(db, id, { ...data, ...clearedFrom("preview"), imagesDone: true });
}

/** Step 5: you saw every slide drawn as it will be posted. */
export async function approvePreview(db: Db, id: string) {
  const { data } = await approvedSlides(db, id);
  if (!data.imagesDone) throw new StudioError("Choose the pictures first.");
  await save(db, id, { ...data, ...clearedFrom("format"), previewApproved: true });
}

/** Step 6. The slides go out as they are, or as a video of them with optional music or a voice (a file name from saveSlideAudio). */
export async function chooseFormat(db: Db, id: string, format: string, audio: string | null = null) {
  const { data } = await approvedSlides(db, id);
  if (!data.previewApproved) throw new StudioError("Look at the slides first.");
  if (format !== "slides" && format !== "video") throw new StudioError("Choose a format.");
  await save(db, id, { ...data, ...clearedFrom("caption"), format, audio: format === "video" ? audio : null });
}

/** The tags as one line of words with a # in front, the way they go under the caption. */
export const hashtagLine = (tags: string[]) => tags.map((tag) => `#${tag}`).join(" ");

/** The caption with its hashtags on the last line: what Instagram receives. */
export const captionWithTags = (caption: string, tags: string[]) => [caption.trim(), hashtagLine(tags)].filter(Boolean).join("\n\n");

/** Words with or without a #, split by spaces, commas or lines. Returns the tags, or why they can't be used. */
export function parseHashtags(text: string): { tags: string[]; problem: string | null } {
  const tags: string[] = [];
  for (const part of text.split(/[\s,،؛;]+/)) {
    const tag = part.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
    if (tag && !tags.some((known) => known.toLowerCase() === tag.toLowerCase())) tags.push(tag);
  }
  if (tags.length > INSTAGRAM_HASHTAG_LIMIT) return { tags, problem: `Instagram allows up to ${INSTAGRAM_HASHTAG_LIMIT} hashtags. You have ${tags.length}.` };
  const long = tags.find((tag) => tag.length > HASHTAG_LENGTH);
  if (long) return { tags, problem: `A hashtag can be up to ${HASHTAG_LENGTH} characters: #${long.slice(0, 20)}…` };
  return { tags, problem: null };
}

function captionProblem(caption: string, tags: string[]): string | null {
  if (!caption.trim()) return "The caption is empty.";
  if (captionWithTags(caption, tags).length > BODY_LIMITS.instagram) {
    return `The caption and its hashtags can be up to ${BODY_LIMITS.instagram} characters together.`;
  }
  return null;
}

/** Steps 8 and 9: the caption and its hashtags, or a change to them you asked for. */
export async function writeCaption({ db, writer }: StudioDeps, id: string, request = "") {
  const { item, data, slides } = await approvedSlides(db, id);
  const goal = item.goal ?? "";
  if (!isGoal(goal)) throw new StudioError("Finish the steps before this one first.");
  if (data.format === null) throw new StudioError("Choose the format first.");
  const previous = request && data.caption !== null ? { caption: data.caption, hashtags: data.hashtags } : null;
  if (previous) {
    await recordOwnerFeedback(db, {
      agent: agentForPlatform("instagram"),
      language: item.language as Language,
      subject: item.id,
      kind: "ai-change",
      detail: `{OWNER} asked for a change to the Instagram caption: ${request}`,
    });
  }
  const written = await writer.writeCarouselCaption(await writingContext(db, item.language as Language), {
    topic: item.topic,
    goal,
    slides,
    previous,
    request,
  });
  const caption = clip(written.caption, BODY_LIMITS.instagram);
  if (!caption) throw new StudioError("No caption came back. Please try again.");
  const { tags } = parseHashtags(written.hashtags.join(" "));
  await save(db, id, {
    ...data,
    ...clearedFrom("caption"),
    caption,
    // Past the limit, the last ones are left off so the caption can still be approved.
    hashtags: tags.slice(0, INSTAGRAM_HASHTAG_LIMIT),
  });
}

/** Step 8, your own words for the caption. */
export async function saveCaption(db: Db, id: string, caption: string) {
  const { item, data } = await approvedSlides(db, id);
  if (data.caption === null) throw new StudioError("There is no caption yet.");
  const text = clip(caption, BODY_LIMITS.instagram);
  const problem = captionProblem(text, data.hashtags);
  if (problem) throw new StudioError(problem);
  if (text === data.caption) return;
  await save(db, id, { ...data, ...clearedFrom("hashtags"), caption: text, captionApproved: false });
  await recordOwnerFeedback(db, {
    agent: agentForPlatform("instagram"),
    language: item.language as Language,
    subject: item.id,
    kind: "edit",
    detail: `{OWNER} edited the Instagram caption themselves.\nBefore: ${data.caption.slice(0, 700)}\nAfter: ${text.slice(0, 700)}`,
  });
}

export async function approveCaption(db: Db, id: string) {
  const { data } = await approvedSlides(db, id);
  if (data.caption === null) throw new StudioError("There is no caption yet.");
  if (hasPlaceholder({ caption: data.caption })) throw new StudioError("Replace the text in square brackets, save, then approve.");
  const problem = captionProblem(data.caption, data.hashtags);
  if (problem) throw new StudioError(problem);
  await save(db, id, { ...data, captionApproved: true });
}

/** Step 9: your hashtags. The count is checked by code, never by the AI. */
export async function saveHashtags(db: Db, id: string, text: string) {
  const { data } = await approvedSlides(db, id);
  if (data.caption === null || !data.captionApproved) throw new StudioError("Approve the caption first.");
  const { tags, problem } = parseHashtags(text);
  if (problem) throw new StudioError(problem);
  const tooLong = captionProblem(data.caption, tags);
  if (tooLong) throw new StudioError(tooLong);
  await save(db, id, { ...data, ...clearedFrom("cover"), hashtags: tags, hashtagsDone: true });
}

/** Step 10: three cover titles to choose from, or three new ones after you asked for a change. */
export async function proposeCoverTitles({ db, writer }: StudioDeps, id: string, request = "") {
  const { item, data, slides } = await approvedSlides(db, id);
  if (!data.hashtagsDone) throw new StudioError("Finish the hashtags first.");
  const { titles } = await writer.writeCoverTitles(await writingContext(db, item.language as Language), { topic: item.topic, slides, request });
  const clean = [...new Set(titles.map((title) => clip(title, SLIDE_LIMITS.title)).filter(Boolean))].slice(0, COVER_TITLES);
  if (clean.length === 0) throw new StudioError("No titles came back. Please try again.");
  await save(db, id, { ...data, coverTitles: clean });
}

/** Step 10: the cover's title, ticked from the three or written by you. */
export async function chooseCoverTitle(db: Db, id: string, title: string) {
  const { data, slides } = await approvedSlides(db, id);
  if (!data.hashtagsDone) throw new StudioError("Finish the hashtags first.");
  const clean = clip(title, SLIDE_LIMITS.title);
  if (!clean) throw new StudioError("The cover needs a title.");
  const next = slides.map((slide, index) => (index === 0 ? { ...slide, title: clean } : slide));
  await save(db, id, { ...data, slides: next, coverDone: true });
}

/** Opens an earlier step again. Whatever was built on its answer is done again too. */
export async function reopenCarousel(db: Db, id: string, step: CarouselStep) {
  const item = await openCarousel(db, id);
  const data = carouselOf(item);
  if (step === "topic") return db.update(studioItems).set({ goal: null, angle: null, carousel: null, updatedAt: new Date() }).where(eq(studioItems.id, id));
  if (step === "angle") return db.update(studioItems).set({ angle: null, carousel: null, updatedAt: new Date() }).where(eq(studioItems.id, id));
  if (!ORDER.includes(step)) throw new StudioError("That step can't be opened again.");
  await save(db, id, { ...data, ...clearedFrom(step) });
}

/**
 * What goes to the publish queue for a carousel posted as a video: the slides made into a clip, which the
 * video editor then finishes like any filmed clip, so it is a Reel like the others.
 */
export async function carouselVideoContent(db: Db, item: Item): Promise<{ content: PieceContent; pairId: string }> {
  const data = carouselOf(item);
  const language = item.language as Language;
  const slides = data.slides ?? [];
  const images = await renderSlides({ body: "", slides, ...(data.look ? { look: data.look } : {}) }, language, slideBrand(await requireProfile(db)));
  const pairId = randomUUID();
  const title = (slides[0]?.title || item.topic).slice(0, 100);
  const footage = await addSlideshowClip(db, { pairId, language, images, audio: data.audio ? slideAudioPath(data.audio) : null, name: `${title}.mp4` });
  return { pairId, content: { body: captionWithTags(data.caption ?? "", data.hashtags), title, footage, edit: slideshowPlan() } };
}

/** What goes to the publish queue: the slides with their pictures and look, and the caption with its hashtags. */
export function carouselContent(item: Pick<Item, "carousel">): PieceContent {
  const data = carouselOf(item);
  return {
    body: captionWithTags(data.caption ?? "", data.hashtags),
    slides: data.slides ?? [],
    ...(data.look ? { look: data.look } : {}),
  };
}
