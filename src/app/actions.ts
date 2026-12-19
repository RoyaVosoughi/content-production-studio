"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { isAgentId } from "@/lib/agents/roster";
import * as samples from "@/lib/agents/editor/samples";
import * as team from "@/lib/agents/team";
import * as animation from "@/lib/animations";
import * as content from "@/lib/content";
import { getDb } from "@/lib/db/client";
import type { EditPlan } from "@/lib/db/schema";
import { saveLogo, savePhoto } from "@/lib/media";
import { coverTitleFromText } from "@/lib/video/cover";
import { saveSlideAudio } from "@/lib/video/slideshow";
import { useStoryVideo } from "@/lib/story-video";
import * as news from "@/lib/news";
import * as evaluation from "@/lib/evaluation";
import * as evaluationRun from "@/lib/evaluation-run";
import { customPeriod, periodFor, type Period } from "@/lib/evaluation-stats";
import * as carousel from "@/lib/carousel";
import * as reels from "@/lib/reels";
import * as libraryClips from "@/lib/library-clips";
import { generatePicture } from "@/lib/ai/image";
import { savePhotoFromWeb, searchWebPhotos } from "@/lib/web-photos";
import * as pipeline from "@/lib/pipeline";
import * as library from "@/lib/template-library";
import { CAROUSEL_STEPS, isBuiltTab, POST_STEPS, REEL_STEPS, type BuiltTab } from "@/lib/pipeline-steps";
import { StudioError } from "@/lib/errors";
import { STRINGS } from "@/lib/i18n";
import { isContentLanguage, isUiLanguage, uiLocale, type Language, type UiLanguage } from "@/lib/language";
import { requireProfile, saveProfile, type Profile } from "@/lib/profile";
import { brandFileText, proposeBrandKits, type BrandProposal } from "@/lib/brand-file";
import { INTERVIEW_QUESTIONS, interviewDocument, interviewIsEnough } from "@/lib/brand-interview";
import * as skills from "@/lib/agents/skills";
import { tailorSkill } from "@/lib/skill-tailor";
import { VIEW_COOKIE } from "@/lib/view";
import { cookies } from "next/headers";
import { isAnimationStyle, type AnimationStyle } from "@/lib/video/animation";
import * as results from "@/lib/results";
import { clearScoutNote, noteScoutRunning, scoutIsRunning, startScoutJob } from "@/lib/scout-job";
import * as studio from "@/lib/studio";

export type ActionState = { error?: string; /** A short result to show, such as how many posts were updated. */ notice?: string } | null;

const MAX_REQUEST_LENGTH = 2000;
const SCOUT_BUSY = "The Idea Scout is still finishing its last search. Try again in a minute.";

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const lines = (form: FormData, name: string) =>
  text(form, name)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** A content language, such as the language of the ideas to write. */
function languageFrom(form: FormData): Language {
  const value = text(form, "language");
  if (!isContentLanguage(value)) throw new StudioError("Unknown language.");
  return value;
}

/** The interface language, for the address to return to. */
function uiFrom(form: FormData): UiLanguage {
  const value = text(form, "ui");
  return isUiLanguage(value) ? value : "en";
}

async function showLanguage(language: Language) {
  (await cookies()).set(VIEW_COOKIE, language, { path: "/", sameSite: "lax", httpOnly: true, maxAge: 60 * 60 * 24 * 365 });
}

function versionFrom(form: FormData, name = "version"): number {
  const value = Number(text(form, name));
  if (!Number.isInteger(value) || value < 1) throw new StudioError("Unknown version. Reload and try again.");
  return value;
}

function requestFrom(form: FormData): string {
  const request = text(form, "request");
  if (!request) throw new StudioError("Describe what should change.");
  if (request.length > MAX_REQUEST_LENGTH) throw new StudioError("Please shorten your request.");
  return request;
}

/** A change you asked for, or nothing when the writer should simply write it. */
function optionalRequest(form: FormData): string {
  const request = text(form, "request");
  if (request.length > MAX_REQUEST_LENGTH) throw new StudioError("Please shorten your request.");
  return request;
}

function messageFor(error: unknown): string {
  if (error instanceof StudioError) return error.message;
  console.error(error);
  return "That didn't work, and nothing was changed. Please try again.";
}

async function perform(work: () => Promise<void | string>): Promise<ActionState> {
  let notice: string | void;
  try {
    notice = await work();
  } catch (error) {
    return { error: messageFor(error) };
  }
  revalidatePath("/", "layout");
  // Once enough feedback has built up, the coach turns it into lessons after your wait is over.
  after(studio.learnInBackground);
  return notice ? { notice } : null;
}

/** The numbers you read off one live post. */
export async function saveResultsAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const raw = Object.fromEntries(results.METRICS.map((metric) => [metric, text(form, metric)]));
    await results.saveResults(await getDb(), text(form, "pieceId"), raw, text(form, "note"));
  });
}

/** The interface language a form was sent from, for messages that name numbers. */
const uiOf = (form: FormData) => (isUiLanguage(text(form, "ui")) ? (text(form, "ui") as UiLanguage) : "en");
const countText = (template: string, ui: UiLanguage, values: Record<string, number>) =>
  Object.entries(values).reduce((out, [key, value]) => out.replace(`{${key}}`, value.toLocaleString(uiLocale(ui))), template);

/** Reads the numbers of live Instagram posts from Instagram. */
export async function syncInstagramAction(_: ActionState, form: FormData) {
  return perform(async () => {
    if (!process.env.INSTAGRAM_ACCESS_TOKEN) throw new StudioError("Add INSTAGRAM_ACCESS_TOKEN to .env.local, then restart the app, to read numbers from Instagram.");
    const { fetchInstagramNumbers } = await import("@/lib/publishers/instagram");
    const report = await results.syncInstagramResults(await getDb(), fetchInstagramNumbers);
    if (report.updated === 0 && report.failed > 0) throw new StudioError(report.firstError ?? "Instagram didn't answer.");
    const ui = uiOf(form);
    const r = STRINGS[ui].resultsSync;
    return countText(report.failed ? r.doneSome : report.updated ? r.done : r.nothing, ui, { updated: report.updated, failed: report.failed });
  });
}

