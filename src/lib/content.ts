import { pickFor } from "./channels";
import { samplesForEdit } from "./agents/editor/samples";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { agentForPlatform } from "./agents/roster";
import { describeEdit, getTeamSettings, managerCheck, recordOwnerFeedback, recordSignal, saveVerdict } from "./agents/team";
import type { Db } from "./db/client";
import { getDb } from "./db/client";
import {
  footage,
  ideas,
  pieces,
  pieceVersions,
  publications,
  scenarios,
  scenarioVersions,
  scheduledPosts,
  videoRenders,
  type EditPlan,
  type PieceContent,
} from "./db/schema";
import { onePerPost } from "./in-flight";
import { StudioError } from "./errors";
import { languageName, type Language } from "./language";
import { requireProfile } from "./profile";
import { slideBrand, type SlideBrand } from "./slides";
import {
  BODY_LIMITS,
  contentProblem,
  hasImagePlace,
  isPlatform,
  isVideoPlatform,
  MANUAL_POSTING,
  PLATFORM_NAMES,
  postedText,
  slugify,
  uncheckedLinks,
  VIDEO_FORMATS,
  VIDEO_TITLE_LIMIT,
  type Platform,
  type VideoPlatform,
} from "./platforms";
import {
  cleanMoments,
  cleanPlan,
  defaultFraming,
  explainerStyleFor,
  HIGHLIGHT_SECONDS,
  keepRanges,
  keptParts,
  MOMENTS_MIN_CLIP,
  outsideParts,
  partsSeconds,
  pickHighlights,
  SHORT_PLATFORMS,
  simplePlan,
} from "./video/edit";
import { footagePath, isRunning, needsPauses, pausesOf, startProcessing, type Transcriber } from "./video/footage";
import { cleanCoverTitle, coverCandidates, type CoverTitle } from "./video/cover";
import { bestFrameTime, drawCover, frameAt } from "./video/make-cover";
import { readLogo, readPhoto, savePictureBytes } from "./media";
import { generateFromPhoto } from "./ai/image";
import { OFFICE_SCENE_PROMPT } from "./ai/picture-prompt";
import { captionWithTags, parseHashtags } from "./carousel";
import { brandForVideo, renderedFile, renderKey, renderProblem, startRender, type Clip, type DrawCards } from "./video/render";
import { PUBLISHERS } from "./publishers";
import { PublishRejected, type PublishInput, type Publisher } from "./publishers/types";
import { hasPlaceholder } from "./scenario";
import { getScenario, getSibling, requireIdea, writingContext, type StudioDeps } from "./studio";
import type { Feedback, WritingContext } from "./ai/types";
import type { ScenarioContent } from "./db/schema";
import { cleanImage, IMAGE_SIZES, imageAlt, imageProblem, type PostImage } from "./post-image";
import { applyHook, cleanHooks, currentHook, finishHooks, HOOK_COUNT, hookKindOf } from "./hooks";
import { hookRecord } from "./results";

const STALE_PIECE = "This post changed since you opened it. Reload and review the latest version.";
/** A send that never reported back, because the app stopped mid-post, is treated as unknown after this long. */
const STUCK_AFTER_MINUTES = 5;

export type PublishDeps = {
  db: Db;
  publishers: Record<Platform, Publisher>;
  /** Draws the Instagram slides as JPEG images. */
  slideImages: (content: PieceContent, language: Language, brand: SlideBrand) => Promise<Buffer[]>;
  /** Draws a LinkedIn post's or an article's brand image as a JPEG. */
  postImage?: (image: PostImage, language: Language, brand: SlideBrand) => Promise<Buffer>;
};

export async function defaultPublishDeps(): Promise<PublishDeps> {
  const { renderSlides, renderPostImage } = await import("./render");
  return { db: await getDb(), publishers: PUBLISHERS, slideImages: renderSlides, postImage: renderPostImage };
}

function isScenarioApproved(scenario: Awaited<ReturnType<typeof getScenario>>) {
  return scenario !== null && scenario.approvedVersion === scenario.currentVersion;
}


/** The languages of this idea whose scenario is approved, so content can be written in them. */
export async function approvedLanguages(db: Db, idea: { id: string; pairId: string; language: string }) {
  const sibling = await getSibling(db, idea);
  const languages: Language[] = [];
  for (const version of sibling ? [idea, sibling] : [idea]) {
    if (isScenarioApproved(await getScenario(db, version.id))) languages.push(version.language as Language);
  }
  return languages;
}

/**
 * Writes a post for each chosen platform in each chosen language, from that language's approved scenario.
 * Each language needs only its own approval. Posts already written are skipped, so a retry after a
 * partial failure only writes what's missing.
 */
export async function createPieces(
  { db, writer }: StudioDeps,
  ideaId: string,
  platforms: Platform[],
  languages: Language[],
) {
  if (platforms.length === 0) throw new StudioError("Choose at least one platform.");
  if (languages.length === 0) throw new StudioError("Choose at least one language.");
  const idea = await requireIdea(db, ideaId);
  const sibling = await getSibling(db, idea);
  const pair = sibling ? [idea, sibling] : [idea];
  const versions = pair.filter((version) => languages.includes(version.language as Language));
  if (versions.length === 0) throw new StudioError("This idea doesn't have that language yet.");
  for (const version of versions) {
    if (!isScenarioApproved(await getScenario(db, version.id))) {
      throw new StudioError(`Approve the ${languageName(version.language)} scenario before writing content in it.`);
    }
  }

  const existing = await db
    .select({ ideaId: pieces.ideaId, platform: pieces.platform })
    .from(pieces)
    .where(inArray(pieces.ideaId, versions.map((version) => version.id)));
  const exists = (id: string, platform: Platform) =>
    existing.some((row) => row.ideaId === id && row.platform === platform);

  // Both language versions of an article share one web address, even when the second is written later.
  // It comes from the English title when there is one, otherwise from the first title in Latin letters.
  const titles = [...pair].sort((a, b) => Number(b.language === "en") - Number(a.language === "en")).map((version) => version.title);
  const slug = titles.map(slugify).find(Boolean) || `post-${idea.pairId.slice(0, 8)}`;

  const jobs = versions.flatMap((version) =>
    platforms.filter((platform) => !exists(version.id, platform)).map((platform) => ({ version, platform })),
  );
  const { managerEnabled } = await getTeamSettings(db);
  const outcomes = await Promise.allSettled(
    jobs.map(async ({ version, platform }) => {
      const scenario = await getScenario(db, version.id);
      if (!scenario) throw new StudioError("A scenario is missing.");
      const language = version.language as Language;
      const { draft: written, verdict } = await writeChecked(writer, db, managerEnabled, await writingContext(db, language), {
        platform,
        scenario: scenario.current.content,
        sources: version.sources.map(({ title, url }) => ({ title, url })),
        channel: pickFor(scenario.channels, platform),
        finish: (draft) => (platform === "website" ? { ...draft, slug } : draft),
      });
      const content = written;
      let pieceId: string | null = null;
      await db.transaction(async (tx) => {
        const [piece] = await tx
          .insert(pieces)
          .values({ ideaId: version.id, platform, currentVersion: 1 })
          .onConflictDoNothing()
          .returning({ id: pieces.id });
        if (piece) {
          pieceId = piece.id;
          await tx.insert(pieceVersions).values({
            pieceId: piece.id,
            version: 1,
            content,
            origin: "ai",
            scenarioVersion: scenario.currentVersion,
          });
        }
      });
      if (pieceId) {
        await saveVerdict(db, { agent: agentForPlatform(platform), task: platform, language, subject: pieceId, version: 1 }, verdict);
      }
    }),
  );

  const failed = outcomes.filter((outcome) => outcome.status === "rejected");
  if (failed.length > 0) {
    const reason = failed[0].reason;
    if (!(reason instanceof StudioError)) console.error(reason);
    throw new StudioError(
      `${failed.length} of ${jobs.length} posts weren't written. Try again to write only those. ${reason instanceof StudioError ? reason.message : ""}`.trim(),
    );
  }
}

