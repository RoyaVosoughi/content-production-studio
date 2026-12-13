import { and, desc, eq, sql } from "drizzle-orm";
import { agentForPlatform } from "./agents/roster";
import { carouselContent, carouselOf, carouselVideoContent, reopenCarousel, writeSlides } from "./carousel";
import { reelContent, reelOf, reopenReel } from "./reels";
import { isStoryVideo, storyVideoContent } from "./story-video";
import { describeEdit, recordOwnerFeedback } from "./agents/team";
import type { Db } from "./db/client";
import { ideas, newsItems, pieces, templates, pieceVersions, scenarios, scenarioVersions, studioItems } from "./db/schema";
import type { ArticleMeta, PieceContent } from "./db/schema";
import { postPicturePrompt } from "./ai/picture-prompt";
import { onePerPost } from "./in-flight";
import { StudioError } from "./errors";
import type { Language } from "./language";
import { listNews } from "./news";
import type { NewsChannel } from "./news-channels";
import { carouselStep, currentStep, isGoal, NO_IMAGE, platformOf, POST_STEPS, reelStep, type BuiltTab, type CarouselStep, type PostStep, type ReelStep } from "./pipeline-steps";
import { BODY_LIMITS, contentProblem, PLATFORM_NAMES, slugify } from "./platforms";
import { cleanImage, imageProblem, isImageKind, suggestImage, TELEGRAM_CAPTION_LIMIT, type PostImage } from "./post-image";
import { requireProfile } from "./profile";
import { hasPlaceholder } from "./scenario";
import { TEMPLATE_FOR_TAB, TEMPLATE_SIZE } from "./templates";
import { splitLinks, writingContext, type StudioDeps } from "./studio";

export type StudioItem = typeof studioItems.$inferSelect;

const MAX_TOPIC = 2000;
const MAX_ARTICLE = 6000;
const STALE = "This post changed since you opened it. Reload and review the latest text.";

export async function requireItem(db: Db, id: string): Promise<StudioItem> {
  const [item] = await db.select().from(studioItems).where(eq(studioItems.id, id));
  if (!item) throw new StudioError("This item no longer exists.");
  return item;
}

/** An item whose answers can still change: once sent to publish, it is edited on its post instead. */
async function openItem(db: Db, id: string): Promise<StudioItem> {
  const item = await requireItem(db, id);
  if (item.pieceId) throw new StudioError("This was already sent to publish. Change it on its post.");
  return item;
}

async function set(db: Db, id: string, fields: Partial<typeof studioItems.$inferInsert>) {
  await db
    .update(studioItems)
    .set({ ...fields, updatedAt: new Date() })
    .where(eq(studioItems.id, id));
}

/** One tab's items, newest first. */
export async function listItems(db: Db, language: Language, channel: BuiltTab) {
  return db
    .select()
    .from(studioItems)
    .where(and(eq(studioItems.language, language), eq(studioItems.channel, channel)))
    .orderBy(desc(studioItems.createdAt), studioItems.id);
}

/** The Scout items waiting in one channel's queue: sent there and not started yet, most important first. */
export async function listQueue(db: Db, language: Language, channel: NewsChannel) {
  const [sent, started] = await Promise.all([
    listNews(db, language, "sent", channel),
    db.select({ newsId: studioItems.newsId }).from(studioItems).where(eq(studioItems.channel, channel)),
  ]);
  const taken = new Set(started.map((row) => row.newsId));
  return sent.filter((item) => !taken.has(item.id)).sort((a, b) => b.importance - a.importance);
}

/** Takes a news item out of the queue and starts its steps. Starting it twice opens the same one. */
export async function startFromNews(db: Db, newsId: string, channel: BuiltTab): Promise<string> {
  const [news] = await db.select().from(newsItems).where(eq(newsItems.id, newsId));
  if (!news) throw new StudioError("This news item no longer exists.");
  await db
    .insert(studioItems)
    .values({
      language: news.language,
      channel,
      newsId,
      topic: news.title,
      sourceUrl: news.url,
      sourceTitle: news.title,
      summary: `${news.summary}\n${news.angle}`.trim(),
    })
    .onConflictDoNothing();
  const [item] = await db
    .select({ id: studioItems.id })
    .from(studioItems)
    .where(and(eq(studioItems.newsId, newsId), eq(studioItems.channel, channel)));
  return item.id;
}