/** Saves the numbers from a LinkedIn analytics export onto the posts it matches. */
export async function importLinkedInAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new StudioError("Choose the file LinkedIn gave you first.");
    const { importLinkedInExport, MAX_IMPORT_BYTES } = await import("@/lib/linkedin-import");
    if (file.size > MAX_IMPORT_BYTES) throw new StudioError("That file is too big. LinkedIn's export is usually well under 5 MB.");
    const report = await importLinkedInExport(await getDb(), file.name, Buffer.from(await file.arrayBuffer()));
    const ui = uiOf(form);
    const r = STRINGS[ui].resultsSync;
    if (report.updated === 0) throw new StudioError(countText(r.importNone, ui, { unmatched: report.unmatched, noViews: report.noViews }));
    return countText(r.imported, ui, { updated: report.updated, unmatched: report.unmatched, noViews: report.noViews });
  });
}

/** Step 1: collects and analyses news in the background, from your topics, sources and pasted links. */
export async function collectNewsAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const input = text(form, "focus");
    if (input.length > MAX_REQUEST_LENGTH) throw new StudioError("Please shorten your request.");
    const language = languageFrom(form);
    if (scoutIsRunning()) throw new StudioError(SCOUT_BUSY);
    await noteScoutRunning(language);
    const job = startScoutJob(
      language,
      async (stopIfAsked) => news.collectNews(await studio.defaultDeps(), language, input, stopIfAsked),
      messageFor,
      () => {
        void clearScoutNote().catch((error) => console.error("Couldn't clear the search note:", error));
        void studio.learnInBackground();
      },
      "news",
    );
    if (!job) throw new StudioError(SCOUT_BUSY);
  } catch (error) {
    return { error: messageFor(error) };
  }
  revalidatePath("/", "layout");
  // A fresh address, so the progress panel starts again with the new search.
  redirect(`/${uiFrom(form)}/scout?run=${Date.now()}`);
}

/**
 * Choosing a channel for a news item is the way into the Studio: a tab with its steps built opens
 * the item at its first step, any other opens the tab. Taking it out of a queue stays on the page.
 */
export async function routeNewsAction(_: ActionState, form: FormData) {
  let to: string | null = null;
  const state = await perform(async () => {
    const db = await getDb();
    const newsId = text(form, "newsId");
    const channel = text(form, "channel");
    if (!(await news.toggleRoute(db, newsId, channel))) return;
    const tab = `/${uiFrom(form)}/studio/${channel}`;
    to = isBuiltTab(channel) ? `${tab}/${await pipeline.startFromNews(db, newsId, channel)}` : tab;
  });
  if (!state && to) redirect(to);
  return state;
}

export async function reanalyseNewsAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await news.reanalyseNews(await studio.defaultDeps(), text(form, "newsId"), requestFrom(form));
  });
}

// ---- Evaluation ----

/** The period the dashboard was showing: the same tab and dates as its address. */
function periodOf(form: FormData): Period {
  const tab = text(form, "period");
  if (tab === "custom") {
    const period = customPeriod(text(form, "from"), text(form, "to"));
    if (!period) throw new StudioError("Choose two real days, the first not after the last.");
    return period;
  }
  return periodFor(tab === "month" ? "month" : "week");
}

export async function evaluatePeriodAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const ui = text(form, "language");
    const language = ui === "fa" ? "fa" : "en";
    await evaluation.evaluatePeriod(await studio.defaultDeps(), periodOf(form), language, optionalRequest(form));
  });
}

export async function saveEvaluationEditAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await evaluation.saveEvaluationEdit(await getDb(), text(form, "id"), Number(text(form, "version")) || 0, {
      good: lines(form, "good"),
      weak: lines(form, "weak"),
      focus: lines(form, "focus"),
      why: text(form, "why"),
    });
  });
}

export async function approveEvaluationAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await evaluation.approveEvaluation(await getDb(), text(form, "id"), Number(text(form, "version")) || 0);
  });
}

export async function saveEvaluationRunAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await evaluationRun.saveEvaluationRun(await getDb(), { every: text(form, "every"), date: text(form, "date"), language: text(form, "language") === "fa" ? "fa" : "en" });
  });
}

export async function reopenEvaluationAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await evaluation.reopenEvaluation(await getDb(), text(form, "id"));
  });
}

export async function saveNewsEditAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await news.saveNewsEdit(await getDb(), text(form, "newsId"), { summary: text(form, "summary"), angle: text(form, "angle") });
  });
}

// ---- Studio tabs ----

function tabFrom(form: FormData): BuiltTab {
  const value = text(form, "channel");
  if (!isBuiltTab(value)) throw new StudioError("Unknown channel.");
  return value;
}

/** The draft version on screen. Zero until there is a draft. */
const draftVersionFrom = (form: FormData) => Number(text(form, "version")) || 0;

/** Starts an item from the queue or from your own idea, and goes to its steps. */
export async function startItemAction(_: ActionState, form: FormData) {
  let to: string | null = null;
  const state = await perform(async () => {
    const db = await getDb();
    const channel = tabFrom(form);
    const newsId = text(form, "newsId");
    const id = newsId
      ? await pipeline.startFromNews(db, newsId, channel)
      : await pipeline.startFromInput(db, languageFrom(form), channel, text(form, "input"));
    to = `/${uiFrom(form)}/studio/${channel}/${id}`;
  });
  if (!state && to) redirect(to);
  return state;
}

export async function chooseGoalAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await pipeline.chooseGoal(await studio.defaultDeps(), text(form, "itemId"), text(form, "goal"));
  });
}

export async function sourceTextAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const source = text(form, "mode") === "skip" ? "" : text(form, "source");
    if (text(form, "mode") !== "skip" && !source) throw new StudioError("Paste the article's text first.");
    await pipeline.giveSourceText(await getDb(), text(form, "itemId"), source);
  });
}

export async function answerAngleAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const skip = text(form, "mode") === "skip";
    const angle = skip ? "" : text(form, "angle");
    if (!skip && !angle) throw new StudioError("Write your view first, or let the writer go without it.");
    await pipeline.answerAngle(await studio.defaultDeps(), text(form, "itemId"), angle);
  });
}

export async function writeDraftAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await pipeline.writeDraft(await studio.defaultDeps(), text(form, "itemId"));
  });
}

export async function saveDraftAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const fields = form.has("title")
      ? { title: text(form, "title"), excerpt: text(form, "excerpt"), slug: text(form, "slug") }
      : undefined;
    await pipeline.saveDraft(await getDb(), text(form, "itemId"), draftVersionFrom(form), text(form, "body"), fields);
  });
}

export async function reviseDraftAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await pipeline.reviseDraft(await studio.defaultDeps(), text(form, "itemId"), draftVersionFrom(form), requestFrom(form));
  });
}