/**
 * The platform's writer drafts the post and the manager checks it. Rules the studio knows, such as
 * length limits and links that didn't come from the search, are checked without an AI request.
 */
async function writeChecked(
  writer: StudioDeps["writer"],
  db: Db,
  enabled: boolean,
  context: WritingContext,
  {
    platform,
    scenario,
    sources,
    channel,
    finish,
  }: {
    platform: Platform;
    scenario: ScenarioContent;
    sources: { title: string; url: string }[];
    /** The angle and brief the scenario writer gave this channel. */
    channel?: { angle: string; brief: string };
    /** Fields the studio adds to the writer's draft, such as the article's web address. */
    finish: (draft: PieceContent) => PieceContent;
  },
) {
  const brief = { platform, scenario, sources, channel };
  // The writer hears which kinds of hook work here, and its three options come back with the post.
  const hooks = await hookRecord(db, platform);
  const written = async (feedback?: Feedback) =>
    finish(finishHooks(platform, await writer.writePiece(context, { ...brief, hookRecord: hooks, feedback })));
  return managerCheck(db, {
    enabled,
    agent: agentForPlatform(platform),
    language: context.language,
    draft: await written(),
    ruleProblem: (draft) => {
      const problem = contentProblem(platform, draft);
      if (problem) return problem;
      if (hasPlaceholder(postedText(platform, draft))) {
        return "It still has text in square brackets. Replace every placeholder with real words from the scenario or sources.";
      }
      const links = uncheckedLinks(draft.body, sources);
      return links.length ? `It links to addresses that aren't in the sources: ${links.join(", ")}. Use only the supplied sources.` : null;
    },
    review: (content) => writer.reviewPiece(context, { ...brief, content }),
    rewrite: (feedback) => written(feedback),
  });
}

/** The parts of a post its writer wrote, for comparing your edit with the draft. */
const WRITTEN_FIELDS = ["body", "title", "excerpt", "tags", "slides", "script"];
const PLAN_FIELDS = ["level", "cut", "tightenPauses", "titleCard", "callouts", "zooms", "highlights", "chapters", "fixes", "endCard"];

/** Every post for one language version of an idea, with its history and publishing state. */
export async function getPieces(db: Db, ideaId: string) {
  const rows = await db.select().from(pieces).where(eq(pieces.ideaId, ideaId)).orderBy(asc(pieces.createdAt));
  return Promise.all(
    rows.map(async (piece) => {
      const versions = await db
        .select()
        .from(pieceVersions)
        .where(eq(pieceVersions.pieceId, piece.id))
        .orderBy(desc(pieceVersions.version));
      const current = versions.find((version) => version.version === piece.currentVersion);
      if (!current) throw new Error(`Post ${piece.id} is missing version ${piece.currentVersion}`);
      const [publication] = await db.select().from(publications).where(eq(publications.pieceId, piece.id));
      return { ...piece, versions, current, publication: publication ?? null };
    }),
  );
}

export type PublishState = "draft" | "sending" | "posted" | "failed" | "unknown";

export function publishState(
  publication: { status: string; updatedAt: Date } | null,
  now = Date.now(),
): PublishState {
  if (!publication) return "draft";
  if (publication.status === "sending" && now - publication.updatedAt.getTime() > STUCK_AFTER_MINUTES * 60_000) {
    return "unknown";
  }
  return publication.status as PublishState;
}

async function requirePiece(db: Db, id: string) {
  const [piece] = await db.select().from(pieces).where(eq(pieces.id, id));
  if (!piece) throw new StudioError("This post no longer exists.");
  if (!isPlatform(piece.platform)) throw new Error(`Unknown platform ${piece.platform}`);
  return { ...piece, platform: piece.platform as Platform };
}

async function pieceVersion(db: Db, pieceId: string, version: number) {
  const [row] = await db
    .select()
    .from(pieceVersions)
    .where(and(eq(pieceVersions.pieceId, pieceId), eq(pieceVersions.version, version)));
  if (!row) throw new StudioError("That version no longer exists.");
  return row;
}

/** Adds a version on top of the one on screen. Text that is or may be live can't be changed from here. */
async function addVersion(
  db: Db,
  pieceId: string,
  basedOn: number,
  content: PieceContent,
  origin: "edit" | "ai-change" | "restore" | "ai",
  scenarioVersion: number,
) {
  const [publication] = await db.select().from(publications).where(eq(publications.pieceId, pieceId));
  if (publication && publication.status !== "failed") {
    throw new StudioError("This post has already been sent, so it can't be changed here.");
  }
  await db.transaction(async (tx) => {
    const moved = await tx
      .update(pieces)
      .set({ currentVersion: sql`${pieces.currentVersion} + 1` })
      .where(and(eq(pieces.id, pieceId), eq(pieces.currentVersion, basedOn)))
      .returning({ version: pieces.currentVersion });
    if (moved.length === 0) throw new StudioError(STALE_PIECE);
    await tx.insert(pieceVersions).values({ pieceId, version: moved[0].version, content, origin, scenarioVersion });
  });
}

export async function savePieceEdit(db: Db, pieceId: string, basedOn: number, content: PieceContent) {
  const old = await pieceVersion(db, pieceId, basedOn);
  // Fields this platform doesn't show are kept, and a post's text can't become an empty save.
  const next = { ...old.content, ...content };
  if (content.edit) {
    // An edit plan can only point at phrases of the clip it was made for.
    const clip = old.content.footage ? await readyClip(db, old.content.footage) : null;
    if (!clip) throw new StudioError("Upload your clip before planning the edit.");
    next.edit = cleanPlan(content.edit, clip.phrases.length);
  }
  if (next.thumbnailAt !== undefined && !(next.thumbnailAt >= 0)) delete next.thumbnailAt;
  await addVersion(db, pieceId, basedOn, next, "edit", old.scenarioVersion);

  const piece = await requirePiece(db, pieceId);
  const language = (await requireIdea(db, piece.ideaId)).language as Language;
  const written = describeEdit(old.content, next, WRITTEN_FIELDS);
  if (written) {
    await recordOwnerFeedback(db, {
      agent: agentForPlatform(piece.platform),
      language,
      kind: "edit",
      subject: pieceId,
      detail: `{OWNER} edited the ${PLATFORM_NAMES[piece.platform]} post themselves. ${written}`,
    });
  }
  // Changes to an edit plan teach the video editor, but only when the plan was the AI's to begin with.
  const plan = old.content.edit && next.edit && describeEdit(old.content.edit, next.edit, PLAN_FIELDS);
  if (plan && old.origin === "ai") {
    await recordOwnerFeedback(db, {
      agent: "editor",
      language,
      kind: "edit",
      subject: pieceId,
      detail: `{OWNER} changed the edit plan for a ${PLATFORM_NAMES[piece.platform]} video. ${plan}`,
    });
  }
}

export const changePieceWithAi = (deps: StudioDeps, pieceId: string, basedOn: number, request: string) =>
  onePerPost(pieceId, () => changePieceWithAiNow(deps, pieceId, basedOn, request));

async function changePieceWithAiNow({ db, writer }: StudioDeps, pieceId: string, basedOn: number, request: string) {
  const piece = await requirePiece(db, pieceId);
  if (piece.currentVersion !== basedOn) throw new StudioError(STALE_PIECE);
  const old = await pieceVersion(db, pieceId, basedOn);
  const idea = await requireIdea(db, piece.ideaId);
  await recordOwnerFeedback(db, {
    agent: agentForPlatform(piece.platform),
    language: idea.language as Language,
    kind: "ai-change",
    subject: pieceId,
    detail: `{OWNER} asked for a change to the ${PLATFORM_NAMES[piece.platform]} post: ${request}`,
  });
  const revised = await writer.revisePiece(await writingContext(db, idea.language as Language), {
    platform: piece.platform,
    content: old.content,
    request,
  });
  await addVersion(db, pieceId, basedOn, { ...old.content, ...revised }, "ai-change", old.scenarioVersion);
}