/** Your own idea, a link, or both. */
export async function startFromInput(db: Db, language: Language, channel: BuiltTab, input: string): Promise<string> {
  const profile = await requireProfile(db);
  if (!profile.languages.includes(language)) throw new StudioError("Choose one of your content languages first.");
  const { request, links } = splitLinks(input.slice(0, MAX_TOPIC));
  if (!request && links.length === 0) throw new StudioError("Write an idea or paste a link first.");
  const [item] = await db
    .insert(studioItems)
    .values({ language, channel, topic: request || links[0], sourceUrl: links[0] ?? "" })
    .returning({ id: studioItems.id });
  return item.id;
}

/** Step 1: the goal. Then the link, when there is one, is read without asking you anything. */
export async function chooseGoal(deps: StudioDeps, id: string, goal: string) {
  if (!isGoal(goal)) throw new StudioError("Choose one of the three goals.");
  const item = await openItem(deps.db, id);
  await set(deps.db, id, { goal });
  if (item.article === null) await readSource(deps, id);
}

/** Step 2, automatic. When the page can't be opened the item waits, and you paste its text or go on without it. */
export async function readSource({ db, searcher }: StudioDeps, id: string) {
  const item = await openItem(db, id);
  if (!item.sourceUrl) return set(db, id, { article: "" });
  const read = searcher.read ? await searcher.read([item.sourceUrl]).catch(() => null) : null;
  const page = read?.pages[0];
  if (page) await set(db, id, { article: page.content.slice(0, MAX_ARTICLE), sourceTitle: item.sourceTitle || page.title });
}

/** The article's text pasted by you, or nothing, to write from the topic and summary alone. */
export async function giveSourceText(db: Db, id: string, text: string) {
  await openItem(db, id);
  await set(db, id, { article: text.trim().slice(0, MAX_ARTICLE) });
}

/** Step 3: your view, or empty to let the writer go without it. The draft follows straight away. */
export async function answerAngle(deps: StudioDeps, id: string, angle: string) {
  const item = await openItem(deps.db, id);
  if (item.goal === null || item.article === null) throw new StudioError("Finish the steps before this one first.");
  await set(deps.db, id, { angle: angle.trim().slice(0, MAX_TOPIC), approved: false });
  // A reel's hooks come after you choose between a new video and one you have.
  if (item.channel !== "reels") await writeDraft(deps, id);
}

const platformFor = (item: StudioItem) => platformOf(item.channel as BuiltTab);

/** The post as it stands: the text, with the title and the rest for a blog article. */
export const itemContent = (item: Pick<StudioItem, "draft" | "meta">): PieceContent => ({ body: item.draft ?? "", ...item.meta });

/** Title, summary and tags as the writer or you gave them. The web address stays once it has one. */
function articleMeta(item: StudioItem, given: { title: string; excerpt: string; tags?: string[]; slug?: string }): ArticleMeta {
  const title = given.title.trim();
  return {
    title,
    excerpt: given.excerpt.trim(),
    tags: (given.tags ?? item.meta?.tags ?? []).map((tag) => tag.trim().slice(0, 40)).filter(Boolean).slice(0, 12),
    // A title with no Latin letters gives no address, so the item's own number stands in.
    slug: given.slug?.trim() || item.meta?.slug || slugify(title) || `post-${item.id.slice(0, 8)}`,
  };
}

/** A new text replaces the current one, which is kept so you can go back to it. */
async function newDraft(db: Db, item: StudioItem, draft: string, meta: ArticleMeta | null = item.meta) {
  const moved = await db
    .update(studioItems)
    .set({
      draft,
      previousDraft: item.draft,
      meta,
      previousMeta: item.meta,
      version: sql`${studioItems.version} + 1`,
      approved: false,
      template: null,
      image: null,
      imageApproved: false,
      updatedAt: new Date(),
    })
    .where(and(eq(studioItems.id, item.id), eq(studioItems.version, item.version)))
    .returning({ id: studioItems.id });
  if (moved.length === 0) throw new StudioError(STALE);
}