export async function undoDraftAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await pipeline.undoDraft(await getDb(), text(form, "itemId"), draftVersionFrom(form));
  });
}

export async function approveDraftAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await pipeline.approveDraft(await getDb(), text(form, "itemId"), draftVersionFrom(form));
  });
}

export async function chooseTemplateAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const file = form.get("photo");
    const photo = file instanceof File && file.size > 0 ? await savePhoto(file) : undefined;
    const deps = await studio.defaultDeps();
    // "Make an AI picture" makes a cover, whatever template was pressed, then puts the picture behind it.
    if (text(form, "ai") === "1" && !photo) {
      await pipeline.chooseTemplate(deps, text(form, "itemId"), "cover");
      await pipeline.addAiPicture(deps.db, text(form, "itemId"), generatePicture);
      return;
    }
    await pipeline.chooseTemplate(deps, text(form, "itemId"), text(form, "template"), photo);
  });
}

/** Photos from the web for this item's topic: only their addresses, nothing is downloaded yet. */
export async function searchWebPhotosAction(itemId: string): Promise<{ urls: string[] } | { error: string }> {
  try {
    const item = await pipeline.requireItem(await getDb(), itemId);
    return { urls: await searchWebPhotos(item.topic) };
  } catch (error) {
    return { error: messageFor(error) };
  }
}

/** The picked web photo becomes the story's cover photo. */
export async function webPhotoAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const photo = await savePhotoFromWeb(text(form, "url"));
    await pipeline.chooseTemplate(await studio.defaultDeps(), text(form, "itemId"), "cover", photo);
  });
}

/** An AI picture behind an image that already exists (also the way to get a new one). */
export async function aiItemPictureAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await pipeline.addAiPicture(await getDb(), text(form, "itemId"), generatePicture);
  });
}

/** A story made from the video you uploaded in its tab, instead of a picture. */
export async function useStoryVideoAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await useStoryVideo(await getDb(), text(form, "itemId"));
  });
}

export async function useTemplateAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await pipeline.useLibraryTemplate(await getDb(), text(form, "itemId"), text(form, "templateId"));
  });
}

/** The template library: a new template from a name, a type and a few samples. */
export async function approveLibraryClipAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await libraryClips.approveLibraryClip(await getDb(), text(form, "clipId"), text(form, "approved") === "yes");
  });
}

export async function deleteLibraryClipAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await libraryClips.deleteLibraryClip(await getDb(), text(form, "clipId"));
  });
}

export async function createTemplateAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const files = form.getAll("samples").filter((file): file is File => file instanceof File && file.size > 0);
    if (files.length > 6) throw new StudioError("Use at most 6 samples.");
    const samples: string[] = [];
    for (const file of files) samples.push(await savePhoto(file));
    await library.createTemplate(await studio.defaultDeps(), languageFrom(form), { name: text(form, "name"), type: text(form, "type"), samples });
  });
}

export async function reviseTemplateAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await library.reviseTemplate(await studio.defaultDeps(), languageFrom(form), text(form, "templateId"), requestFrom(form));
  });
}

export async function saveTemplateAction(_: ActionState, form: FormData) {
  return perform(async () => {
    let look: unknown;
    try {
      look = JSON.parse(text(form, "look"));
    } catch {
      throw new StudioError("The template couldn't be read. Reload and try again.");
    }
    await library.saveTemplateLook(await getDb(), text(form, "templateId"), look);
  });
}

export async function approveTemplateAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await library.approveTemplate(await getDb(), text(form, "templateId"));
  });
}

export async function deleteTemplateAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await library.deleteTemplate(await getDb(), text(form, "templateId"));
  });
}

export async function reviseImageAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await pipeline.reviseImage(await studio.defaultDeps(), text(form, "itemId"), requestFrom(form));
  });
}

export async function saveItemImageAction(_: ActionState, form: FormData) {
  return perform(async () => {
    let image: Record<string, unknown>;
    try {
      image = JSON.parse(text(form, "image"));
    } catch {
      throw new StudioError("The image couldn't be read. Reload and try again.");
    }
    const file = form.get("photo");
    if (file instanceof File && file.size > 0) image.photo = await savePhoto(file);
    await pipeline.saveItemImage(await getDb(), text(form, "itemId"), image);
  });
}

export async function removeItemImageAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await pipeline.chooseTemplate(await studio.defaultDeps(), text(form, "itemId"), "none");
  });
}

export async function approveImageAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await pipeline.approveImage(await getDb(), text(form, "itemId"));
  });
}

export async function reopenStepAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const step = [...POST_STEPS, ...CAROUSEL_STEPS, ...REEL_STEPS].find((id) => id === text(form, "step"));
    if (!step) throw new StudioError("Unknown step.");
    await pipeline.reopenStep(await getDb(), text(form, "itemId"), step);
  });
}

/** The carousel's steps. The slides' texts are written by writeDraftAction, which hands over to the carousel. */
export async function reviseSlidesAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await carousel.writeSlides(await studio.defaultDeps(), text(form, "itemId"), requestFrom(form));
  });
}

export async function saveSlidesAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const titles = form.getAll("title").map(String);
    const texts = form.getAll("text").map(String);
    const photos = form.getAll("photo").map(String);
    const slides = titles.map((title, index) => ({ title, text: texts[index] ?? "", photo: photos[index] ?? "" }));
    await carousel.saveSlides(await getDb(), text(form, "itemId"), draftVersionFrom(form), slides);
  });
}

export async function undoSlidesAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await carousel.undoSlides(await getDb(), text(form, "itemId"), draftVersionFrom(form));
  });
}

export async function approveSlidesAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await carousel.approveSlides(await getDb(), text(form, "itemId"), draftVersionFrom(form));
  });
}

/** A picture for one slide, uploaded by you. */
export async function slidePhotoAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const file = form.get("photo");
    if (!(file instanceof File) || file.size === 0) throw new StudioError("Choose a photo first.");
    await carousel.setSlidePhoto(await getDb(), text(form, "itemId"), Number(text(form, "slide")), await savePhoto(file));
  });
}

/** An AI picture for one slide. */
export async function aiSlidePictureAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await carousel.setSlideAiPicture(await getDb(), text(form, "itemId"), Number(text(form, "slide")), generatePicture);
  });
}

export async function removeSlidePhotoAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await carousel.setSlidePhoto(await getDb(), text(form, "itemId"), Number(text(form, "slide")), null);
  });
}

export async function chooseStyleAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await carousel.chooseStyle(await getDb(), text(form, "itemId"), text(form, "templateId") || null);
  });
}