/** Writes the post again from the scenario as it stands now. */
export const rewritePieceFromScenario = (deps: StudioDeps, pieceId: string, basedOn: number) =>
  onePerPost(pieceId, () => rewritePieceFromScenarioNow(deps, pieceId, basedOn));

async function rewritePieceFromScenarioNow({ db, writer }: StudioDeps, pieceId: string, basedOn: number) {
  const piece = await requirePiece(db, pieceId);
  if (piece.currentVersion !== basedOn) throw new StudioError(STALE_PIECE);
  const idea = await requireIdea(db, piece.ideaId);
  const scenario = await getScenario(db, idea.id);
  if (!scenario || !isScenarioApproved(scenario)) throw new StudioError("Approve the scenario first.");
  const old = await pieceVersion(db, pieceId, basedOn);
  const language = idea.language as Language;
  const { managerEnabled } = await getTeamSettings(db);
  const { draft, verdict } = await writeChecked(writer, db, managerEnabled, await writingContext(db, language), {
    platform: piece.platform,
    scenario: scenario.current.content,
    sources: idea.sources.map(({ title, url }) => ({ title, url })),
    channel: pickFor(scenario.channels, piece.platform),
    // New hooks come with the new draft, and none of them is your pick yet.
    finish: (written) => ({ ...old.content, ...written, hookChosen: false }),
  });
  await addVersion(db, pieceId, basedOn, draft, "ai", scenario.currentVersion);
  await saveVerdict(
    db,
    { agent: agentForPlatform(piece.platform), task: piece.platform, language, subject: pieceId, version: basedOn + 1 },
    verdict,
  );
}

/** Adds or removes the Instagram cover photo, as a new version. */
export async function setPiecePhoto(db: Db, pieceId: string, basedOn: number, photo: string | null) {
  const piece = await requirePiece(db, pieceId);
  if (piece.platform !== "instagram") throw new StudioError("Only Instagram posts have a cover photo.");
  const old = await pieceVersion(db, pieceId, basedOn);
  const { photo: _previous, ...rest } = old.content;
  await addVersion(db, pieceId, basedOn, photo ? { ...rest, photo } : rest, "edit", old.scenarioVersion);
}

/** The brand image that goes out with this post, when its platform sends one. */
export function imageOf(platform: Platform, content: PieceContent): PostImage | null {
  return hasImagePlace(platform) && content.image ? content.image : null;
}

/** Adds, changes or removes a post's or an article's brand image, as a new version. */
export async function setPieceImage(db: Db, pieceId: string, basedOn: number, value: unknown) {
  const piece = await requirePiece(db, pieceId);
  if (!hasImagePlace(piece.platform)) {
    throw new StudioError("Only LinkedIn and Telegram posts and website articles have a brand image.");
  }
  const old = await pieceVersion(db, pieceId, basedOn);
  const { image: _previous, ...rest } = old.content;
  if (value === null) {
    await addVersion(db, pieceId, basedOn, rest, "edit", old.scenarioVersion);
    return;
  }
  const image = cleanImage(value);
  if (!image) throw new StudioError("The image couldn't be read. Reload and try again.");
  const problem = imageProblem(image);
  if (problem) throw new StudioError(problem);
  await addVersion(db, pieceId, basedOn, { ...rest, image }, "edit", old.scenarioVersion);
}

/**
 * Opens the post with one of its hooks, as a new version. The writer and the coach hear which kind
 * you chose over which, so the team learns what kind of opening you prefer.
 */
export async function pickHook(db: Db, pieceId: string, basedOn: number, index: number) {
  const piece = await requirePiece(db, pieceId);
  if (piece.currentVersion !== basedOn) throw new StudioError(STALE_PIECE);
  const old = await pieceVersion(db, pieceId, basedOn);
  const options = old.content.hooks ?? [];
  const chosen = options[index];
  if (!chosen) throw new StudioError("That hook is no longer there. Reload and try again.");
  const next = { ...applyHook(piece.platform, old.content, chosen.text), hookChosen: true };
  const problem = contentProblem(piece.platform, next);
  if (problem) throw new StudioError(problem);
  await addVersion(db, pieceId, basedOn, next, "edit", old.scenarioVersion);

  const others = options.filter((_, at) => at !== index).map((option) => `${option.kind}: "${option.text}"`);
  await recordSignal(db, {
    agent: agentForPlatform(piece.platform),
    language: (await requireIdea(db, piece.ideaId)).language as Language,
    kind: "hook-pick",
    detail: `{OWNER} picked the ${chosen.kind} hook for a ${PLATFORM_NAMES[piece.platform]} post: "${chosen.text}". They passed over ${others.join(" and ") || "no other"}.`,
  });
}

/** Three new hooks for a post, such as one written before posts came with hooks. The post isn't changed. */
export async function suggestHooks({ db, writer }: StudioDeps, pieceId: string, basedOn: number) {
  const piece = await requirePiece(db, pieceId);
  if (piece.currentVersion !== basedOn) throw new StudioError(STALE_PIECE);
  const old = await pieceVersion(db, pieceId, basedOn);
  const idea = await requireIdea(db, piece.ideaId);
  const raw = await writer.writeHooks(await writingContext(db, idea.language as Language), {
    platform: piece.platform,
    content: old.content,
    hookRecord: await hookRecord(db, piece.platform),
  });
  const now = currentHook(piece.platform, old.content).toLowerCase();
  const fresh = cleanHooks(piece.platform, raw).filter((option) => option.text.toLowerCase() !== now);
  if (fresh.length < 2) throw new StudioError("The writer didn't come back with usable hooks. Try again.");
  // The opening you have now stays one of the choices when it was one of the old ones, beside up to three new ones.
  const kept = old.content.hooks?.find((option) => option.kind === hookKindOf(piece.platform, old.content));
  const hooks = kept ? [kept, ...fresh.filter((option) => option.kind !== kept.kind)].slice(0, HOOK_COUNT + 1) : fresh;
  await addVersion(db, pieceId, basedOn, { ...old.content, hooks }, "ai-change", old.scenarioVersion);
}

export async function restorePieceVersion(db: Db, pieceId: string, basedOn: number, version: number) {
  const old = await pieceVersion(db, pieceId, version);
  await addVersion(db, pieceId, basedOn, old.content, "restore", old.scenarioVersion);
}

/** Both languages of an article must share a web address, or the website can't link them to each other. */
async function requireMatchingSlug(db: Db, ideaId: string, slug: string | undefined) {
  const idea = await requireIdea(db, ideaId);
  const sibling = await getSibling(db, idea);
  if (!sibling) return;
  const [other] = await db
    .select({ content: pieceVersions.content })
    .from(pieces)
    .innerJoin(
      pieceVersions,
      and(eq(pieceVersions.pieceId, pieces.id), eq(pieceVersions.version, pieces.currentVersion)),
    )
    .where(and(eq(pieces.ideaId, sibling.id), eq(pieces.platform, "website")));
  if (other && other.content.slug !== slug) {
    throw new StudioError(`Use the same web address in both languages. The other version uses "${other.content.slug}".`);
  }
}

/**
 * Your single click: approves exactly this version and posts it.
 *
 * The attempt is recorded before anything is sent, so a double click or a second tab can't post twice.
 * After a lost connection the outcome is unknown, and nothing is sent again until you have checked
 * the platform and says it didn't post.
 */