/** Step 4: the post, written from the topic, source, goal and your view. */
export const writeDraft = (deps: StudioDeps, id: string) => onePerPost(id, () => writeDraftNow(deps, id));

async function writeDraftNow({ db, writer }: StudioDeps, id: string) {
  const item = await openItem(db, id);
  // A carousel's text is its slides, written by the carousel's own steps.
  if (item.channel === "carousel") return writeSlides({ db, writer } as StudioDeps, id);
  const goal = item.goal ?? "";
  if (!isGoal(goal) || item.article === null || item.angle === null) {
    throw new StudioError("Finish the steps before this one first.");
  }
  const source =
    item.sourceUrl || item.article
      ? { url: item.sourceUrl, title: item.sourceTitle, summary: item.summary, text: item.article }
      : null;
  const context = await writingContext(db, item.language as Language);
  const input = { topic: item.topic, goal, angle: item.angle, source };
  if (item.channel === "blog") {
    const article = await writer.writeStudioArticle(context, input);
    if (!article.body.trim() || !article.title.trim()) throw new StudioError("No text came back. Please try again.");
    return newDraft(db, item, article.body.trim(), articleMeta(item, article));
  }
  const { body } = await writer.writeStudioPost(context, { ...input, platform: item.channel as "linkedin" | "telegram" | "story" });
  if (!body.trim()) throw new StudioError("No text came back. Please try again.");
  await newDraft(db, item, body.trim());
}

async function draftItem(db: Db, id: string, basedOn: number) {
  const item = await openItem(db, id);
  if (item.draft === null) throw new StudioError("There is no draft yet.");
  if (item.version !== basedOn) throw new StudioError(STALE);
  return item as StudioItem & { draft: string };
}

const feedbackFor = (item: StudioItem) => ({
  agent: agentForPlatform(platformFor(item)),
  language: item.language as Language,
  subject: item.id,
});

/** Step 5, editing the text yourself, and a blog article's title, summary and address. The writer learns from the change. */
export async function saveDraft(
  db: Db,
  id: string,
  basedOn: number,
  text: string,
  fields?: { title: string; excerpt: string; slug: string },
) {
  const item = await draftItem(db, id, basedOn);
  // A browser sends line breaks as CR LF.
  const draft = text.replace(/\r\n/g, "\n").trim();
  if (!draft) throw new StudioError("The post is empty.");
  const meta = item.channel === "blog" && fields ? articleMeta(item, fields) : item.meta;
  const change = describeEdit(itemContent(item), itemContent({ draft, meta }), ["title", "excerpt", "body"]);
  // A new web address alone is saved too, though there is nothing in it to learn from.
  if (!change && meta?.slug === item.meta?.slug) return;
  await newDraft(db, item, draft, meta);
  if (!change) return;
  const name = PLATFORM_NAMES[platformFor(item)];
  await recordOwnerFeedback(db, { ...feedbackFor(item), kind: "edit", detail: `{OWNER} edited the ${name} post themselves. ${change}` });
}

/** Step 5, asking for a change in your own words. */
export const reviseDraft = (deps: StudioDeps, id: string, basedOn: number, request: string) =>
  onePerPost(id, () => reviseDraftNow(deps, id, basedOn, request));

async function reviseDraftNow({ db, writer }: StudioDeps, id: string, basedOn: number, request: string) {
  const item = await draftItem(db, id, basedOn);
  const name = PLATFORM_NAMES[platformFor(item)];
  await recordOwnerFeedback(db, { ...feedbackFor(item), kind: "ai-change", detail: `{OWNER} asked for a change to the ${name} post: ${request}` });
  const revised = await writer.revisePiece(await writingContext(db, item.language as Language), {
    platform: platformFor(item),
    content: itemContent(item),
    request,
  });
  if (!revised.body.trim()) throw new StudioError("No text came back. Please try again.");
  const meta =
    item.channel === "blog" && item.meta
      ? articleMeta(item, {
          title: revised.title?.trim() || item.meta.title,
          excerpt: revised.excerpt ?? item.meta.excerpt,
          tags: revised.tags,
        })
      : item.meta;
  await newDraft(db, item, revised.body.trim(), meta);
}