export async function finishImagesAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await carousel.finishImages(await getDb(), text(form, "itemId"));
  });
}

export async function approvePreviewAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await carousel.approvePreview(await getDb(), text(form, "itemId"));
  });
}

export async function chooseFormatAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const format = text(form, "format");
    // Music or a voice only matters for a video of the slides.
    const file = form.get("audio");
    const audio = format === "video" && file instanceof File && file.size > 0 ? await saveSlideAudio(file) : null;
    await carousel.chooseFormat(await getDb(), text(form, "itemId"), format, audio);
  });
}

/** The caption and its hashtags: written, or written again after a change you asked for. */
export async function writeCaptionAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const request = text(form, "request");
    if (request.length > MAX_REQUEST_LENGTH) throw new StudioError("Please shorten your request.");
    await carousel.writeCaption(await studio.defaultDeps(), text(form, "itemId"), request);
  });
}

export async function saveCaptionAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await carousel.saveCaption(await getDb(), text(form, "itemId"), text(form, "caption"));
  });
}

export async function approveCaptionAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await carousel.approveCaption(await getDb(), text(form, "itemId"));
  });
}

export async function saveHashtagsAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await carousel.saveHashtags(await getDb(), text(form, "itemId"), text(form, "hashtags"));
  });
}

export async function coverTitlesAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const request = text(form, "request");
    if (request.length > MAX_REQUEST_LENGTH) throw new StudioError("Please shorten your request.");
    await carousel.proposeCoverTitles(await studio.defaultDeps(), text(form, "itemId"), request);
  });
}

export async function chooseCoverTitleAction(_: ActionState, form: FormData) {
  return perform(async () => {
    // A written title wins over a ticked one.
    await carousel.chooseCoverTitle(await getDb(), text(form, "itemId"), text(form, "own") || text(form, "title"));
  });
}

/** The Reels steps: new or existing video, the hook, the script, the caption and the cover. */
export async function chooseBranchAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.chooseBranch(await studio.defaultDeps(), text(form, "itemId"), text(form, "branch"));
  });
}

export async function reelHooksAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.writeHooks(await studio.defaultDeps(), text(form, "itemId"));
  });
}

export async function chooseHookAction(_: ActionState, form: FormData) {
  return perform(async () => {
    // A written hook wins over a ticked one.
    await reels.chooseHook(await getDb(), text(form, "itemId"), text(form, "own") || text(form, "hook"));
  });
}

export async function writeScriptAction(_: ActionState, form: FormData) {
  return perform(async () => {
    // The first write has no request; a change you ask for later does.
    await reels.writeScript(await studio.defaultDeps(), text(form, "itemId"), optionalRequest(form));
  });
}

export async function saveScriptAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const says = form.getAll("say").map(String);
    const shows = form.getAll("show").map(String);
    await reels.saveScript(await getDb(), text(form, "itemId"), draftVersionFrom(form), says.map((say, index) => ({ say, show: shows[index] ?? "" })));
  });
}

export async function undoScriptAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.undoScript(await getDb(), text(form, "itemId"), draftVersionFrom(form));
  });
}

export async function approveScriptAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.approveScript(await getDb(), text(form, "itemId"), draftVersionFrom(form));
  });
}

export async function writeReelCaptionAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.writeCaption(await studio.defaultDeps(), text(form, "itemId"), optionalRequest(form));
  });
}

export async function saveReelCaptionAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.saveCaption(await getDb(), text(form, "itemId"), text(form, "caption"));
  });
}

export async function approveReelCaptionAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.approveCaption(await getDb(), text(form, "itemId"));
  });
}

export async function saveReelHashtagsAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.saveHashtags(await getDb(), text(form, "itemId"), text(form, "hashtags"));
  });
}

export async function reelTitlesAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.proposeCoverTitles(await studio.defaultDeps(), text(form, "itemId"), optionalRequest(form));
  });
}

export async function chooseReelTitleAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.chooseCoverTitle(await getDb(), text(form, "itemId"), text(form, "own") || text(form, "title"));
  });
}

export async function makeReelCoverAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const file = form.get("photo");
    const photo = file instanceof File && file.size > 0 ? await savePhoto(file) : undefined;
    await reels.makeCover(await getDb(), text(form, "itemId"), text(form, "templateId") || null, photo, text(form, "ai") === "1" ? generatePicture : undefined);
  });
}

export async function saveReelBriefAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.saveBrief(await getDb(), text(form, "itemId"), text(form, "brief"), form.get("intro") === "on", form.get("outro") === "on", {
      intro: text(form, "introClip") || undefined,
      outro: text(form, "outroClip") || undefined,
    });
  });
}

export async function makeShotPictureAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const mode = text(form, "mode");
    const file = form.get("photo");
    const photo = mode === "photo" && file instanceof File && file.size > 0 ? await savePhoto(file) : undefined;
    await reels.makeShotPicture(await getDb(), text(form, "itemId"), Number(text(form, "shot")), mode, { photo, generate: generatePicture });
  });
}

export async function findReelPartsAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.findBestParts(await studio.defaultDeps(), text(form, "itemId"));
  });
}

export async function findReelFlashbacksAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.findFlashbacks(await studio.defaultDeps(), text(form, "itemId"));
  });
}

export async function chooseReelFlashbackAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const line = text(form, "line");
    await reels.chooseFlashback(await getDb(), text(form, "itemId"), line === "none" ? null : Number(line));
  });
}

export async function chooseReelPartAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const part = text(form, "part");
    await reels.choosePart(await getDb(), text(form, "itemId"), part === "all" ? null : Number(part));
  });
}

export async function approveStoryboardAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await reels.approveStoryboard(await getDb(), text(form, "itemId"));
  });
}

export async function sendItemAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await pipeline.sendToPublish(await getDb(), text(form, "itemId"));
  });
}

export async function discardItemAction(_: ActionState, form: FormData) {
  let to: string | null = null;
  const state = await perform(async () => {
    const channel = await pipeline.discardItem(await getDb(), text(form, "itemId"));
    to = `/${uiFrom(form)}/studio/${channel}`;
  });
  if (!state && to) redirect(to);
  return state;
}

export async function savePieceAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const body = String(form.get("body") ?? "").trim();
    if (!body) throw new StudioError("A post can't be empty.");
    await content.savePieceEdit(await getDb(), text(form, "pieceId"), versionFrom(form), {
      body,
      ...(form.has("slideTitle") && { slides: slidesFrom(form) }),
      ...(form.has("videoTitle") && videoFieldsFrom(form)),
      ...(form.has("title") && {
        title: text(form, "title"),
        excerpt: text(form, "excerpt"),
        slug: text(form, "slug"),
        tags: text(form, "tags")
          .split(/[,،]/)
          .map((tag) => tag.trim())
          .filter(Boolean),
      }),
    });
  });
}