/**
 * Everything that must be true before a version can go out, whether now or at a scheduled time.
 * Throws the reason when it can't.
 */
export async function checkPostable({ db, publishers }: Pick<PublishDeps, "db" | "publishers">, pieceId: string, version: number) {
  const piece = await requirePiece(db, pieceId);
  if (piece.currentVersion !== version) throw new StudioError(STALE_PIECE);
  const { content } = await pieceVersion(db, pieceId, version);

  if (hasPlaceholder(postedText(piece.platform, content))) throw new StudioError("Replace the text in square brackets, save, then post.");
  const problem = contentProblem(piece.platform, content);
  if (problem) throw new StudioError(problem);
  if (piece.platform === "website") await requireMatchingSlug(db, piece.ideaId, content.slug);

  if (isVideoPlatform(piece.platform)) {
    throw new StudioError("Videos are posted by hand for now: download the video, post it, then record it here.");
  }
  const publisher = publishers[piece.platform];
  const missing = publisher.missingSettings();
  if (missing.length > 0) {
    throw new StudioError(`Add ${missing.join(" and ")} to .env.local, then restart the app, to post to ${PLATFORM_NAMES[piece.platform]}.`);
  }
  return { piece, content, publisher };
}

/** What a publisher gets for one version: the content and the callbacks that draw its images. */
export async function publishInput(
  { db, slideImages, postImage }: Pick<PublishDeps, "db" | "slideImages" | "postImage">,
  piece: { id: string; platform: Platform },
  idea: { language: string },
  content: PieceContent,
  version: number,
): Promise<PublishInput> {
  const language = idea.language as Language;
  const profile = await requireProfile(db);
  return {
    language,
    content,
    key: `${piece.id}-v${version}`,
    images: () => slideImages(content, language, slideBrand(profile)),
    image: async () => {
      const image = imageOf(piece.platform, content);
      if (!image) return null;
      const draw = postImage ?? (await import("./render")).renderPostImage;
      const { width, height } = IMAGE_SIZES[image.size];
      try {
        return { jpeg: await draw(image, language, slideBrand(profile)), alt: imageAlt(image), width, height };
      } catch (error) {
        // Drawing happens before anything is sent, so the post certainly didn't go out.
        throw new PublishRejected(error instanceof StudioError ? error.message : "The post's image couldn't be made, so nothing was posted.");
      }
    },
    profile,
  };
}

export async function approveAndPublish(
  { db, publishers, slideImages, postImage }: PublishDeps,
  pieceId: string,
  version: number,
  { checkedNotPosted = false, draftId }: { checkedNotPosted?: boolean; draftId?: string } = {},
) {
  const { piece, content, publisher } = await checkPostable({ db, publishers }, pieceId, version);
  if (draftId && !publisher.releaseDraft) throw new StudioError("This platform has no drafts to release.");

  const claimed = await db
    .insert(publications)
    .values({ pieceId, version, status: "sending" })
    .onConflictDoUpdate({
      target: publications.pieceId,
      set: { version, status: "sending", error: null, updatedAt: new Date() },
      where: sql`${publications.status} = 'failed' OR (${checkedNotPosted} AND (${publications.status} = 'unknown' OR (${publications.status} = 'sending' AND ${publications.updatedAt} < now() - make_interval(mins => ${STUCK_AFTER_MINUTES}))))`,
    })
    .returning({ pieceId: publications.pieceId });
  if (claimed.length === 0) {
    const [current] = await db.select().from(publications).where(eq(publications.pieceId, pieceId));
    throw new StudioError(
      current?.status === "posted"
        ? "This post is already live."
        : "This post may already have gone out. Check the platform first, then choose what happened.",
    );
  }

  const idea = await requireIdea(db, piece.ideaId);
  const finish = (fields: Partial<typeof publications.$inferInsert>) =>
    db
      .update(publications)
      .set({ ...fields, updatedAt: new Date() })
      .where(eq(publications.pieceId, pieceId));
  try {
    // An approved draft on the platform is released as it is; otherwise the post is sent now.
    const { externalId, url } = draftId
      ? await publisher.releaseDraft!(draftId)
      : await publisher.publish(await publishInput({ db, slideImages, postImage }, piece, idea, content, version));
    await finish({ status: "posted", externalId, url, postedAt: new Date(), error: null });
    // Posted by hand before its time, so there's nothing left to schedule.
    await db.delete(scheduledPosts).where(eq(scheduledPosts.pieceId, pieceId));
  } catch (error) {
    if (error instanceof PublishRejected) {
      await finish({ status: "failed", error: error.message });
    } else {
      console.error(`Posting to ${piece.platform} ended with an unknown result:`, error);
      await finish({
        status: "unknown",
        error: `The connection to ${PLATFORM_NAMES[piece.platform]} was lost before it confirmed the post.`,
      });
    }
  }
}

/** Whether the studio can delete this live post from its network itself, rather than you doing it there. */
export function canDeleteLive(
  publisher: Publisher,
  publication: { status: string; externalId: string | null } | null | undefined,
): boolean {
  return Boolean(publication?.externalId && publisher.unpublish && publisher.canUnpublish?.());
}

/**
 * You changed your mind about posting this on its network: the post leaves this idea, with its
 * versions, schedule and results. A live post is deleted from the network first when the studio
 * can do that itself. Otherwise you delete it there and confirm with byHand.
 */
export async function removePiece(
  { db, publishers }: Pick<PublishDeps, "db" | "publishers">,
  pieceId: string,
  { byHand = false }: { byHand?: boolean } = {},
) {
  const piece = await requirePiece(db, pieceId);
  const [publication] = await db.select().from(publications).where(eq(publications.pieceId, pieceId));
  const [schedule] = await db.select().from(scheduledPosts).where(eq(scheduledPosts.pieceId, pieceId));
  const state = publication ? publishState(publication) : "draft";
  if (state === "sending" || schedule?.status === "sending") {
    throw new StudioError("This post is being sent right now. Wait a minute, then remove it.");
  }

  // Posted, or possibly posted: it has to come off the network before it leaves the studio.
  if ((state === "posted" || state === "unknown") && !byHand) {
    const publisher = publishers[piece.platform];
    if (!canDeleteLive(publisher, publication)) {
      throw new StudioError(
        `The studio can't delete posts from ${PLATFORM_NAMES[piece.platform]}. Delete it there yourself, then choose "I deleted it there".`,
      );
    }
    try {
      await publisher.unpublish!(publication!.externalId!);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new StudioError(`${reason} Then choose "I deleted it there".`);
    }
  }

  // Versions, publication, schedule and results go with it.
  await db.delete(pieces).where(eq(pieces.id, pieceId));
}

/** You checked the platform and found the post is live. */
export async function markPosted(db: Db, pieceId: string) {
  const [publication] = await db.select().from(publications).where(eq(publications.pieceId, pieceId));
  if (!publication || publishState(publication) !== "unknown") {
    throw new StudioError("This post isn't waiting for a check.");
  }
  await db
    .update(publications)
    .set({ status: "posted", postedAt: new Date(), error: null, updatedAt: new Date() })
    .where(eq(publications.pieceId, pieceId));
}

/**
 * You copied this exact version, posted it yourself, and records it here.
 * The same checks as one-click posting apply, and a post can only be recorded once.
 */