/** Back to the text before the last change. Pressing it again brings the newer one back. */
export async function undoDraft(db: Db, id: string, basedOn: number) {
  const item = await draftItem(db, id, basedOn);
  if (item.previousDraft === null) throw new StudioError("There is no earlier text.");
  await newDraft(db, item, item.previousDraft, item.previousMeta);
}

function storyTextProblem(content: PieceContent): string | null {
  if (!content.body.trim()) return "The story is empty.";
  return content.body.length > BODY_LIMITS.story ? `A story can be up to ${BODY_LIMITS.story} characters.` : null;
}

export async function approveDraft(db: Db, id: string, basedOn: number) {
  const item = await draftItem(db, id, basedOn);
  const content = itemContent(item);
  if (hasPlaceholder(content)) throw new StudioError("Replace the text in square brackets, save, then approve.");
  // A story's picture comes after its words, so only the words are checked here.
  const problem = item.channel === "story" ? storyTextProblem(content) : contentProblem(platformFor(item), content);
  if (problem) throw new StudioError(problem);
  // A blog's cover comes straight from its title and summary, made by code, so it costs nothing.
  const cover = item.channel === "blog" ? { template: "cover", image: suggestImage("website", content), imageApproved: false } : {};
  await set(db, id, { approved: true, ...cover });
}

async function approvedItem(db: Db, id: string) {
  const item = await openItem(db, id);
  if (!item.approved || item.draft === null) throw new StudioError("Approve the text first.");
  return item as StudioItem & { draft: string };
}

/** The writer puts words on the chosen template; code does it, for free, when the writer can't. */
async function drawImage(
  { db, writer }: StudioDeps,
  item: StudioItem & { draft: string },
  kind: string,
  photo: string | undefined,
  request: string,
): Promise<PostImage> {
  if (!isImageKind(kind)) throw new StudioError("Choose a template.");
  const platform = platformFor(item) as "linkedin" | "telegram" | "website" | "story";
  const suggested = { ...suggestImage(platform, itemContent(item)), kind };
  let words: { heading: string; text: string; items: string[] } | null = null;
  try {
    words = await writer.writeImageWords(await writingContext(db, item.language as Language), {
      platform,
      post: [item.meta?.title, item.meta?.excerpt, item.draft].filter(Boolean).join("\n\n"),
      kind,
      previous: item.image,
      request,
    });
  } catch (error) {
    // A change you asked for must not be swapped for a code-made guess without telling you.
    if (request) throw error;
    console.error("The writer couldn't make the image's words:", error);
  }
  const made = cleanImage({ ...suggested, ...words, kind, size: item.image?.size ?? suggested.size, photo });
  if (made && !imageProblem(made)) return made;
  if (request) throw new StudioError("The image words came back incomplete. Please try again.");
  return cleanImage({ ...suggested, photo })!;
}

/** Step 6: a template (with an optional reference photo behind it), or no image at all. */
export async function chooseTemplate(deps: StudioDeps, id: string, template: string, photo?: string) {
  const item = await approvedItem(deps.db, id);
  if (template === NO_IMAGE) {
    if (item.channel === "story") throw new StudioError("A story is its picture. Make the picture.");
    return set(deps.db, id, { template, image: null, imageApproved: false });
  }
  // A story is always a tall cover: its words on a coloured page or on your photo.
  if (item.channel === "story") template = "cover";
  if (item.channel === "telegram" && item.draft.length > TELEGRAM_CAPTION_LIMIT) {
    throw new StudioError(
      `Telegram allows ${TELEGRAM_CAPTION_LIMIT} characters under an image. Shorten the text, or post it without an image.`,
    );
  }
  // A photo only shows behind the cover template.
  const image = await drawImage(deps, item, template, template === "cover" ? photo : undefined, "");
  await set(deps.db, id, { template, image, imageApproved: false });
}