/** A video's own fields. The edit plan arrives as JSON and is checked against the clip when saved. */
function videoFieldsFrom(form: FormData) {
  const says = form.getAll("scriptSay").map((value) => String(value).trim());
  const shows = form.getAll("scriptShow").map((value) => String(value).trim());
  let edit: EditPlan | undefined;
  if (form.has("edit")) {
    try {
      edit = JSON.parse(text(form, "edit")) as EditPlan;
    } catch {
      throw new StudioError("The edit plan couldn't be read. Reload and try again.");
    }
  }
  const at = text(form, "thumbnailAt");
  return {
    title: text(form, "videoTitle"),
    tags: text(form, "videoTags")
      .split(/[,،]/)
      .map((tag) => tag.trim())
      .filter(Boolean),
    script: says.map((say, index) => ({ say, show: shows[index] ?? "" })).filter((part) => part.say || part.show),
    ...(edit && { edit }),
    ...(at !== "" && { thumbnailAt: Number(at) }),
  };
}

/** Slides arrive as repeated fields, in order. A slide left completely empty is dropped. */
function slidesFrom(form: FormData) {
  const titles = form.getAll("slideTitle").map((value) => String(value).trim());
  const texts = form.getAll("slideText").map((value) => String(value).trim());
  return titles
    .map((title, index) => ({ title, text: texts[index] ?? "" }))
    .filter((slide) => slide.title || slide.text);
}

export async function uploadPhotoAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const file = form.get("photo");
    if (!(file instanceof File) || file.size === 0) throw new StudioError("Choose a photo first.");
    const name = await savePhoto(file);
    await content.setPiecePhoto(await getDb(), text(form, "pieceId"), versionFrom(form), name);
  });
}

export async function removePhotoAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.setPiecePhoto(await getDb(), text(form, "pieceId"), versionFrom(form), null);
  });
}

/** Saves the brand image of a LinkedIn post or an article. A photo, when chosen, goes behind the cover. */
export async function saveImageAction(_: ActionState, form: FormData) {
  return perform(async () => {
    let image: Record<string, unknown>;
    try {
      image = JSON.parse(text(form, "image"));
    } catch {
      throw new StudioError("The image couldn't be read. Reload and try again.");
    }
    const file = form.get("photo");
    if (file instanceof File && file.size > 0) image.photo = await savePhoto(file);
    await content.setPieceImage(await getDb(), text(form, "pieceId"), versionFrom(form), image);
  });
}

export async function removeImageAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.setPieceImage(await getDb(), text(form, "pieceId"), versionFrom(form), null);
  });
}

export async function changePieceAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.changePieceWithAi(await studio.defaultDeps(), text(form, "pieceId"), versionFrom(form), requestFrom(form));
  });
}

export async function pickHookAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const index = Number(text(form, "hook"));
    if (!Number.isInteger(index) || index < 0) throw new StudioError("Unknown hook. Reload and try again.");
    await content.pickHook(await getDb(), text(form, "pieceId"), versionFrom(form), index);
  });
}

export async function suggestHooksAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.suggestHooks(await studio.defaultDeps(), text(form, "pieceId"), versionFrom(form));
  });
}

export async function rewritePieceAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.rewritePieceFromScenario(await studio.defaultDeps(), text(form, "pieceId"), versionFrom(form));
  });
}

export async function restorePieceAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.restorePieceVersion(
      await getDb(),
      text(form, "pieceId"),
      versionFrom(form),
      versionFrom(form, "restoreVersion"),
    );
  });
}

export async function publishPieceAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.approveAndPublish(await content.defaultPublishDeps(), text(form, "pieceId"), versionFrom(form), {
      checkedNotPosted: text(form, "checkedNotPosted") === "yes",
    });
  });
}

export async function schedulePostAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const { parseLocalTime, schedulePost } = await import("@/lib/schedule");
    await schedulePost(await content.defaultPublishDeps(), text(form, "pieceId"), versionFrom(form), parseLocalTime(text(form, "at")));
  });
}

/** Publish step 1: how a queued post goes out, now or at a time, and for a Reel, to followers or as a Trial. */
export async function chooseModeAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const { chooseMode } = await import("@/lib/publish-queue");
    const { parseLocalTime } = await import("@/lib/schedule");
    const mode = text(form, "mode");
    await chooseMode(await getDb(), text(form, "pieceId"), versionFrom(form), {
      mode,
      at: mode === "schedule" ? parseLocalTime(text(form, "at")) : null,
      audience: text(form, "audience"),
    });
  });
}

/** Publish step 2: makes the draft on the platform, which is not public. */
export async function makeDraftAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const { makeDraft } = await import("@/lib/publish-draft");
    await makeDraft(await content.defaultPublishDeps(), text(form, "pieceId"), versionFrom(form));
  });
}

/** Publish step 3: you checked the draft and approve it. Nothing goes live yet. */
export async function approvePlatformDraftAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const { approveDraft } = await import("@/lib/publish-draft");
    await approveDraft(await getDb(), text(form, "pieceId"), versionFrom(form));
  });
}

/** Publish step 5: the approved draft is scheduled for the time chosen. */
export async function scheduleDraftAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const { scheduleDraft } = await import("@/lib/publish-draft");
    await scheduleDraft(await content.defaultPublishDeps(), text(form, "pieceId"), versionFrom(form));
    return STRINGS[uiFrom(form)].publishQueue.scheduledDone;
  });
}

/** Publish step 4: the approved draft goes live now. */
export async function publishDraftNowAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const { publishDraftNow } = await import("@/lib/publish-draft");
    await publishDraftNow(await content.defaultPublishDeps(), text(form, "pieceId"), versionFrom(form));
    return STRINGS[uiFrom(form)].publishQueue.publishedNow;
  });
}

/** Publish step 3: you reject the draft. It is deleted and the post goes back to its card in its tab. */
export async function rejectDraftAction(_: ActionState, form: FormData) {
  let to: string | null = null;
  const state = await perform(async () => {
    const { rejectDraft } = await import("@/lib/publish-draft");
    const back = await rejectDraft(await content.defaultPublishDeps(), text(form, "pieceId"), versionFrom(form));
    to = back ? `/${uiFrom(form)}/studio/${back.channel}/${back.itemId}` : `/${uiFrom(form)}/publish`;
  });
  if (!state && to) redirect(to);
  return state;
}