export async function markPostedByHand(db: Db, pieceId: string, version: number, link = "") {
  const piece = await requirePiece(db, pieceId);
  const manual = MANUAL_POSTING[piece.platform];
  if (!manual) {
    throw new StudioError(`Posts to ${PLATFORM_NAMES[piece.platform]} can't be recorded by hand.`);
  }
  if (piece.currentVersion !== version) throw new StudioError(STALE_PIECE);
  const { content } = await pieceVersion(db, pieceId, version);
  if (hasPlaceholder(postedText(piece.platform, content))) throw new StudioError("Replace the text in square brackets, save, then post.");
  const problem = contentProblem(piece.platform, content);
  if (problem) throw new StudioError(problem);

  if (isVideoPlatform(piece.platform)) {
    const idea = await requireIdea(db, piece.ideaId);
    const clip = content.footage ? await readyClip(db, content.footage) : null;
    const problem = renderProblem(piece.platform, content, clip);
    if (problem) throw new StudioError(problem);
    const key = renderKey(piece.platform, idea.language, clip!.id, content, await brandForVideo(db, idea.language));
    const [render] = await db.select().from(videoRenders).where(eq(videoRenders.key, key));
    if (render?.status !== "ready" || !(await renderedFile(key))) {
      throw new StudioError("Make the video from this version first, then post it.");
    }
  }

  const url = link.trim() || null;
  if (url) {
    let host = "";
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:") host = parsed.hostname;
    } catch {}
    if (!manual.hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) {
      throw new StudioError(
        `The link should be the ${PLATFORM_NAMES[piece.platform].replace(/ carousel$/, "")} address of your post, starting with https://www.${manual.hosts[0]}/`,
      );
    }
  }

  const recorded = await db
    .insert(publications)
    .values({ pieceId, version, status: "posted", url, postedAt: new Date() })
    .onConflictDoUpdate({
      target: publications.pieceId,
      set: { version, status: "posted", url, error: null, postedAt: new Date(), updatedAt: new Date() },
      where: sql`${publications.status} = 'failed'`,
    })
    .returning({ pieceId: publications.pieceId });
  if (recorded.length === 0) throw new StudioError("This post is already recorded as sent.");
}

// ---- Video ----

export async function readyClip(db: Db, id: string): Promise<Clip | null> {
  let [clip] = await db.select().from(footage).where(eq(footage.id, id));
  if (!clip || clip.status !== "ready" || !clip.phrases || !clip.duration || !clip.width || !clip.height) return null;
  if (needsPauses({ ...clip, phrases: clip.phrases })) {
    // Read before the studio measured its pauses or placed piled words: done once, then read again.
    await pausesOf(db, { ...clip, duration: clip.duration, phrases: clip.phrases });
    [clip] = await db.select().from(footage).where(eq(footage.id, id));
  }
  return { id: clip.id, file: clip.file, duration: clip.duration!, width: clip.width!, height: clip.height!, phrases: clip.phrases!, silences: clip.pauses ?? [] };
}

async function requireVideoPiece(db: Db, pieceId: string) {
  const piece = await requirePiece(db, pieceId);
  if (!isVideoPlatform(piece.platform)) throw new StudioError("Only videos have a clip.");
  const idea = await requireIdea(db, piece.ideaId);
  return { ...piece, platform: piece.platform as VideoPlatform, idea, language: idea.language as Language };
}

/** Records an uploaded clip, uses it for this video as a new version, and starts reading it. */
export async function addFootage(
  db: Db,
  pieceId: string,
  basedOn: number,
  upload: { file: string; originalName: string; size: number },
  transcribe?: Transcriber,
) {
  const piece = await requireVideoPiece(db, pieceId);
  if (piece.currentVersion !== basedOn) throw new StudioError(STALE_PIECE);
  const [clip] = await db
    .insert(footage)
    .values({
      pairId: piece.idea.pairId,
      language: piece.language,
      file: upload.file,
      originalName: upload.originalName.slice(0, 200),
      size: upload.size,
      status: "processing",
      stage: "reading",
    })
    .returning({ id: footage.id });
  await useFootage(db, pieceId, basedOn, clip.id);
  startProcessing(db, clip.id, transcribe);
  return clip.id;
}

/** Uses a clip for this video. The old edit plan pointed at the old clip, so it's dropped. */
export async function useFootage(db: Db, pieceId: string, basedOn: number, footageId: string) {
  const piece = await requireVideoPiece(db, pieceId);
  const [clip] = await db.select().from(footage).where(eq(footage.id, footageId));
  if (!clip || clip.pairId !== piece.idea.pairId || clip.language !== piece.language) {
    throw new StudioError("That clip isn't one of this idea's clips in this language.");
  }
  const old = await pieceVersion(db, pieceId, basedOn);
  // A different clip has different phrases, so the moments and the part kept no longer apply either.
  const { edit: _edit, thumbnailAt: _at, moments: _moments, window: _window, parts: _parts, ...rest } = old.content;
  await addVersion(db, pieceId, basedOn, { ...rest, footage: footageId }, "edit", old.scenarioVersion);
}

/** Reads a clip again after it failed or was interrupted. */
export async function retryFootage(db: Db, footageId: string, transcribe?: Transcriber) {
  const [clip] = await db.select().from(footage).where(eq(footage.id, footageId));
  if (!clip) throw new StudioError("That clip no longer exists.");
  if (clip.status === "ready") return;
  if (clip.status === "processing" && isRunning(`footage:${footageId}`)) return;
  await db.update(footage).set({ status: "processing", stage: "reading", error: null, updatedAt: new Date() }).where(eq(footage.id, footageId));
  startProcessing(db, footageId, transcribe);
}

/**
 * Plans the edit for this clip as a new version: by the AI, which reads the transcript and decides
 * how much editing the clip needs, or as a simple plan that keeps everything.
 */
export async function planVideoEdit(
  { db, writer }: StudioDeps,
  pieceId: string,
  basedOn: number,
  mode: "ai" | "simple",
  request = "",
) {
  const piece = await requireVideoPiece(db, pieceId);
  if (piece.currentVersion !== basedOn) throw new StudioError(STALE_PIECE);
  const old = await pieceVersion(db, pieceId, basedOn);
  const clip = old.content.footage ? await readyClip(db, old.content.footage) : null;
  if (!clip) throw new StudioError("Wait until your clip is ready, then plan the edit.");
  // A short video cut from a longer clip keeps only its parts: the rest is always cut.
  const parts = keptParts(old.content);
  const outside = parts ? outsideParts(parts, clip.phrases.length) : [];
  const base: EditPlan = {
    ...simplePlan(old.content.title ?? ""),
    framing: defaultFraming(piece.platform, clip.width, clip.height),
    cut: outside,
  };
  let plan = base;
  if (mode === "ai") {
    const proposal = await writer.planEdit(await writingContext(db, piece.language), {
      platform: piece.platform,
      title: old.content.title ?? "",
      script: old.content.script ?? [],
      phrases: clip.phrases
        .map((phrase, number) => ({ number, start: phrase.start, end: phrase.end, text: phrase.text }))
        .filter((phrase) => !outside.includes(phrase.number)),
      duration: parts ? partsSeconds(parts, clip.phrases) : clip.duration,
      samples: await samplesForEdit(db, piece.platform),
      // What you wrote in the Reels tab about what goes beside what comes first, then any request now.
      request: [old.content.editBrief ? `Edit brief from the owner: ${old.content.editBrief}` : "", request.trim()].filter(Boolean).join("\n").slice(0, 2000),
    });
    const { explainers = [], ...rest } = proposal;
    plan = {
      ...base,
      ...rest,
      cut: [...new Set([...outside, ...rest.cut])].sort((a, b) => a - b),
      chapters: piece.platform === "youtube" ? proposal.chapters : [],
      explainers: explainers.map((item) => ({
        phrase: item.from,
        until: item.to,
        mode: item.mode,
        scene: { kind: item.kind, say: "", heading: item.heading, text: item.text, items: item.items },
      })),
      explainerStyle: explainerStyleFor(request, old.content.edit?.explainerStyle),
    };
  }
  // An opening or closing card you asked for in the Reels tab always shows.
  const title = old.content.title?.trim() ?? "";
  if (old.content.intro && title) plan = { ...plan, titleCard: title };
  if (old.content.outro) plan = { ...plan, endCard: true };
  // A flashback line chosen in the Reels tab plays first, before the video begins.
  if (old.content.flashback) plan = { ...plan, flashback: old.content.flashback };
  await addVersion(db, pieceId, basedOn, { ...old.content, edit: cleanPlan(plan, clip.phrases.length) }, mode === "ai" ? "ai" : "edit", old.scenarioVersion);
}