/**
 * An AI picture behind the cover, instead of a photo you upload. The words stay as they are; the picture
 * is kept like any photo, so it can be removed or replaced in the editor. Only a cover shows a picture.
 */
export async function addAiPicture(db: Db, id: string, generate: (prompt: string) => Promise<string>) {
  const item = await approvedItem(db, id);
  if (!item.image) throw new StudioError("Choose a template first.");
  const shape = item.image.size;
  const text = [item.meta?.title, item.draft].filter(Boolean).join(". ");
  const photo = await generate(postPicturePrompt(shape, item.topic, text));
  const image = cleanImage({ ...item.image, kind: "cover", items: [], photo });
  if (!image) throw new StudioError("The picture couldn't be used. Try again.");
  await set(db, id, { template: "cover", image, imageApproved: false });
}

/** Step 7, feedback on the image: the writer changes its words. */
export async function reviseImage(deps: StudioDeps, id: string, request: string) {
  const item = await approvedItem(deps.db, id);
  if (!item.image) throw new StudioError("Make the image first.");
  const image = await drawImage(deps, item, item.image.kind, item.image.photo, request);
  await set(deps.db, id, { image, imageApproved: false });
}

/** Step 7, your own words or template for the image. */
export async function saveItemImage(db: Db, id: string, value: unknown) {
  const item = await approvedItem(db, id);
  const image = cleanImage(value);
  if (!image) throw new StudioError("The image couldn't be read. Reload and try again.");
  const problem = imageProblem(image) ?? (item.channel === "story" ? contentProblem("story", { body: "-", image }) : null);
  if (problem) throw new StudioError(problem);
  await set(db, id, { image, template: image.kind, imageApproved: false });
}

/**
 * Step 7, a template from the library: the picture takes its look and its shape. The words stay, and
 * the look is copied onto the picture, so changing or deleting the template later changes nothing here.
 */
export async function useLibraryTemplate(db: Db, id: string, templateId: string) {
  const item = await approvedItem(db, id);
  const type = TEMPLATE_FOR_TAB[item.channel as keyof typeof TEMPLATE_FOR_TAB];
  if (!type) throw new StudioError("This tab doesn't take templates from the library yet.");
  if (!item.image) throw new StudioError("Make the image first.");
  const [template] = await db.select().from(templates).where(eq(templates.id, templateId));
  if (!template || !template.approved || template.type !== type) throw new StudioError("Choose an approved template of the right kind.");
  const image = cleanImage({ ...item.image, kind: "cover", size: TEMPLATE_SIZE[type], look: template.look });
  await set(db, id, { image, template: "cover", imageApproved: false });
}

export async function approveImage(db: Db, id: string) {
  const item = await approvedItem(db, id);
  if (!item.image) throw new StudioError("Make the image first.");
  await set(db, id, { imageApproved: true });
}

/** Opens an earlier step again. Whatever was built on its answer is done again too. */
export async function reopenStep(db: Db, id: string, step: PostStep | CarouselStep | ReelStep) {
  const item = await openItem(db, id);
  if (item.channel === "reels") return reopenReel(db, id, step as ReelStep);
  if (item.channel === "carousel") return reopenCarousel(db, id, step as CarouselStep);
  if (!(POST_STEPS as readonly string[]).includes(step)) throw new StudioError("That step can't be opened again.");
  step = step as PostStep;
  const image = { template: null, image: null, imageApproved: false };
  if (step === "topic") return set(db, id, { goal: null, angle: null, approved: false, ...image });
  if (step === "angle") return set(db, id, { angle: null, approved: false, ...image });
  if (step === "review") return set(db, id, { approved: false, ...image });
  if (step === "template") return set(db, id, image);
  throw new StudioError("That step can't be opened again.");
}

/**
 * Step 8: the approved text and image become a post in the studio's publish queue, where it is
 * posted or scheduled like every other post. Pressing twice makes one post.
 */