/** Your weekly posting pattern: the channels for each weekday, the time, and the days between one idea's posts. */
export async function saveWeekPlanAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const { saveWeekPlan } = await import("@/lib/calendar");
    const days = Array.from({ length: 7 }, (_, day) => form.getAll(`day:${day}`).map(String));
    await saveWeekPlan(await getDb(), { days, time: text(form, "time"), gapDays: Number(text(form, "gapDays")) });
  });
}

/** Saves which AI model each team member asks first, from the Connections page. */
export async function saveModelChoicesAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const { saveModelChoices } = await import("@/lib/ai/model-choices");
    const picks = Object.fromEntries(
      [...form.entries()].filter(([name]) => name.startsWith("model:")).map(([name, value]) => [name.slice("model:".length), String(value)]),
    );
    await saveModelChoices(await getDb(), picks);
    return STRINGS[uiFrom(form)].aiModelsSaved;
  });
}

/** Schedules every suggestion in the week on screen. */
/** The calendar's "use this time": the time is chosen for the post, which is then checked and approved on the Publish page. */
export async function chooseTimeAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const { chooseMode } = await import("@/lib/publish-queue");
    const { parseLocalTime } = await import("@/lib/schedule");
    await content.checkPostable(await content.defaultPublishDeps(), text(form, "pieceId"), versionFrom(form));
    await chooseMode(await getDb(), text(form, "pieceId"), versionFrom(form), { mode: "schedule", at: parseLocalTime(text(form, "at")) });
    return STRINGS[uiFrom(form)].calendar.timeChosen;
  });
}

export async function scheduleWeekAction(_: ActionState, form: FormData) {
  let problems: string[] = [];
  const state = await perform(async () => {
    const { scheduleWeek } = await import("@/lib/calendar");
    const week = Math.max(0, Math.min(12, Number(text(form, "week")) || 0));
    ({ problems } = await scheduleWeek(await content.defaultPublishDeps(), text(form, "language"), Number(text(form, "firstDay")) || 0, week));
  });
  if (state?.error || problems.length === 0) return state;
  return { error: problems.join(" · ") };
}

export async function cancelScheduleAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const { cancelSchedule } = await import("@/lib/schedule");
    await cancelSchedule(await getDb(), text(form, "pieceId"));
  });
}

export async function removePieceAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.removePiece(await content.defaultPublishDeps(), text(form, "pieceId"), {
      byHand: text(form, "byHand") === "yes",
    });
  });
}

export async function markPostedAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.markPosted(await getDb(), text(form, "pieceId"));
  });
}

export async function markPostedByHandAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.markPostedByHand(await getDb(), text(form, "pieceId"), versionFrom(form), text(form, "postUrl"));
  });
}

export async function useFootageAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.useFootage(await getDb(), text(form, "pieceId"), versionFrom(form), text(form, "footageId"));
  });
}

export async function retryFootageAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.retryFootage(await getDb(), text(form, "footageId"));
  });
}

export async function planEditAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const mode = text(form, "mode") === "simple" ? "simple" : "ai";
    let request = mode === "ai" ? String(form.get("request") ?? "") : "";
    // The explainer box asks for the Reels editor prompt by its keywords, so the editor plans explainers.
    if (mode === "ai" && form.get("explainers") === "on") request = `${request}
Add explainer animations: picture in picture and full screen.`.trim();
    await content.planVideoEdit(await studio.defaultDeps(), text(form, "pieceId"), versionFrom(form), mode, request);
  });
}

/** The parts of a long clip that work as short videos of their own. */
export async function findMomentsAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.findClipMoments(await studio.defaultDeps(), text(form, "pieceId"), versionFrom(form));
  });
}

/** One moment of a long clip as a Reel, Short or LinkedIn video; opens that video's tab. */
export async function makeShortAction(_: ActionState, form: FormData) {
  let to: string | null = null;
  const state = await perform(async () => {
    const index = Number(text(form, "moment"));
    if (!Number.isInteger(index) || index < 0) throw new StudioError("That moment is no longer there. Reload and try again.");
    const made = await content.makeShortFromMoment(await getDb(), text(form, "pieceId"), versionFrom(form), index, text(form, "platform"));
    to = `/${uiFrom(form)}/ideas/${made.ideaId}/content#post-${made.platform}`;
  });
  if (!state && to) redirect(to);
  return state;
}

/** One short video of a long clip's main moments, as long as asked; opens that video's tab. */
export async function makeHighlightsAction(_: ActionState, form: FormData) {
  let to: string | null = null;
  const state = await perform(async () => {
    const made = await content.makeHighlights(await studio.defaultDeps(), text(form, "pieceId"), versionFrom(form), text(form, "platform"), Number(text(form, "seconds")));
    to = `/${uiFrom(form)}/ideas/${made.ideaId}/content#post-${made.platform}`;
  });
  if (!state && to) redirect(to);
  return state;
}

/** A short video made from one moment goes back to the whole clip, for the editor to choose from. */
export async function useWholeClipAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await content.useWholeClip(await getDb(), text(form, "pieceId"), versionFrom(form));
  });
}

export async function makeVideoAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const deps = await studio.defaultDeps();
    const pieceId = text(form, "pieceId");
    // An empty caption or cover text is written from the clip first, so the finished video comes with its words.
    const version = await content.fillVideoText(deps, pieceId, versionFrom(form));
    await content.makeVideo(deps.db, pieceId, version);
  });
}

/** An optional photo from the form, kept in the media folder; undefined when none was chosen. */
async function photoFrom(form: FormData, name = "photo"): Promise<string | undefined> {
  const file = form.get(name);
  return file instanceof File && file.size > 0 ? savePhoto(file) : undefined;
}

/** After the edit: cover titles, caption and hashtags written from the video, and the cover drawn. */
export async function writeFromVideoAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const photo = await photoFrom(form);
    await content.writeFromVideo(await studio.defaultDeps(), text(form, "pieceId"), versionFrom(form), {
      request: String(form.get("request") ?? ""),
      office: form.get("office") === "on",
      ...(photo ? { photo } : {}),
    });
  });
}