/**
 * Finds the parts of a long clip that work as short videos of their own, and keeps them on this
 * version, so they can be made into a Reel, a Short or a LinkedIn video with one click.
 */
export async function findClipMoments({ db, writer }: StudioDeps, pieceId: string, basedOn: number) {
  const piece = await requireVideoPiece(db, pieceId);
  if (piece.currentVersion !== basedOn) throw new StudioError(STALE_PIECE);
  const old = await pieceVersion(db, pieceId, basedOn);
  const clip = old.content.footage ? await readyClip(db, old.content.footage) : null;
  if (!clip) throw new StudioError("Wait until your clip is ready, then look for its best moments.");
  if (clip.duration < MOMENTS_MIN_CLIP) throw new StudioError("This clip is already short. Moments are for clips longer than a minute.");
  const proposal = await writer.findMoments(await writingContext(db, piece.language), {
    title: old.content.title ?? piece.idea.title,
    phrases: clip.phrases.map((phrase, number) => ({ number, start: phrase.start, end: phrase.end, text: phrase.text })),
    duration: clip.duration,
  });
  const moments = cleanMoments(proposal.moments, clip.phrases);
  if (moments.length === 0) throw new StudioError("The editor didn't find a part that works on its own. Try again, or cut one by hand.");
  await addVersion(db, pieceId, basedOn, { ...old.content, moments }, "ai", old.scenarioVersion);
}

/**
 * The network a short video from a long clip goes to: a Reel, a Short or a LinkedIn video. It can be
 * the clip's own post, when a Reel's long take should become a short Reel.
 */
function shortTarget(target: string): VideoPlatform {
  if (!SHORT_PLATFORMS.includes(target as VideoPlatform)) {
    throw new StudioError("Choose a Reel, a Short or a LinkedIn video.");
  }
  return target as VideoPlatform;
}

/**
 * Puts a short video cut from a long clip on its network: the same clip, with everything outside
 * its parts cut. When that network already has a video for this idea, this becomes its new
 * version, so nothing you wrote is lost; a posted one is never changed.
 */
async function placeShort(
  db: Db,
  source: { id: string; ideaId: string },
  platform: VideoPlatform,
  clip: Clip,
  short: { title: string; body: string; window?: { from: number; to: number }; parts?: { from: number; to: number }[] },
  scenarioVersion: number,
) {
  const cut = outsideParts(keptParts(short) ?? [], clip.phrases.length);
  const content: PieceContent = {
    ...short,
    title: short.title.slice(0, VIDEO_TITLE_LIMIT),
    footage: clip.id,
    // A short video is tight: its long pauses are taken out from the start.
    edit: cleanPlan({ ...simplePlan(short.title), tightenPauses: true, framing: defaultFraming(platform, clip.width, clip.height), cut }, clip.phrases.length),
  };
  const [existing] = await db.select().from(pieces).where(and(eq(pieces.ideaId, source.ideaId), eq(pieces.platform, platform)));
  if (existing) {
    const current = await pieceVersion(db, existing.id, existing.currentVersion);
    const { moments: _moments, thumbnailAt: _at, window: _window, parts: _parts, ...kept } = current.content;
    // Shortening a post's own clip keeps the title and caption you wrote for it.
    const own = existing.id === source.id ? { title: kept.title ?? content.title, body: kept.body || content.body } : {};
    await addVersion(db, existing.id, existing.currentVersion, { ...kept, ...content, ...own }, "edit", current.scenarioVersion);
    return { ideaId: source.ideaId, pieceId: existing.id, platform };
  }
  const made = await db.transaction(async (tx) => {
    const [piece] = await tx.insert(pieces).values({ ideaId: source.ideaId, platform, currentVersion: 1 }).returning({ id: pieces.id });
    await tx.insert(pieceVersions).values({ pieceId: piece.id, version: 1, content, origin: "edit", scenarioVersion });
    return piece.id;
  });
  return { ideaId: source.ideaId, pieceId: made, platform };
}

/** Makes one moment of a long clip into a short video on another network, its title and caption from the moment. */
export async function makeShortFromMoment(db: Db, pieceId: string, version: number, index: number, target: string) {
  const source = await requireVideoPiece(db, pieceId);
  if (source.currentVersion !== version) throw new StudioError(STALE_PIECE);
  const platform = shortTarget(target);
  const { content, scenarioVersion } = await pieceVersion(db, pieceId, version);
  const moment = content.moments?.[index];
  const clip = content.footage ? await readyClip(db, content.footage) : null;
  if (!moment || !clip || moment.to >= clip.phrases.length) throw new StudioError("That moment is no longer there. Reload and try again.");
  return placeShort(
    db,
    source,
    platform,
    clip,
    { title: moment.title, body: moment.hook || moment.title, window: { from: moment.from, to: moment.to } },
    scenarioVersion,
  );
}

/**
 * Makes one short video of a long clip's main moments, about `seconds` long: the editor chooses
 * and scores the parts, and the studio keeps the strongest that fit, in the clip's order, so the
 * video is never longer than asked.
 */
export async function makeHighlights({ db, writer }: StudioDeps, pieceId: string, version: number, target: string, seconds: number) {
  const source = await requireVideoPiece(db, pieceId);
  if (source.currentVersion !== version) throw new StudioError(STALE_PIECE);
  const platform = shortTarget(target);
  const { content, scenarioVersion } = await pieceVersion(db, pieceId, version);
  const clip = content.footage ? await readyClip(db, content.footage) : null;
  if (!clip) throw new StudioError("Wait until your clip is ready, then make its main moments.");
  if (clip.duration < MOMENTS_MIN_CLIP) throw new StudioError("This clip is already short. Moments are for clips longer than a minute.");
  const limit = Math.min(VIDEO_FORMATS[platform].maxSeconds, clip.duration);
  const length = Math.round(Math.min(limit, Math.max(HIGHLIGHT_SECONDS.min, Number.isFinite(seconds) ? seconds : HIGHLIGHT_SECONDS.default)));
  const proposal = await writer.findMoments(await writingContext(db, source.language), {
    title: content.title ?? source.idea.title,
    phrases: clip.phrases.map((phrase, number) => ({ number, start: phrase.start, end: phrase.end, text: phrase.text })),
    duration: clip.duration,
    highlights: length,
  });
  const picked = pickHighlights(proposal.moments, clip.phrases, length);
  if (picked.length === 0) throw new StudioError("The editor didn't find main moments that fit. Try again, or allow a little more time.");
  const lead = [...picked].sort((a, b) => b.score - a.score)[0];
  return placeShort(
    db,
    source,
    platform,
    clip,
    { title: content.title || lead.title, body: lead.hook || lead.title, parts: picked.map(({ from, to }) => ({ from, to })) },
    scenarioVersion,
  );
}

/**
 * Lets a short video of one moment or the main moments use the whole clip again, as a new
 * version, so the editor can choose from all of it. The edit is left out, because it only kept those parts.
 */
export async function useWholeClip(db: Db, pieceId: string, basedOn: number) {
  await requireVideoPiece(db, pieceId);
  const old = await pieceVersion(db, pieceId, basedOn);
  if (!keptParts(old.content)) return;
  const { window: _window, parts: _parts, edit: _edit, thumbnailAt: _at, ...rest } = old.content;
  await addVersion(db, pieceId, basedOn, rest, "edit", old.scenarioVersion);
}

