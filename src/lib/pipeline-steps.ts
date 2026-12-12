// The Studio's tabs, one per channel, and the steps of each in the order they happen.
// Plain data and plain code, so pages, actions and tests share one definition.
import type { CarouselData, ReelData } from "./db/schema";

/** The three goals every post carries exactly one of, counted when results are evaluated. */
export const GOALS = ["attract", "trust", "product"] as const;
export type Goal = (typeof GOALS)[number];
export const isGoal = (value: string): value is Goal => (GOALS as readonly string[]).includes(value);

/** The tabs whose steps are built. Telegram follows the same steps as LinkedIn. */
export const BUILT_TABS = ["blog", "linkedin", "telegram", "carousel", "story", "reels"] as const;
export type BuiltTab = (typeof BUILT_TABS)[number];
export const isBuiltTab = (value: string): value is BuiltTab => (BUILT_TABS as readonly string[]).includes(value);

export const POST_STEPS = ["topic", "fetch", "angle", "draft", "review", "template", "image", "publish"] as const;
export type PostStep = (typeof POST_STEPS)[number];

/** A blog article has no template to choose: its cover is made as soon as you approve the text. */
export const stepsFor = (tab: Exclude<BuiltTab, "carousel" | "reels">): PostStep[] => POST_STEPS.filter((step) => tab !== "blog" || step !== "template");

/** The platform a tab's post goes out on. */
export const platformOf = (tab: BuiltTab) => (tab === "blog" ? "website" : tab === "carousel" ? "instagram" : tab === "reels" ? "reel" : tab);

/** "none" is a post without an image. A story always has its picture, so it never takes this. */
export const NO_IMAGE = "none";

type Answers = {
  goal: string | null;
  article: string | null;
  angle: string | null;
  draft: string | null;
  approved: boolean;
  template: string | null;
  imageApproved: boolean;
  pieceId: string | null;
};

/** The first step still waiting for an answer, or "done" once it was sent to publish. */
export function currentStep(item: Answers): PostStep | "done" {
  if (item.pieceId) return "done";
  if (item.goal === null) return "topic";
  if (item.article === null) return "fetch";
  if (item.angle === null) return "angle";
  if (item.draft === null) return "draft";
  if (!item.approved) return "review";
  if (item.template === null) return "template";
  if (item.template !== NO_IMAGE && !item.imageApproved) return "image";
  return "publish";
}

/** The carousel's steps. Choosing the video format, and the video itself, wait for the Reels step. */
export const CAROUSEL_STEPS = ["topic", "fetch", "angle", "slides", "images", "preview", "format", "caption", "hashtags", "cover", "publish"] as const;
export type CarouselStep = (typeof CAROUSEL_STEPS)[number];

type CarouselAnswers = {
  goal: string | null;
  article: string | null;
  angle: string | null;
  pieceId: string | null;
  carousel: CarouselData | null;
};

/** The first carousel step still waiting for an answer, or "done" once it was sent to publish. */
export function carouselStep(item: CarouselAnswers): CarouselStep | "done" {
  if (item.pieceId) return "done";
  if (item.goal === null) return "topic";
  if (item.article === null) return "fetch";
  if (item.angle === null) return "angle";
  const data = item.carousel;
  if (!data?.slides || !data.slidesApproved) return "slides";
  if (!data.imagesDone) return "images";
  if (!data.previewApproved) return "preview";
  if (data.format === null) return "format";
  if (data.caption === null || !data.captionApproved) return "caption";
  if (!data.hashtagsDone) return "hashtags";
  if (!data.coverDone) return "cover";
  return "publish";
}

/**
 * The Reels steps. A new reel is filmed from a script written here; an existing video skips the
 * script. The raw video, its transcript, the edit, the captions and the render are on the post.
 */
export const REEL_STEPS = ["topic", "fetch", "angle", "branch", "hook", "clip", "part", "flashback", "script", "caption", "hashtags", "titles", "cover", "brief", "storyboard", "publish"] as const;
export type ReelStep = (typeof REEL_STEPS)[number];

type ReelAnswers = {
  goal: string | null;
  article: string | null;
  angle: string | null;
  pieceId: string | null;
  reel: ReelData | null;
};

/** The first reel step still waiting for an answer, or "done" once it was sent to publish. */
export function reelStep(item: ReelAnswers): ReelStep | "done" {
  if (item.pieceId) return "done";
  if (item.goal === null) return "topic";
  if (item.article === null) return "fetch";
  if (item.angle === null) return "angle";
  const data = item.reel;
  if (!data?.branch) return "branch";
  if (data.hook === null) return "hook";
  if (data.branch === "existing" && !data.footageId) return "clip";
  if (data.branch === "existing" && !data.partDone) return "part";
  if (data.branch === "existing" && !data.flashbackDone) return "flashback";
  if (data.branch === "new" && (!data.script || !data.scriptApproved)) return "script";
  if (data.caption === null || !data.captionApproved) return "caption";
  if (!data.hashtagsDone) return "hashtags";
  if (data.coverTitle === null) return "titles";
  if (!data.coverDone) return "cover";
  if (!data.briefDone) return "brief";
  if (data.branch === "new" && !data.storyboardDone) return "storyboard";
  return "publish";
}