/** Draws the cover again: another of its titles, your own title, your photo, or the video's best frame. */
export async function redrawCoverAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const pieceId = text(form, "pieceId");
    const version = versionFrom(form);
    const mode = String(form.get("mode") ?? "");
    if (mode === "photo") {
      const photo = await photoFrom(form);
      if (!photo) throw new StudioError("Choose a photo first.");
      await content.redrawVideoCover(await getDb(), pieceId, version, { photo });
    } else if (mode === "frame") {
      await content.redrawVideoCover(await getDb(), pieceId, version, { photo: null });
    } else if (mode === "office-on" || mode === "office-off") {
      await content.redrawVideoCover(await getDb(), pieceId, version, { office: mode === "office-on" });
    } else if (mode === "own") {
      const title = coverTitleFromText(String(form.get("lines") ?? ""), String(form.get("highlight") ?? ""));
      if (!title) throw new StudioError("Write the title in one to five lines.");
      await content.redrawVideoCover(await getDb(), pieceId, version, { title });
    } else {
      const index = Number(mode.replace(/^title-/, ""));
      const piece = await content.currentContent(await getDb(), pieceId, version);
      const title = piece.videoCover?.titles[index];
      if (!title) throw new StudioError("That title is no longer there. Reload and try again.");
      await content.redrawVideoCover(await getDb(), pieceId, version, { title });
    }
  });
}

/** Your logo for the top left of every video cover, and this cover drawn again with it. */
export async function saveCoverLogoAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const file = form.get("logo");
    if (!(file instanceof File) || file.size === 0) throw new StudioError("Choose your logo first.");
    await saveLogo(file);
    const pieceId = String(form.get("pieceId") ?? "");
    const piece = pieceId ? await content.currentContent(await getDb(), pieceId, versionFrom(form)) : null;
    if (piece?.videoCover) await content.redrawVideoCover(await getDb(), pieceId, versionFrom(form), {});
  });
}

// ---- Video studio ----

/** A talking-head video you filmed, without an idea first: goes straight to its post, ready for the clip. */
export async function quickVideoAction(_: ActionState, form: FormData) {
  let to: string | null = null;
  const state = await perform(async () => {
    const language = languageFrom(form);
    const made = await content.startQuickVideo(await getDb(), {
      language,
      platform: text(form, "platform"),
      title: text(form, "title"),
      script: String(form.get("script") ?? ""),
    });
    await showLanguage(language);
    to = `/${uiFrom(form)}/ideas/${made.ideaId}/content#post-${made.platform}`;
  });
  if (!state && to) redirect(to);
  return state;
}

/** An animation from a script: the scenes are planned, then you land on its page to check them. */
export async function createAnimationAction(_: ActionState, form: FormData) {
  let to: string | null = null;
  const state = await perform(async () => {
    const id = await animation.createAnimation(await studio.defaultDeps(), {
      language: languageFrom(form),
      platform: text(form, "platform"),
      title: text(form, "title"),
      script: String(form.get("script") ?? ""),
      mode: text(form, "mode") === "simple" ? "simple" : "ai",
      style: isAnimationStyle(text(form, "style")) ? (text(form, "style") as AnimationStyle) : "cartoon",
    });
    to = `/${uiFrom(form)}/video/${id}`;
  });
  if (!state && to) redirect(to);
  return state;
}

export async function saveAnimationAction(_: ActionState, form: FormData) {
  return perform(async () => {
    let scenes: unknown;
    try {
      scenes = JSON.parse(String(form.get("scenes") ?? "[]"));
    } catch {
      throw new StudioError("Reload the page and try again.");
    }
    if (!Array.isArray(scenes)) throw new StudioError("Reload the page and try again.");
    await animation.saveAnimation(await getDb(), text(form, "id"), {
      title: text(form, "title"),
      platform: text(form, "platform"),
      captions: form.get("captions") === "on",
      scenes,
    });
  });
}

export async function replanAnimationAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await animation.replanAnimation(await studio.defaultDeps(), text(form, "id"), text(form, "mode") === "simple" ? "simple" : "ai");
  });
}

export async function makeAnimationAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await animation.makeAnimation(await getDb(), text(form, "id"));
  });
}

export async function removeNarrationAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await animation.removeNarration(await getDb(), text(form, "id"));
  });
}

export async function retryNarrationAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await animation.retryNarration(await getDb(), text(form, "id"));
  });
}

export async function deleteAnimationAction(_: ActionState, form: FormData) {
  const state = await perform(async () => {
    await animation.deleteAnimation(await getDb(), text(form, "id"));
  });
  if (!state) redirect(`/${uiFrom(form)}/video`);
  return state;
}

export async function saveBrandKitAction(_: ActionState, form: FormData) {
  const state = await perform(async () => {
    await studio.saveBrandKit(await getDb(), languageFrom(form), {
      positioning: text(form, "positioning"),
      audience: text(form, "audience"),
      pillars: lines(form, "pillars"),
      voiceGuide: text(form, "voiceGuide"),
      avoid: text(form, "avoid"),
      samples: text(form, "samples"),
      searchTopics: lines(form, "searchTopics"),
      sources: lines(form, "sources"),
    });
  });
  // The form is rebuilt from the saved kit, so the "saved" note and the next step travel in the address.
  if (!state && form.has("ui")) redirect(`/${uiFrom(form)}/scout?saved=1#brand`);
  return state;
}

export type BrandFileState = { error?: string; proposal?: BrandProposal; fileName?: string } | null;

/** Reads an uploaded brand file and proposes a Brand Kit for each content language. Nothing is saved. */
export async function readBrandFileAction(_: BrandFileState, form: FormData): Promise<BrandFileState> {
  try {
    const file = form.get("brandFile");
    if (!(file instanceof File)) throw new StudioError("Choose a file first.");
    const db = await getDb();
    const profile = await requireProfile(db);
    const text = await brandFileText(file);
    const { routedJson } = await import("@/lib/ai/routing");
    const proposal = await proposeBrandKits(routedJson("setup"), {
      text,
      languages: profile.languages,
      ownerName: profile.name,
    });
    return { proposal, fileName: file.name };
  } catch (error) {
    return { error: messageFor(error) };
  }
}

/** Turns the brand interview's answers into a Brand Kit proposal for each content language. Nothing is saved. */
export async function interviewBrandAction(_: BrandFileState, form: FormData): Promise<BrandFileState> {
  try {
    const answers = Object.fromEntries(INTERVIEW_QUESTIONS.map((key) => [key, text(form, key)]));
    if (!interviewIsEnough(answers)) {
      throw new StudioError("Answer at least who you are, and who you write for or what about.");
    }
    const db = await getDb();
    const profile = await requireProfile(db);
    const { routedJson } = await import("@/lib/ai/routing");
    const proposal = await proposeBrandKits(routedJson("setup"), {
      text: interviewDocument(answers),
      languages: profile.languages,
      ownerName: profile.name,
    });
    return { proposal };
  } catch (error) {
    return { error: messageFor(error) };
  }
}