/**
 * Before a video is made, writes whatever post text is still empty (the caption, and the cover text or
 * title) from what is said in the parts the video keeps, as a new version. Text you wrote is never
 * touched. The cover text goes into the video, so this happens before it is made, not after.
 * Returns the version to make the video from. If the writer can't help, the video is made anyway.
 */
export async function fillVideoText({ db, writer }: StudioDeps, pieceId: string, version: number): Promise<number> {
  const piece = await requireVideoPiece(db, pieceId);
  if (piece.currentVersion !== version) throw new StudioError(STALE_PIECE);
  const old = await pieceVersion(db, pieceId, version);
  const needsBody = !old.content.body.trim();
  const needsTitle = !old.content.title?.trim();
  if (!needsBody && !needsTitle) return version;
  const clip = old.content.footage ? await readyClip(db, old.content.footage) : null;
  if (!clip) return version;
  const spoken = spokenText(old.content, clip);
  if (!spoken) return version;
  const missing = [needsTitle && "the title (the cover text)", needsBody && "the body (the caption)"].filter(Boolean).join(" and ");
  let written: PieceContent;
  try {
    written = await writer.revisePiece(await writingContext(db, piece.language), {
      platform: piece.platform,
      content: { title: old.content.title ?? "", body: old.content.body, ...(old.content.tags ? { tags: old.content.tags } : {}) },
      request: `The video is filmed. Write ${missing} from what is said in it, in the language it is spoken in, following this platform's rules. Keep every other field exactly as it is.\n<spoken>${spoken}</spoken>`,
    });
  } catch {
    return version;
  }
  const title = needsTitle ? (written.title ?? "").trim().slice(0, VIDEO_TITLE_LIMIT) : old.content.title;
  const body = needsBody ? (written.body ?? "").trim().slice(0, BODY_LIMITS[piece.platform]) : old.content.body;
  if (title === old.content.title && body === old.content.body) return version;
  await addVersion(db, pieceId, version, { ...old.content, title, body }, "ai", old.scenarioVersion);
  return version + 1;
}

/** The words kept in the finished video, with the editor's corrections, in the order they are said. */
function spokenText(content: PieceContent, clip: Clip): string {
  const cut = new Set(content.edit?.cut ?? outsideParts(keptParts(content) ?? [], clip.phrases.length));
  const fixes = new Map((content.edit?.fixes ?? []).map((fix) => [fix.phrase, fix.text]));
  return clip.phrases
    .map((phrase, number) => (cut.has(number) ? "" : (fixes.get(number) ?? phrase.text).trim()))
    .filter(Boolean)
    .join(" ")
    .slice(0, 8000);
}

/** The content of one version of a post. */
export async function currentContent(db: Db, pieceId: string, version: number): Promise<PieceContent> {
  return (await pieceVersion(db, pieceId, version)).content;
}

/** Hashtags kept under a cover-made caption: a short, specific set. */
export const VIDEO_HASHTAGS = 5;

async function editedVideo(db: Db, pieceId: string, version: number) {
  const piece = await requireVideoPiece(db, pieceId);
  if (piece.currentVersion !== version) throw new StudioError(STALE_PIECE);
  const { width, height } = VIDEO_FORMATS[piece.platform];
  if (width > height) throw new StudioError("This cover is made for vertical videos.");
  const old = await pieceVersion(db, pieceId, version);
  const clip = old.content.footage ? await readyClip(db, old.content.footage) : null;
  if (!clip) throw new StudioError("Upload your clip first.");
  if (!old.content.edit) throw new StudioError("Plan the edit first.");
  return { piece, old, clip, plan: old.content.edit };
}

/** Puts you in your office: a new picture made from your photo or frame. Returns its file name. */
export type MakeScene = (picture: { bytes: Buffer; type: string }) => Promise<string>;
const officeScene: MakeScene = (picture) => generateFromPhoto(picture, OFFICE_SCENE_PROMPT);

/**
 * Draws the cover over your photo, or over the best frame of the edited video when there is no photo,
 * with your logo. With `office`, the photo or frame is first turned into you in your office; that
 * picture is kept, so changing only the title draws on it again instead of making another.
 */
async function drawVideoCover(
  db: Db,
  input: {
    language: Language;
    clip: Clip;
    content: PieceContent;
    plan: NonNullable<PieceContent["edit"]>;
    title: CoverTitle;
    photo: string | null;
    office: boolean;
  },
  draw?: DrawCards,
  makeScene: MakeScene = officeScene,
) {
  const { clip, plan, title, photo, office } = input;
  const source = footagePath(clip.file);
  if (!source) throw new StudioError("The clip's file is missing. Upload it again.");
  let picture: { bytes: Buffer; type: string } | null;
  let frame: number | null = null;
  if (photo) {
    picture = await readPhoto(photo);
    if (!picture) throw new StudioError("That photo is gone. Upload it again.");
  } else {
    frame = input.content.videoCover?.frameAt ?? null;
    if (frame === null) {
      const ranges = keepRanges(clip.phrases, plan, clip.duration, clip.silences);
      const cut = new Set([...plan.cut, ...outsideParts(keptParts(input.content) ?? [], clip.phrases.length)]);
      frame = (await bestFrameTime(source, coverCandidates(clip.phrases, cut, ranges))) ?? Math.min(2, clip.duration / 3);
    }
    picture = { bytes: await frameAt(source, frame), type: "image/jpeg" };
  }
  let scene: { from: string; file: string } | null = null;
  if (office) {
    const from = photo ?? `frame:${frame!.toFixed(2)}`;
    const kept = input.content.videoCover?.scene;
    const keptPicture = kept && kept.from === from ? await readPhoto(kept.file) : null;
    if (kept && keptPicture) {
      scene = kept;
      picture = keptPicture;
    } else {
      const file = await makeScene(picture);
      const made = await readPhoto(file);
      if (!made) throw new StudioError("The office picture couldn't be kept. Try again.");
      scene = { from, file };
      picture = made;
    }
  }
  const brand = await brandForVideo(db, input.language);
  const bytes = await drawCover({ title, picture, logo: await readLogo(), language: input.language, brand }, draw);
  return { photo, frameAt: frame, office, scene, file: await savePictureBytes(bytes, "image/jpeg") };
}

/**
 * After the edit: the cover titles, the caption and the hashtags are written from what is said in the
 * finished video, and the cover is drawn on your photo or the video's best frame, in your office
 * unless you turn that off. Replaces the caption on screen, so it is a new version you can still
 * change or undo.
 */
export async function writeFromVideo(
  { db, writer }: StudioDeps,
  pieceId: string,
  version: number,
  options: { request?: string; photo?: string | null; office?: boolean } = {},
  draw?: DrawCards,
  makeScene?: MakeScene,
): Promise<number> {
  const { piece, old, clip, plan } = await editedVideo(db, pieceId, version);
  const spoken = spokenText(old.content, clip);
  if (!spoken) throw new StudioError("The edit keeps no speech, so there is nothing to write from.");
  const request = options.request?.trim() ?? "";
  const written = await writer.writeVideoPackage(await writingContext(db, piece.language), {
    platform: piece.platform,
    title: old.content.title ?? "",
    spoken,
    script: old.content.script ?? null,
    request,
  });
  const titles = written.covers.map((cover) => cleanCoverTitle(cover)).filter((cover): cover is CoverTitle => cover !== null).slice(0, 3);
  if (titles.length === 0) throw new StudioError("No cover title came back. Please try again.");
  const tags = parseHashtags(written.hashtags.join(" ")).tags.slice(0, VIDEO_HASHTAGS);
  const room = BODY_LIMITS[piece.platform] - captionWithTags("", tags).length - 2;
  const caption = written.caption.trim().slice(0, Math.max(0, room)).trim();
  if (!caption) throw new StudioError("No caption came back. Please try again.");
  const photo = options.photo !== undefined ? options.photo : (old.content.videoCover?.photo ?? null);
  const office = options.office ?? old.content.videoCover?.office ?? true;
  const drawn = await drawVideoCover(db, { language: piece.language, clip, content: old.content, plan, title: titles[0], photo, office }, draw, makeScene);
  if (request) {
    await recordOwnerFeedback(db, {
      agent: agentForPlatform(piece.platform),
      language: piece.language,
      subject: pieceId,
      kind: "ai-change",
      detail: `{OWNER} asked for a change to the cover and caption written from the video: ${request}`,
    });
  }
  const videoCover = { titles, title: titles[0], ...drawn };
  await addVersion(db, pieceId, version, { ...old.content, body: captionWithTags(caption, tags), videoCover }, "ai", old.scenarioVersion);
  return version + 1;
}