export async function sendToPublish(db: Db, id: string): Promise<{ ideaId: string }> {
  const item = await requireItem(db, id);
  if (item.pieceId) {
    const [piece] = await db.select({ ideaId: pieces.ideaId }).from(pieces).where(eq(pieces.id, item.pieceId));
    return { ideaId: piece.ideaId };
  }
  const carousel = item.channel === "carousel";
  const reel = item.channel === "reels";
  const step = reel ? reelStep(item) : carousel ? carouselStep(item) : currentStep(item);
  if (step !== "publish") throw new StudioError("Finish the steps before this one first.");
  // A carousel that goes out as a video becomes a Reel: its slides are made into a clip first.
  const asVideo = carousel && carouselOf(item).format === "video";
  const asStoryVideo = isStoryVideo(item);
  const made = asVideo ? await carouselVideoContent(db, item) : asStoryVideo ? await storyVideoContent(db, item) : null;
  const platform = asVideo ? "reel" : asStoryVideo ? "story_video" : platformFor(item);
  const content = made
    ? made.content
    : reel
      ? reelContent(item)
      : carousel
        ? carouselContent(item)
        : { ...itemContent(item), ...(item.template !== NO_IMAGE && item.image ? { image: item.image } : {}) };
  const problem = carousel || reel || platform === "story" ? contentProblem(platform, content) : null;
  if (problem) throw new StudioError(problem);
  if (content.body.length > BODY_LIMITS[platform]) throw new StudioError(`This is too long for ${PLATFORM_NAMES[platform]}.`);
  const title = content.title || content.slides?.[0]?.title || item.topic.slice(0, 100);
  const sources = item.sourceUrl ? [{ url: item.sourceUrl, title: item.sourceTitle || title, publishedDate: null }] : [];
  // The post page is built around an idea and its scenario, so the approved text gives both.
  const scenario = {
    title,
    hook: reelOf(item).hook ?? "",
    // An article is outlined by its summary, a reel by what it says, a short post by its paragraphs.
    mainPoints: ((content.slides ?? (asVideo ? carouselOf(item).slides : null))
      ? (content.slides ?? carouselOf(item).slides ?? []).slice(1).map((slide) => slide.title)
      : content.script
        ? content.script.map((part) => part.say)
        : content.excerpt
          ? [content.excerpt]
          : content.body.split(/\n\s*\n/)
    ).map((part) => part.trim()).filter(Boolean),
    angle: item.angle ?? "",
    example: "",
    callToAction: "",
  };
  return db.transaction(async (tx) => {
    const [idea] = await tx
      .insert(ideas)
      // A clip uploaded in the Reels tab is filed under this pair id, so the post finds it.
      .values({ ...(made ? { pairId: made.pairId } : reel && reelOf(item).pairId ? { pairId: reelOf(item).pairId! } : {}), language: item.language, title, hook: "", angle: item.angle ?? "", whyNow: "", pillar: "", sources, status: "approved" })
      .returning({ id: ideas.id });
    await tx.insert(scenarios).values({ ideaId: idea.id, currentVersion: 1, approvedVersion: 1, channels: null });
    await tx.insert(scenarioVersions).values({ ideaId: idea.id, version: 1, content: scenario, origin: "edit" });
    const [piece] = await tx.insert(pieces).values({ ideaId: idea.id, platform, currentVersion: 1 }).returning({ id: pieces.id });
    await tx.insert(pieceVersions).values({ pieceId: piece.id, version: 1, content, origin: "edit", scenarioVersion: 1 });
    const moved = await tx
      .update(studioItems)
      .set({ pieceId: piece.id, updatedAt: new Date() })
      .where(and(eq(studioItems.id, id), sql`${studioItems.pieceId} IS NULL`))
      .returning({ id: studioItems.id });
    if (moved.length === 0) throw new StudioError("This was already sent to publish.");
    return { ideaId: idea.id };
  });
}

/** Drops an item you no longer want to make. A news item goes back to its queue. */
export async function discardItem(db: Db, id: string): Promise<string> {
  const item = await openItem(db, id);
  await db.delete(studioItems).where(eq(studioItems.id, id));
  return item.channel;
}