/** Saves the Brand Kit for each content language in the form, and the "About you" text when one was sent. */
export async function saveBrandSetupAction(_: ActionState, form: FormData) {
  const state = await perform(async () => {
    const db = await getDb();
    const profile = await requireProfile(db);
    for (const code of profile.languages) {
      if (!form.has(`${code}:positioning`)) continue;
      const field = (name: string) => text(form, `${code}:${name}`);
      const list = (name: string) => lines(form, `${code}:${name}`);
      await studio.saveBrandKit(db, code, {
        positioning: field("positioning"),
        audience: field("audience"),
        pillars: list("pillars"),
        voiceGuide: field("voiceGuide"),
        avoid: field("avoid"),
        samples: field("samples"),
        searchTopics: list("searchTopics"),
      });
    }
    const about = text(form, "about");
    if (about) {
      const general = await team.getInstructions(db, team.GENERAL);
      // Never overwrites what you wrote yourself: the box is filled only while it's empty.
      if (!general.both.trim()) await team.saveInstructions(db, team.GENERAL, { both: about, byLanguage: general.byLanguage });
    }
  });
  if (!state && form.has("ui")) redirect(`/${uiFrom(form)}/scout?saved=1#brand`);
  return state;
}

// ---- Team ----

export async function setManagerAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await team.setManagerEnabled(await getDb(), text(form, "enabled") === "yes");
  });
}

export async function addLessonAction(_: ActionState, form: FormData) {
  return perform(async () => {
    const agent = text(form, "agent");
    const appliesTo = text(form, "appliesTo");
    if (!isAgentId(agent)) throw new StudioError("Unknown team member.");
    if (appliesTo !== "both" && !isContentLanguage(appliesTo)) throw new StudioError("Choose a language.");
    await team.addLesson(await getDb(), agent, text(form, "lesson"), appliesTo);
  });
}

export async function deleteLessonAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await team.deleteLesson(await getDb(), text(form, "lessonId"));
  });
}

export async function learnNowAction(_: ActionState, form: FormData) {
  void form;
  try {
    await studio.learnNow(await studio.defaultDeps());
  } catch (error) {
    return { error: messageFor(error) };
  }
  revalidatePath("/", "layout");
  return null;
}

export async function saveInstructionsAction(_: ActionState, form: FormData) {
  return perform(async () => {
    // Only the rules for the whole team are saved here; each agent's own rules live in its Skill.
    if (text(form, "agent") !== team.GENERAL) throw new StudioError("Each agent's own rules are now in its Skill.");
    // Each content language has its own box, named lang:<code>.
    const byLanguage = Object.fromEntries(
      [...form.keys()]
        .filter((key) => key.startsWith("lang:") && isContentLanguage(key.slice(5)))
        .map((key) => [key.slice(5), text(form, key)]),
    );
    await team.saveInstructions(await getDb(), team.GENERAL, { both: text(form, "both"), byLanguage });
  });
}

// ---- Skills ----

function agentFrom(form: FormData) {
  const agent = text(form, "agent");
  if (!isAgentId(agent)) throw new StudioError("Unknown team member.");
  return agent;
}

export async function saveSkillAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await skills.saveSkill(await getDb(), agentFrom(form), String(form.get("skill") ?? ""));
  });
}

export async function resetSkillAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await skills.resetSkill(await getDb(), agentFrom(form));
  });
}

export type SkillDraftState = { error?: string; skill?: string; changes?: string; at?: number } | null;

/** Asks the AI to fit the Skill on screen to your Brand Kit. Nothing is saved until you save it. */
export async function tailorSkillAction(_: SkillDraftState, form: FormData): Promise<SkillDraftState> {
  try {
    const agent = agentFrom(form);
    const current = String(form.get("skill") ?? "").trim();
    if (!current) throw new StudioError("Write or reset the Skill first.");
    const db = await getDb();
    const profile = await requireProfile(db);
    const brand = await studio.getBrandKit(db, languageFrom(form));
    if (brand.isDraft) throw new StudioError("Save your Brand Kit first, so there is a brand to fit the Skill to.");
    const { routedJson } = await import("@/lib/ai/routing");
    const noteLanguage = uiFrom(form) === "fa" ? "Farsi (Persian)" : "English";
    const draft = await tailorSkill(routedJson("setup"), { agent, current, brand, ownerName: profile.name, noteLanguage });
    return { ...draft, at: Date.now() };
  } catch (error) {
    return { error: messageFor(error) };
  }
}

export async function saveSampleNoteAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await samples.saveSampleNote(await getDb(), text(form, "sampleId"), text(form, "note"));
  });
}

export async function deleteSampleAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await samples.deleteSample(await getDb(), text(form, "sampleId"));
  });
}

export async function retrySampleAction(_: ActionState, form: FormData) {
  return perform(async () => {
    await samples.retrySample(await getDb(), text(form, "sampleId"));
  });
}

/** Setup: who the studio works for. A new studio goes on to the Brand Kit once it's saved. */
export async function saveProfileAction(_: ActionState, form: FormData): Promise<ActionState> {
  const ui = uiFrom(form);
  const first = text(form, "first") === "yes";
  const state = await perform(async () => {
    const languages = [text(form, "main"), text(form, "second")].filter(Boolean);
    const perLanguage = (name: string) => Object.fromEntries(languages.map((code) => [code, text(form, `${name}:${code}`)]));
    const input: Profile = {
      name: text(form, "name"),
      languages,
      localNames: perLanguage("localName"),
      headlines: perLanguage("headline"),
      handles: {
        instagram: text(form, "instagram"),
        youtube: text(form, "youtube"),
        linkedin: text(form, "linkedin"),
        telegram: text(form, "telegram"),
      },
      websiteUrl: text(form, "websiteUrl"),
      blogPath: text(form, "blogPath"),
      colors: {
        primary: text(form, "primary"),
        dark: text(form, "dark"),
        light: text(form, "light"),
        highlight: text(form, "highlight"),
      },
      headingStyle: text(form, "headingStyle") === "sans" ? "sans" : "serif",
    };
    const saved = await saveProfile(await getDb(), input);
    await showLanguage(saved.languages[0]);
  });
  if (state) return state;
  revalidatePath("/", "layout");
  if (first) redirect(`/${ui}/scout#brand`);
  return null;
}