/**
 * Draws the cover again with another of its titles, your own title, another photo, the video's frame
 * instead of the photo, or with or without your office. `photo: null` goes back to the frame.
 */
export async function redrawVideoCover(
  db: Db,
  pieceId: string,
  version: number,
  change: { title?: CoverTitle; photo?: string | null; office?: boolean },
  draw?: DrawCards,
  makeScene?: MakeScene,
): Promise<number> {
  const { piece, old, clip, plan } = await editedVideo(db, pieceId, version);
  const current = old.content.videoCover;
  if (!current) throw new StudioError("Write the cover from the video first.");
  const title = change.title ? cleanCoverTitle(change.title) : current.title;
  if (!title) throw new StudioError("The cover needs a title of one to five lines.");
  const photo = change.photo !== undefined ? change.photo : current.photo;
  const office = change.office ?? current.office ?? false;
  const drawn = await drawVideoCover(db, { language: piece.language, clip, content: old.content, plan, title, photo, office }, draw, makeScene);
  await addVersion(db, pieceId, version, { ...old.content, videoCover: { ...current, title, ...drawn } }, "edit", old.scenarioVersion);
  return version + 1;
}

/** Starts making the video for exactly the version on screen. */
export async function makeVideo(db: Db, pieceId: string, version: number, draw?: DrawCards) {
  const piece = await requireVideoPiece(db, pieceId);
  if (piece.currentVersion !== version) throw new StudioError(STALE_PIECE);
  const { content } = await pieceVersion(db, pieceId, version);
  const clip = content.footage ? await readyClip(db, content.footage) : null;
  const problem = renderProblem(piece.platform, content, clip);
  if (problem) throw new StudioError(problem);
  return startRender(db, { pieceId, platform: piece.platform, language: piece.language, content, clip: clip! }, draw);
}

/**
 * Makes a video again that a restart cut off, if it is still the video for the post as it is now.
 * Returns false, and forgets it, when the post was edited since: that video is no longer wanted.
 */
export async function resumeVideo(db: Db, key: string, draw?: DrawCards): Promise<boolean> {
  const [render] = await db.select().from(videoRenders).where(eq(videoRenders.key, key));
  if (!render) return false;
  const piece = await requireVideoPiece(db, render.pieceId);
  const { content } = await pieceVersion(db, piece.id, piece.currentVersion);
  const clip = content.footage ? await readyClip(db, content.footage) : null;
  const current = clip && !renderProblem(piece.platform, content, clip) ? renderKey(piece.platform, piece.language, clip.id, content, await brandForVideo(db, piece.language)) : null;
  if (current !== key) {
    await db.delete(videoRenders).where(and(eq(videoRenders.key, key), eq(videoRenders.status, "working")));
    return false;
  }
  await makeVideo(db, piece.id, piece.currentVersion, draw);
  return true;
}

export type VideoState = {
  clip: (typeof footage.$inferSelect & { stopped: boolean }) | null;
  /** This idea's other clips in the same language, to reuse one take for several videos. */
  otherClips: { id: string; originalName: string; duration: number | null; createdAt: Date }[];
  render: (typeof videoRenders.$inferSelect & { stopped: boolean }) | null;
  renderKey: string | null;
  problem: string | null;
};

/** Where this video is: its clip, and whether the finished video for this exact version exists. */
export async function videoState(db: Db, pieceId: string, platform: VideoPlatform, language: Language, content: PieceContent): Promise<VideoState> {
  const piece = await requirePiece(db, pieceId);
  const idea = await requireIdea(db, piece.ideaId);
  const clips = await db
    .select()
    .from(footage)
    .where(and(eq(footage.pairId, idea.pairId), eq(footage.language, language)))
    .orderBy(desc(footage.createdAt));
  const row = clips.find((clip) => clip.id === content.footage) ?? null;
  const ready = row ? await readyClip(db, row.id) : null;
  const clip = row
    ? { ...row, ...(ready ? { phrases: ready.phrases } : {}), silences: ready?.silences ?? [], stopped: row.status === "processing" && !isRunning(`footage:${row.id}`) }
    : null;
  const problem = renderProblem(platform, content, ready);
  const key = ready && !problem ? renderKey(platform, language, ready.id, content, await brandForVideo(db, language)) : null;
  let render: VideoState["render"] = null;
  if (key) {
    const [found] = await db.select().from(videoRenders).where(eq(videoRenders.key, key));
    if (found) {
      const missing = found.status === "ready" && !(await renderedFile(key));
      render = missing ? null : { ...found, stopped: found.status === "working" && !isRunning(`render:${key}`) };
    }
  }
  return {
    clip,
    otherClips: clips
      .filter((other) => other.id !== content.footage && other.status === "ready")
      .map(({ id, originalName, duration, createdAt }) => ({ id, originalName, duration, createdAt })),
    render,
    renderKey: key,
    problem,
  };
}

/**
 * A video you already filmed, without going through ideas and scenarios: the studio makes a small
 * approved idea for it and one video post, ready for your clip. What you say, when you paste it,
 * becomes the script, which helps the editor correct the captions.
 */
export async function startQuickVideo(
  db: Db,
  input: { language: Language; platform: string; title: string; script: string },
): Promise<{ ideaId: string; pieceId: string; platform: VideoPlatform }> {
  if (!isVideoPlatform(input.platform)) throw new StudioError("Choose where the video goes.");
  const title = input.title.trim().slice(0, 100);
  if (!title) throw new StudioError("Give the video a title, so you can find it again.");
  const script = input.script
    .split(/\n\s*\n/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 40)
    .map((say) => ({ say, show: "" }));
  return db.transaction(async (tx) => {
    const [idea] = await tx
      .insert(ideas)
      .values({ language: input.language, title, hook: "", angle: "", whyNow: "", pillar: "", sources: [], status: "approved" })
      .returning({ id: ideas.id });
    const scenario: ScenarioContent = { title, hook: "", mainPoints: [], angle: "", example: "", callToAction: "" };
    await tx.insert(scenarios).values({ ideaId: idea.id, currentVersion: 1, approvedVersion: 1, channels: null });
    await tx.insert(scenarioVersions).values({ ideaId: idea.id, version: 1, content: scenario, origin: "edit" });
    const [piece] = await tx.insert(pieces).values({ ideaId: idea.id, platform: input.platform, currentVersion: 1 }).returning({ id: pieces.id });
    await tx.insert(pieceVersions).values({
      pieceId: piece.id,
      version: 1,
      content: { body: "", title, ...(script.length ? { script } : {}) },
      origin: "edit",
      scenarioVersion: 1,
    });
    return { ideaId: idea.id, pieceId: piece.id, platform: input.platform as VideoPlatform };
  });
}

export async function ideaForContentPage(db: Db, ideaId: string) {
  const [idea] = await db.select().from(ideas).where(eq(ideas.id, ideaId));
  return idea ?? null;
}
