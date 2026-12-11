// The Studio's tabs, one per channel, and the steps of each in the order they happen.
// Plain data and plain code, so pages, actions and tests share one definition.

/** The three goals every post carries exactly one of, counted when results are evaluated. */
export const GOALS = ["attract", "trust", "product"] as const;
export type Goal = (typeof GOALS)[number];
export const isGoal = (value: string): value is Goal => (GOALS as readonly string[]).includes(value);

/** The tabs whose steps are built. Telegram follows the same steps as LinkedIn. */
export const BUILT_TABS = ["blog", "linkedin", "telegram"] as const;
export type BuiltTab = (typeof BUILT_TABS)[number];
export const isBuiltTab = (value: string): value is BuiltTab => (BUILT_TABS as readonly string[]).includes(value);

export const POST_STEPS = ["topic", "fetch", "angle", "draft", "review", "template", "image", "publish"] as const;
export type PostStep = (typeof POST_STEPS)[number];

/** A blog article has no template to choose: its cover is made as soon as you approve the text. */
export const stepsFor = (tab: BuiltTab): PostStep[] => POST_STEPS.filter((step) => tab !== "blog" || step !== "template");

/** The platform a tab's post goes out on. */
export const platformOf = (tab: BuiltTab) => (tab === "blog" ? "website" : tab);

/** "none" is a post without an image. */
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
