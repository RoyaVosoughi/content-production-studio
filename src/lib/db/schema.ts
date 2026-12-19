import { sql } from "drizzle-orm";
import { bigint, boolean, integer, jsonb, pgTable, primaryKey, real, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import type { AnimationScene, AnimationStyle } from "../video/animation";
import type { PostImage } from "../post-image";
import type { TemplateLook } from "../templates";
import type { HookOption } from "../hooks";

export const brandKits = pgTable("brand_kits", {
  language: text("language").primaryKey(),
  positioning: text("positioning").notNull(),
  audience: text("audience").notNull(),
  pillars: jsonb("pillars").$type<string[]>().notNull(),
  voiceGuide: text("voice_guide").notNull(),
  avoid: text("avoid").notNull(),
  samples: text("samples").notNull(),
  searchTopics: jsonb("search_topics").$type<string[]>().notNull(),
  /** Sites, domains and RSS feeds the Idea Scout reads, one per line as you typed them. */
  sources: jsonb("sources").$type<string[]>().notNull().default([]),
  isDraft: boolean("is_draft").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Where one idea search looked, so you can see it under the results. */
export type ScoutLook = {
  onlyMine: boolean;
  queries: string[];
  domains: string[];
  feeds: { url: string; items: number; error?: string }[];
  links: string[];
  results: number;
};

export const scoutRuns = pgTable("scout_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  language: text("language").notNull(),
  looked: jsonb("looked").$type<ScoutLook>().notNull(),
  ideas: integer("ideas").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type IdeaSource = { url: string; title: string; publishedDate: string | null };

/** One analysed news item on the Scout page (step 1, before the studio). */
export const newsItems = pgTable(
  "news_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    language: text("language").notNull(),
    url: text("url").notNull(),
    title: text("title").notNull(),
    publishedDate: text("published_date"),
    /** The start of the page's text, kept so the scout can analyse it again. */
    excerpt: text("excerpt").notNull().default(""),
    summary: text("summary").notNull(),
    angle: text("angle").notNull(),
    /** 1 to 5. */
    importance: integer("importance").notNull(),
    /** The channel the scout suggests. */
    suggested: text("suggested").notNull(),
    /** The channel queues you sent it to. Empty until you choose. */
    routes: jsonb("routes").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("news_items_language_url").on(t.language, t.url)],
);

export const ideas = pgTable("ideas", {
  id: uuid("id").primaryKey().defaultRandom(),
  // The English and Farsi versions of one idea share a pair id.
  pairId: uuid("pair_id").notNull().defaultRandom(),
  language: text("language").notNull(),
  title: text("title").notNull(),
  hook: text("hook").notNull(),
  angle: text("angle").notNull(),
  whyNow: text("why_now").notNull(),
  pillar: text("pillar").notNull(),
  sources: jsonb("sources").$type<IdeaSource[]>().notNull(),
  status: text("status").$type<"proposed" | "approved" | "rejected">().notNull().default("proposed"),
  /** The pair id of a past idea whose results this one builds on, when the scout says so. */
  buildsOn: uuid("builds_on"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const scenarios = pgTable("scenarios", {
  ideaId: uuid("idea_id")
    .primaryKey()
    .references(() => ideas.id, { onDelete: "cascade" }),
  currentVersion: integer("current_version").notNull(),
  approvedVersion: integer("approved_version"),
  /** The scenario writer's advice on which channels fit this idea, with a brief for each. Null for older scenarios. */
  channels: jsonb("channels").$type<ChannelPick[]>(),
});

/** How well one channel fits an idea, 1 to 5, the angle to take there, and a short brief for its writer. */
export type ChannelPick = { platform: string; score: number; recommended: boolean; angle: string; brief: string };

export type ScenarioContent = {
  title: string;
  hook: string;
  mainPoints: string[];
  angle: string;
  example: string;
  callToAction: string;
};

export const scenarioVersions = pgTable(
  "scenario_versions",
  {
    ideaId: uuid("idea_id")
      .notNull()
      .references(() => ideas.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    content: jsonb("content").$type<ScenarioContent>().notNull(),
    origin: text("origin").$type<"ai" | "edit" | "ai-change" | "restore">().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.ideaId, t.version] })],
);

/** Social posts use only body. Website articles also use the other fields. */
/** One Instagram slide. The first is the cover and the last is the call to action. */
export type Slide = {
  title: string;
  text: string;
  /** A photo behind this slide, by its file name in the media folder. */
  photo?: string;
};

/**
 * A Studio carousel's answers beyond the shared ones. Each step is done once its field is set:
 * see carouselStep in lib/pipeline-steps.ts.
 */
export type CarouselData = {
  slides: Slide[] | null;
  /** The slides' texts, before the last change, so it can be undone. */
  previousSlides: Slide[] | null;
  slidesApproved: boolean;
  /** The library template whose look every slide takes, or null for the brand's own look. */
  look: TemplateLook | null;
  styleName: string;
  imagesDone: boolean;
  previewApproved: boolean;
  format: "slides" | "video" | null;
  /** A video of the slides only: the music or voice laid under it, by its file name, or null for none. */
  audio?: string | null;
  caption: string | null;
  captionApproved: boolean;
  /** Without the # sign. Done once you have seen them and the count was checked. */
  hashtags: string[];
  hashtagsDone: boolean;
  coverTitles: string[];
  coverDone: boolean;
};

/** One part of a video script: what the speaker says, and what the camera shows meanwhile. */
export type ScriptPart = { say: string; show: string };

/**
 * A Studio Reel's answers beyond the shared ones. Each step is done once its field is set:
 * see reelStep in lib/pipeline-steps.ts.
 */
export type ReelData = {
  /** new: you will film it from a script. existing: a video you already have, edited on its post. */
  branch: "new" | "existing" | null;
  /** The three openings the writer proposed, and the one chosen (or written by you). */
  hooks: HookOption[];
  hook: string | null;
  script: ScriptPart[] | null;
  /** The script before the last change, so it can be undone. */
  previousScript: ScriptPart[] | null;
  scriptApproved: boolean;
  caption: string | null;
  captionApproved: boolean;
  /** Without the # sign. Done once you have seen them and the count was checked. */
  hashtags: string[];
  hashtagsDone: boolean;
  coverTitles: string[];
  coverTitle: string | null;
  /** The cover picture: the title on a tall page in a library look, with an optional photo. */
  cover: PostImage | null;
  /** The library template the cover took its look from, for showing. */
  styleName: string;
  coverDone: boolean;
  /** What goes beside what, in your words, for the editor on the post. May stay empty. */
  editBrief: string;
  /** An opening card with the cover title, and a closing card asking viewers to follow. */
  intro: boolean;
  outro: boolean;
  briefDone: boolean;
  /** A new video only: you looked at the shots and agreed to film them. */
  storyboardDone: boolean;
  /** An existing video only: the idea's pair id (made when the clip is uploaded, used when the post is made), the clip, and the part kept. */
  pairId: string | null;
  footageId: string | null;
  moments: Moment[];
  part: { from: number; to: number } | null;
  partDone: boolean;
  /** Lines the editor proposed to play first, the one chosen, and whether you answered (a flashback is optional). */
  flashbacks: Moment[];
  flashback: { from: number; to: number } | null;
  flashbackDone: boolean;
  /** A picture for each shot of a new video, by shot number: a drawn card, your photo, or one an image model made. */
  shotPictures: (PostImage | null)[];
  /** Approved library clips to open and close with, by id. */
  introClip: string | null;
  outroClip: string | null;
};

/**
 * How the studio edits one video, chosen for what that clip needs. Everything points at phrases of
 * the transcript by number, so the plan stays readable and never depends on exact timings.
 */
export type EditPlan = {
  /** light: trim and captions. full: also cuts mistakes and pauses and adds motion. */
  level: "light" | "full";
  /** Why the studio chose this edit, in a sentence or two. */
  reason: string;
  /** Phrases to remove, such as a false start or a repeated take. */
  cut: number[];
  /** Shortens every pause longer than about half a second. */
  tightenPauses: boolean;
  captions: boolean;
  /** Corrected caption text for phrases the transcription got wrong. */
  fixes: { phrase: number; text: string }[];
  /** Words drawn in amber in the captions. */
  highlights: string[];
  /** Shown over the first seconds. Empty for none. */
  titleCard: string;
  /** A short label that pops up while a phrase is said. */
  callouts: { phrase: number; text: string }[];
  /** Phrases where the picture pushes in slightly, for emphasis. */
  zooms: number[];
  /** YouTube chapters, each starting at a phrase. */
  chapters: { phrase: number; title: string }[];
  /** A closing card asking viewers to follow or subscribe. */
  endCard: boolean;
  /** A line from later in the clip, from one phrase to another, played first as a hook, before the video begins. */
  flashback?: { from: number; to: number };
  /** fill crops to the frame; fit shows the whole picture over a blurred copy of itself. */
  framing: "fill" | "fit";
  /**
   * Explainer animations over parts of the clip, each from one phrase to another. In pip mode your
   * clip plays in a card while the animation fills the main area; in full mode only the animation
   * shows, with your voice. Missing on plans made before explainers existed.
   */
  explainers?: Explainer[];
  /** The look of the explainers: tech (light, glass, the default), editorial (Vox-style collage) or text (the brand's colours). */
  explainerStyle?: ExplainerStyle;
};

export type ExplainerStyle = "tech" | "editorial" | "text";

export type Explainer = { phrase: number; until: number; mode: "pip" | "full"; scene: AnimationScene };

/** What a blog article has besides its text. */
export type ArticleMeta = { title: string; excerpt: string; slug: string; tags: string[] };

/** body is the post text, or an Instagram caption. The other fields belong to one platform each. */
export type PieceContent = {
  body: string;
  title?: string;
  excerpt?: string;
  slug?: string;
  tags?: string[];
  slides?: Slide[];
  /** A library look for every slide of an Instagram carousel. */
  look?: TemplateLook;
  /** A photo uploaded for the Instagram cover, by its file name in the media folder. */
  photo?: string;
  /** LinkedIn and website only: the brand image that goes out with the post. */
  image?: PostImage;
  /** Video only: the script and shot list to film from. */
  script?: ScriptPart[];
  /** Reels only: what goes beside what, written before filming or editing. The edit planner reads it. */
  editBrief?: string;
  /** Reels only: you asked for an opening card with the title, and for a closing card. */
  intro?: boolean;
  outro?: boolean;
  /** Reels only: library clips (ids) played before and after the video. */
  introClip?: string;
  outroClip?: string;
  /** Reels only: the line of the clip played first as a hook, by phrase numbers. */
  flashback?: { from: number; to: number };
  /** Video only: the id of the uploaded clip. */
  footage?: string;
  edit?: EditPlan;
  /** Video only: the second of the finished video the thumbnail is taken from. */
  thumbnailAt?: number;
  /** Vertical videos only: the cover made after the edit, from what was said in the video. */
  videoCover?: VideoCover;
  /** Long clips only: the parts that work as short videos of their own, found by the editor. */
  moments?: Moment[];
  /** A short video cut from part of a longer clip: the first and last phrase it keeps. */
  window?: { from: number; to: number };
  /** A short video of a long clip's main moments: the parts it keeps, joined in the clip's order. */
  parts?: { from: number; to: number }[];
  /** Three openings of different kinds to choose from. The post opens with one of them, or with your own. */
  hooks?: HookOption[];
  /** True once you picked one of the hooks yourself, rather than keeping the writer's first. */
  hookChosen?: boolean;
};

/** A cover title stacked in short lines, with the one word or phrase drawn in the accent colour. */
export type VideoCoverTitle = { lines: string[]; highlight: string; why?: string };

/** The cover of a filmed vertical video: the titles to choose from, the one in use, and the picture behind it. */
export type VideoCover = {
  titles: VideoCoverTitle[];
  title: VideoCoverTitle;
  /** Your photo (a media file name), or null when the cover uses a frame of the video. */
  photo: string | null;
  /** The second of the clip the frame was taken from, when the cover uses one. */
  frameAt: number | null;
  /** Whether you are put in your office by the picture model. Missing on older covers means no. */
  office?: boolean;
  /** The office picture made from your photo or frame (`from` names which), kept so a new title doesn't make another. */
  scene?: { from: string; file: string } | null;
  /** The drawn cover, a JPEG in the media folder. */
  file: string;
};

/** A part of a clip, from one phrase to another, that stands on its own as a short video. */
export type Moment = { from: number; to: number; title: string; hook: string; why: string; score: number };

export type Word = { text: string; start: number; end: number };
/** A stretch of speech between pauses, which is what an edit plan cuts, zooms and captions. */
export type Phrase = { start: number; end: number; text: string; words: Word[] };

/** A filmed clip, stored on this computer, with its transcript once it's ready. */
export const footage = pgTable("footage", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Clips belong to an idea and can be used for any of its videos in the same language.
  pairId: uuid("pair_id").notNull(),
  language: text("language").notNull(),
  file: text("file").notNull(),
  originalName: text("original_name").notNull(),
  size: bigint("size", { mode: "number" }).notNull(),
  duration: real("duration"),
  width: integer("width"),
  height: integer("height"),
  status: text("status").$type<"processing" | "ready" | "failed">().notNull(),
  stage: text("stage"),
  progress: real("progress"),
  error: text("error"),
  phrases: jsonb("phrases").$type<Phrase[]>(),
  /** Pauses an earlier version heard and trimmed words to; kept only to undo that trimming. */
  silences: jsonb("silences").$type<{ start: number; end: number }[]>(),
  /** The pauses in the audio, measured against the clip's own loudness. Null until measured. */
  pauses: jsonb("pauses").$type<{ start: number; end: number }[]>(),
  /** Which way of hearing pauses measured them, so a better way measures them again. */
  pausesVersion: integer("pauses_version"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A finished video, kept by a fingerprint of everything that went into it. */
export const videoRenders = pgTable("video_renders", {
  key: text("key").primaryKey(),
  pieceId: uuid("piece_id")
    .notNull()
    .references(() => pieces.id, { onDelete: "cascade" }),
  status: text("status").$type<"working" | "ready" | "failed">().notNull(),
  progress: real("progress"),
  error: text("error"),
  duration: real("duration"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * An explainer animation made from a script, outside any idea: scenes in the brand's style, timed by
 * reading speed or by a narration you upload, which Whisper reads so the scenes follow your voice.
 */
export const animations = pgTable("animations", {
  id: uuid("id").primaryKey().defaultRandom(),
  language: text("language").notNull(),
  platform: text("platform").notNull(),
  title: text("title").notNull(),
  script: text("script").notNull(),
  scenes: jsonb("scenes").$type<AnimationScene[]>().notNull(),
  /** cartoon: scenes with characters drawn by the studio. text: animated text cards. */
  style: text("style").$type<AnimationStyle>().notNull().default("text"),
  captions: boolean("captions").notNull().default(true),
  /** planning while the video editor plans the scenes in the background; failed when it couldn't. */
  planStatus: text("plan_status").$type<"planning" | "failed">(),
  planError: text("plan_error"),
  /** The narration's file name in the narration folder, while there is one. */
  narration: text("narration"),
  narrationName: text("narration_name"),
  narrationStatus: text("narration_status").$type<"processing" | "ready" | "failed">(),
  narrationStage: text("narration_stage"),
  narrationProgress: real("narration_progress"),
  narrationError: text("narration_error"),
  narrationDuration: real("narration_duration"),
  words: jsonb("words").$type<Word[]>(),
  /** The fingerprint of the last video started, and how making it went. */
  renderKey: text("render_key"),
  renderStatus: text("render_status").$type<"working" | "ready" | "failed">(),
  renderProgress: real("render_progress"),
  renderError: text("render_error"),
  duration: real("duration"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One thing being made in a Studio tab, step by step. Each field is a step's answer; null means
 * that step isn't done yet. See lib/pipeline.ts.
 */
export const studioItems = pgTable(
  "studio_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    language: text("language").notNull(),
    channel: text("channel").notNull(),
    /** The Scout item it came from; null for your own idea or link. */
    newsId: uuid("news_id").references(() => newsItems.id, { onDelete: "set null" }),
    topic: text("topic").notNull(),
    sourceUrl: text("source_url").notNull().default(""),
    sourceTitle: text("source_title").notNull().default(""),
    /** The Scout's summary of the news, used when the page itself can't be read. */
    summary: text("summary").notNull().default(""),
    goal: text("goal"),
    /** The source's clean text. Empty when there is no link to read. */
    article: text("article"),
    /** Your own view. Empty when you asked the writer to go without it. */
    angle: text("angle"),
    draft: text("draft"),
    previousDraft: text("previous_draft"),
    /** Blog only: the title, summary, tags and web address that go with the text, and with the earlier text. */
    meta: jsonb("meta").$type<ArticleMeta>(),
    previousMeta: jsonb("previous_meta").$type<ArticleMeta>(),
    /** Carousel only: the slides, caption, hashtags and cover. */
    carousel: jsonb("carousel").$type<CarouselData>(),
    /** Reels only: the hook, script, caption, hashtags and cover. */
    reel: jsonb("reel").$type<ReelData>(),
    /** Goes up with every change to the draft, so an old tab can't overwrite a newer text. */
    version: integer("version").notNull().default(0),
    approved: boolean("approved").notNull().default(false),
    /** The image template, or "none" for a post without an image. */
    template: text("template"),
    image: jsonb("image").$type<PostImage>(),
    imageApproved: boolean("image_approved").notNull().default(false),
    /** Set once it is sent to publish. */
    pieceId: uuid("piece_id").references(() => pieces.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("studio_items_news_channel").on(t.newsId, t.channel)],
);

/** The template library: a look for covers and pictures, from your samples, used once you approve it. */
export const templates = pgTable(
  "templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    type: text("type").notNull(),
    look: jsonb("look").$type<TemplateLook>().notNull(),
    /** The sample pictures you gave, by file name in the media folder. */
    samples: jsonb("samples").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    approved: boolean("approved").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("templates_type_name").on(t.type, t.name)],
);

/** A short clip kept in the library to open or close your videos with, such as an animated logo. */
export const libraryClips = pgTable(
  "library_clips",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").$type<"intro" | "outro">().notNull(),
    name: text("name").notNull(),
    /** The file's name in the footage folder. */
    file: text("file").notNull(),
    duration: real("duration").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    approved: boolean("approved").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("library_clips_kind_name").on(t.kind, t.name)],
);

/** One post: one platform, for one language version of an idea. */
export const pieces = pgTable(
  "pieces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ideaId: uuid("idea_id")
      .notNull()
      .references(() => ideas.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    currentVersion: integer("current_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("pieces_idea_platform").on(t.ideaId, t.platform)],
);

export const pieceVersions = pgTable(
  "piece_versions",
  {
    pieceId: uuid("piece_id")
      .notNull()
      .references(() => pieces.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    content: jsonb("content").$type<PieceContent>().notNull(),
    origin: text("origin").$type<"ai" | "edit" | "ai-change" | "restore">().notNull(),
    // The scenario version this was written from, to notice when the scenario has moved on.
    scenarioVersion: integer("scenario_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.pieceId, t.version] })],
);

/** At most one per post, which is what stops a post from going out twice. */
export const publications = pgTable("publications", {
  pieceId: uuid("piece_id")
    .primaryKey()
    .references(() => pieces.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  // failed: the platform refused, so it's safe to retry. unknown: it may be live, so you check first.
  status: text("status").$type<"sending" | "posted" | "failed" | "unknown">().notNull(),
  externalId: text("external_id"),
  url: text("url"),
  error: text("error"),
  postedAt: timestamp("posted_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A post you approved to go out later: this exact version, at this time. waiting until then;
 * missed when the studio wasn't running at the time; failed when the post couldn't go out;
 * cancelled when the post changed after scheduling it. Once it goes out, the row is removed
 * and the post's publication shows the result.
 */
export const scheduledPosts = pgTable("scheduled_posts", {
  pieceId: uuid("piece_id")
    .primaryKey()
    .references(() => pieces.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull(),
  status: text("status").$type<"waiting" | "sending" | "missed" | "failed" | "cancelled">().notNull(),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * How a post in the Publish queue is meant to go out: right away or at a time, and for a Reel,
 * to followers or as a Trial (shown to people who don't follow yet). It names the version it was
 * chosen for, so an edit afterwards asks for the choice again.
 */
export const publishChoices = pgTable("publish_choices", {
  pieceId: uuid("piece_id")
    .primaryKey()
    .references(() => pieces.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  mode: text("mode").$type<"now" | "schedule">().notNull(),
  at: timestamp("at", { withTimezone: true }),
  audience: text("audience").$type<"followers" | "trial">().notNull().default("followers"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The draft made in Publish step 2 for one version of a post. "platform": held on the network itself,
 * not public. "studio": the network has no drafts, so the studio holds the exact package until you
 * approve it. A new version of the post makes the draft out of date.
 */
export const platformDrafts = pgTable("platform_drafts", {
  pieceId: uuid("piece_id")
    .primaryKey()
    .references(() => pieces.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  kind: text("kind").$type<"platform" | "studio">().notNull(),
  externalId: text("external_id"),
  previewUrl: text("preview_url"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  status: text("status").$type<"ready" | "failed">().notNull(),
  error: text("error"),
  // Publish step 3: when you checked this draft and approved it. Making the draft again clears it.
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type ResultNumbers = Partial<Record<"views" | "likes" | "comments" | "shares" | "saves" | "follows", number>>;

/** The numbers you read off a live post, the last time you checked it. */
export const postResults = pgTable("post_results", {
  pieceId: uuid("piece_id")
    .primaryKey()
    .references(() => pieces.id, { onDelete: "cascade" }),
  numbers: jsonb("numbers").$type<ResultNumbers>().notNull(),
  note: text("note").notNull().default(""),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
});

/** What the AI evaluator found about one period: what was strong, what was weak, what to work on more. */
export type EvaluationContent = { good: string[]; weak: string[]; focus: string[]; why: string };

/** One evaluation per period and language. It stays a draft until you approve it as the action plan. */
export const evaluations = pgTable(
  "evaluations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    language: text("language").notNull(),
    periodKind: text("period_kind").notNull(),
    periodFrom: timestamp("period_from", { withTimezone: true }).notNull(),
    periodTo: timestamp("period_to", { withTimezone: true }).notNull(),
    content: jsonb("content").$type<EvaluationContent>().notNull(),
    /** What the last draft said before you asked for a change, so a change can be compared. */
    previous: jsonb("previous").$type<EvaluationContent | null>(),
    /** What you asked for in the last change, if any. */
    feedback: text("feedback").notNull().default(""),
    /** Counts every draft made or edited; a change made from an older copy is refused. */
    version: integer("version").notNull().default(1),
    status: text("status").notNull().default("draft"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("evaluations_period").on(table.language, table.periodFrom, table.periodTo)],
);

/** One reading of a network's follower count per day, so growth can be told for any stretch of days. */
export const followerCounts = pgTable(
  "follower_counts",
  {
    platform: text("platform").notNull(),
    /** The local calendar day, as YYYY-MM-DD. */
    day: text("day").notNull(),
    count: integer("count").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.platform, table.day] })],
);

/** One manager check of a draft. subject is the idea pair, the idea (for a scenario) or the post it was about. */
export const agentRuns = pgTable("agent_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  agent: text("agent").notNull(),
  task: text("task").notNull(),
  language: text("language").notNull(),
  subject: text("subject").notNull(),
  version: integer("version"),
  // Null when the manager couldn't check it, such as when the AI was unavailable.
  score: integer("score"),
  revised: boolean("revised").notNull().default(false),
  problems: jsonb("problems").$type<string[]>().notNull(),
  note: jsonb("note").$type<{ en: string; fa: string }>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A lesson an agent follows from now on. The coach manages its own; yours are never changed by it. */
export const agentLessons = pgTable("agent_lessons", {
  id: uuid("id").primaryKey().defaultRandom(),
  agent: text("agent").notNull(),
  textEn: text("text_en").notNull(),
  textFa: text("text_fa").notNull(),
  /** A content language code, or "both" for every language. */
  appliesTo: text("applies_to").notNull(),
  source: text("source").$type<"coach" | "owner">().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Something the coach should learn from: your edits, requests and decisions, and the manager's notes. */
export const agentSignals = pgTable("agent_signals", {
  id: uuid("id").primaryKey().defaultRandom(),
  agent: text("agent").notNull(),
  language: text("language").notNull(),
  kind: text("kind").notNull(),
  detail: text("detail").notNull(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  learnedAt: timestamp("learned_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One row: whether the manager checks drafts, and how the coach's last lesson went. */
/** What the studio measured in one of the Video Editor's sample videos. */
export type SampleMeasures = {
  duration: number;
  width: number;
  height: number;
  /** Changes of shot: jump cuts, new angles, B-roll. */
  cuts: number;
  cutsPerMinute: number;
  averageShot: number;
  /** Pauses of 0.4 seconds or more left in the sound. */
  pauses: number;
  longestPause: number;
  /** Null when the sample has no speech to read, or you said it has none. */
  speech: { wordsPerMinute: number; firstWordAt: number; opening: string; sampledSeconds: number } | null;
};

/** A video you uploaded to show the Video Editor an edit you like. Kept in the editor's own folder. */
export const editorSamples = pgTable("editor_samples", {
  id: uuid("id").primaryKey().defaultRandom(),
  file: text("file").notNull(),
  originalName: text("original_name").notNull(),
  size: bigint("size", { mode: "number" }).notNull(),
  /** The language spoken in it, or "none" when it has no speech worth reading. */
  /** The language spoken in it, or "none". */
  language: text("language").notNull(),
  /** The network it is an example for, or null for any video. */
  platform: text("platform"),
  note: text("note").notNull().default(""),
  status: text("status").$type<"processing" | "ready" | "failed">().notNull(),
  stage: text("stage"),
  error: text("error"),
  measures: jsonb("measures").$type<SampleMeasures>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Your standing instructions for one agent: for all your work, and for each content language on its own. */
export const agentInstructions = pgTable("agent_instructions", {
  agent: text("agent").primaryKey(),
  both: text("all_languages").notNull().default(""),
  /** Instructions for one content language's work, by language code. */
  byLanguage: jsonb("by_language").$type<Record<string, string>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** An agent's Skill as you edited it. No row means the agent works from its default Skill file. */
export const agentSkills = pgTable("agent_skills", {
  agent: text("agent").primaryKey(),
  text: text("text").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const teamSettings = pgTable("team_settings", {
  id: integer("id").primaryKey(),
  managerEnabled: boolean("manager_enabled").notNull().default(true),
  lastLearnedAt: timestamp("last_learned_at", { withTimezone: true }),
  lastLearnError: text("last_learn_error"),
  lastLearnSummary: jsonb("last_learn_summary").$type<{ en: string; fa: string }>(),
  /** Your weekly posting pattern for the calendar. Null until you change the default. */
  weekPlan: jsonb("week_plan").$type<WeekPlan>(),
  /** The model each team member asks first, picked on the Connections page. Missing means automatic. */
  aiModels: jsonb("ai_models").$type<Record<string, string>>(),
  /** When the studio evaluates by itself, and how the last try went. Null means off. */
  evaluationRun: jsonb("evaluation_run").$type<EvaluationRun>(),
});

/** The Evaluation run time: how often, the language to write in, and what the last try did. */
export type EvaluationRun = {
  every: "off" | "daily" | "weekly" | "biweekly" | "monthly" | "date";
  /** For "date": the one day to run on, as YYYY-MM-DD. */
  date: string | null;
  language: "en" | "fa";
  /** The last day a plan was made (or already existed). Decides when the next one is due. */
  lastRunDay: string | null;
  /** The last day it tried, so a failure is tried again tomorrow and not every 30 seconds. */
  lastTriedDay: string | null;
  lastOutcome: "made" | "existing" | "empty" | "failed" | null;
  lastMessage: string;
};

/** Which channels go out on each weekday (0 is Sunday), at what time, and how far apart one idea's posts are. */
export type WeekPlan = { days: string[][]; time: string; gapDays: number };

/** AI requests sent per model per day, for the usage counter. The day follows Google's quota day (Pacific time). */
export const aiUsage = pgTable(
  "ai_usage",
  {
    day: text("day").notNull(),
    model: text("model").notNull(),
    requests: integer("requests").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.day, table.model] })],
);

/**
 * How many times in a row the studio has picked up a job that a restart cut off. A job that stops
 * the studio every time it runs would otherwise be picked up forever. See lib/resume.ts.
 */
export const jobResumes = pgTable("job_resumes", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** The one person the studio works for. See lib/profile.ts. */
export const profiles = pgTable("profile", {
  id: integer("id").primaryKey(),
  name: text("name").notNull(),
  languages: jsonb("languages").$type<string[]>().notNull(),
  localNames: jsonb("local_names").$type<Record<string, string>>().notNull().default({}),
  headlines: jsonb("headlines").$type<Record<string, string>>().notNull().default({}),
  handles: jsonb("handles").$type<Partial<Record<"instagram" | "youtube" | "linkedin" | "telegram", string>>>().notNull().default({}),
  websiteUrl: text("website_url").notNull().default(""),
  blogPath: text("blog_path").notNull().default(""),
  colors: jsonb("colors").$type<Partial<Record<"primary" | "dark" | "light" | "highlight", string>>>().notNull().default({}),
  headingStyle: text("heading_style").notNull().default("serif"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const CREATE_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS brand_kits (
  language text PRIMARY KEY,
  positioning text NOT NULL,
  audience text NOT NULL,
  pillars jsonb NOT NULL,
  voice_guide text NOT NULL,
  avoid text NOT NULL,
  samples text NOT NULL,
  search_topics jsonb NOT NULL,
  is_draft boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE brand_kits ADD COLUMN IF NOT EXISTS sources jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE TABLE IF NOT EXISTS scout_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  language text NOT NULL,
  looked jsonb NOT NULL,
  ideas integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ideas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  language text NOT NULL,
  title text NOT NULL,
  hook text NOT NULL,
  angle text NOT NULL,
  why_now text NOT NULL,
  pillar text NOT NULL,
  sources jsonb NOT NULL,
  status text NOT NULL DEFAULT 'proposed',
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS pair_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS builds_on uuid;
CREATE UNIQUE INDEX IF NOT EXISTS ideas_pair_language ON ideas (pair_id, language);
CREATE TABLE IF NOT EXISTS scenarios (
  idea_id uuid PRIMARY KEY REFERENCES ideas(id) ON DELETE CASCADE,
  current_version integer NOT NULL,
  approved_version integer
);
ALTER TABLE scenarios ADD COLUMN IF NOT EXISTS channels jsonb;
CREATE TABLE IF NOT EXISTS scenario_versions (
  idea_id uuid NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  version integer NOT NULL,
  content jsonb NOT NULL,
  origin text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (idea_id, version)
);
CREATE TABLE IF NOT EXISTS animations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  language text NOT NULL,
  platform text NOT NULL,
  title text NOT NULL,
  script text NOT NULL,
  scenes jsonb NOT NULL,
  captions boolean NOT NULL DEFAULT true,
  narration text,
  narration_name text,
  narration_status text,
  narration_stage text,
  narration_progress real,
  narration_error text,
  narration_duration real,
  words jsonb,
  render_key text,
  render_status text,
  render_progress real,
  render_error text,
  duration real,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE animations ADD COLUMN IF NOT EXISTS plan_status text;
ALTER TABLE animations ADD COLUMN IF NOT EXISTS plan_error text;
ALTER TABLE animations ADD COLUMN IF NOT EXISTS style text NOT NULL DEFAULT 'text';
CREATE TABLE IF NOT EXISTS pieces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idea_id uuid NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  platform text NOT NULL,
  current_version integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pieces_idea_platform UNIQUE (idea_id, platform)
);
CREATE TABLE IF NOT EXISTS piece_versions (
  piece_id uuid NOT NULL REFERENCES pieces(id) ON DELETE CASCADE,
  version integer NOT NULL,
  content jsonb NOT NULL,
  origin text NOT NULL,
  scenario_version integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (piece_id, version)
);
CREATE TABLE IF NOT EXISTS footage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pair_id uuid NOT NULL,
  language text NOT NULL,
  file text NOT NULL,
  original_name text NOT NULL,
  size bigint NOT NULL,
  duration real,
  width integer,
  height integer,
  status text NOT NULL,
  stage text,
  progress real,
  error text,
  phrases jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE footage ADD COLUMN IF NOT EXISTS silences jsonb;
ALTER TABLE footage ADD COLUMN IF NOT EXISTS pauses jsonb;
ALTER TABLE footage ADD COLUMN IF NOT EXISTS pauses_version integer;
CREATE TABLE IF NOT EXISTS publications (
  piece_id uuid PRIMARY KEY REFERENCES pieces(id) ON DELETE CASCADE,
  version integer NOT NULL,
  status text NOT NULL,
  external_id text,
  url text,
  error text,
  posted_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS scheduled_posts (
  piece_id uuid PRIMARY KEY REFERENCES pieces(id) ON DELETE CASCADE,
  version integer NOT NULL,
  at timestamptz NOT NULL,
  status text NOT NULL,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS publish_choices (
  piece_id uuid PRIMARY KEY REFERENCES pieces(id) ON DELETE CASCADE,
  version integer NOT NULL,
  mode text NOT NULL,
  at timestamptz,
  audience text NOT NULL DEFAULT 'followers',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS platform_drafts (
  piece_id uuid PRIMARY KEY REFERENCES pieces(id) ON DELETE CASCADE,
  version integer NOT NULL,
  kind text NOT NULL,
  external_id text,
  preview_url text,
  expires_at timestamptz,
  status text NOT NULL,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE platform_drafts ADD COLUMN IF NOT EXISTS approved_at timestamptz;
CREATE TABLE IF NOT EXISTS post_results (
  piece_id uuid PRIMARY KEY REFERENCES pieces(id) ON DELETE CASCADE,
  numbers jsonb NOT NULL,
  note text NOT NULL DEFAULT '',
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  language text NOT NULL,
  period_kind text NOT NULL,
  period_from timestamptz NOT NULL,
  period_to timestamptz NOT NULL,
  content jsonb NOT NULL,
  previous jsonb,
  feedback text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'draft',
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT evaluations_period UNIQUE (language, period_from, period_to)
);
CREATE TABLE IF NOT EXISTS follower_counts (
  platform text NOT NULL,
  day text NOT NULL,
  count integer NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (platform, day)
);
CREATE TABLE IF NOT EXISTS video_renders (
  key text PRIMARY KEY,
  piece_id uuid NOT NULL REFERENCES pieces(id) ON DELETE CASCADE,
  status text NOT NULL,
  progress real,
  error text,
  duration real,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent text NOT NULL,
  task text NOT NULL,
  language text NOT NULL,
  subject text NOT NULL,
  version integer,
  score integer,
  revised boolean NOT NULL DEFAULT false,
  problems jsonb NOT NULL,
  note jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_runs_subject ON agent_runs (subject);
CREATE TABLE IF NOT EXISTS agent_lessons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent text NOT NULL,
  text_en text NOT NULL,
  text_fa text NOT NULL,
  applies_to text NOT NULL,
  source text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent text NOT NULL,
  language text NOT NULL,
  kind text NOT NULL,
  detail text NOT NULL,
  claimed_at timestamptz,
  learned_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS editor_samples (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file text NOT NULL,
  original_name text NOT NULL,
  size bigint NOT NULL,
  language text NOT NULL,
  platform text,
  note text NOT NULL DEFAULT '',
  status text NOT NULL,
  stage text,
  error text,
  measures jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_instructions (
  agent text PRIMARY KEY,
  all_languages text NOT NULL DEFAULT '',
  en text NOT NULL DEFAULT '',
  fa text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE agent_instructions ADD COLUMN IF NOT EXISTS by_language jsonb NOT NULL DEFAULT '{}'::jsonb;
UPDATE agent_instructions
  SET by_language = jsonb_strip_nulls(jsonb_build_object('en', NULLIF(en, ''), 'fa', NULLIF(fa, ''))), en = '', fa = ''
  WHERE en <> '' OR fa <> '';
CREATE TABLE IF NOT EXISTS agent_skills (
  agent text PRIMARY KEY,
  text text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS team_settings (
  id integer PRIMARY KEY,
  manager_enabled boolean NOT NULL DEFAULT true,
  last_learned_at timestamptz,
  last_learn_error text,
  last_learn_summary jsonb
);
ALTER TABLE team_settings ADD COLUMN IF NOT EXISTS week_plan jsonb;
ALTER TABLE team_settings ADD COLUMN IF NOT EXISTS ai_models jsonb;
ALTER TABLE team_settings ADD COLUMN IF NOT EXISTS evaluation_run jsonb;
CREATE TABLE IF NOT EXISTS news_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  language text NOT NULL,
  url text NOT NULL,
  title text NOT NULL,
  published_date text,
  excerpt text NOT NULL DEFAULT '',
  summary text NOT NULL,
  angle text NOT NULL,
  importance integer NOT NULL,
  suggested text NOT NULL,
  routes jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT news_items_language_url UNIQUE (language, url)
);
CREATE TABLE IF NOT EXISTS studio_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  language text NOT NULL,
  channel text NOT NULL,
  news_id uuid REFERENCES news_items(id) ON DELETE SET NULL,
  topic text NOT NULL,
  source_url text NOT NULL DEFAULT '',
  source_title text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  goal text,
  article text,
  angle text,
  draft text,
  previous_draft text,
  version integer NOT NULL DEFAULT 0,
  approved boolean NOT NULL DEFAULT false,
  template text,
  image jsonb,
  image_approved boolean NOT NULL DEFAULT false,
  piece_id uuid REFERENCES pieces(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT studio_items_news_channel UNIQUE (news_id, channel)
);
ALTER TABLE studio_items ADD COLUMN IF NOT EXISTS meta jsonb;
ALTER TABLE studio_items ADD COLUMN IF NOT EXISTS previous_meta jsonb;
ALTER TABLE studio_items ADD COLUMN IF NOT EXISTS carousel jsonb;
ALTER TABLE studio_items ADD COLUMN IF NOT EXISTS reel jsonb;
CREATE TABLE IF NOT EXISTS templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  type text NOT NULL,
  look jsonb NOT NULL,
  samples jsonb NOT NULL DEFAULT '[]'::jsonb,
  approved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT templates_type_name UNIQUE (type, name)
);
CREATE TABLE IF NOT EXISTS library_clips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  name text NOT NULL,
  file text NOT NULL,
  duration real NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  approved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT library_clips_kind_name UNIQUE (kind, name)
);
CREATE TABLE IF NOT EXISTS ai_usage (
  day text NOT NULL,
  model text NOT NULL,
  requests integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, model)
);
CREATE TABLE IF NOT EXISTS job_resumes (
  key text PRIMARY KEY,
  count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS profile (
  id integer PRIMARY KEY,
  name text NOT NULL,
  languages jsonb NOT NULL,
  local_names jsonb NOT NULL DEFAULT '{}'::jsonb,
  headlines jsonb NOT NULL DEFAULT '{}'::jsonb,
  handles jsonb NOT NULL DEFAULT '{}'::jsonb,
  website_url text NOT NULL DEFAULT '',
  blog_path text NOT NULL DEFAULT '',
  colors jsonb NOT NULL DEFAULT '{}'::jsonb,
  heading_style text NOT NULL DEFAULT 'serif',
  updated_at timestamptz NOT NULL DEFAULT now()
);
`;
