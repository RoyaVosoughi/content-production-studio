import { z } from "zod";
import { AGENT_IDS, type AgentId } from "../agents/roster";
import type { BrandKitFields } from "../brand-seed";
import type { PieceContent, SampleMeasures, ScenarioContent, ScriptPart, Slide } from "../db/schema";
import type { Language } from "../language";
import type { Goal } from "../pipeline-steps";
import type { ImageKind } from "../post-image";
import { LOOK_OPTIONS, type TemplateType } from "../templates";
import { PLATFORMS, type Platform, type VideoPlatform } from "../platforms";
import type { AnimationStyle } from "../video/animation";

export const IdeaDraftSchema = z.object({
  title: z.string(),
  hook: z.string().describe("The opening line that would stop this audience from scrolling"),
  angle: z.string().describe("The author's specific point of view on the topic"),
  whyNow: z
    .string()
    .describe("Why this matters now, based only on the search results. For an evergreen idea, say so"),
  pillar: z.string().describe("The content pillar this belongs to, copied exactly from the Brand Kit"),
  sourceUrls: z.array(z.string()).describe("URLs of the search results this idea relies on, copied exactly"),
  buildsOn: z
    .number()
    .optional()
    .describe("The number of the past post in <what_worked> this idea builds on, or 0 if it builds on none"),
});
export type IdeaDraft = z.infer<typeof IdeaDraftSchema>;

export const IdeaBatchSchema = z.object({ ideas: z.array(IdeaDraftSchema) });

/** An idea's wording in the second language. It shares its sources with the first. */
export const IdeaTextSchema = IdeaDraftSchema.omit({ sourceUrls: true, buildsOn: true });
export type IdeaText = z.infer<typeof IdeaTextSchema>;
export const IdeaTextBatchSchema = z.object({ ideas: z.array(IdeaTextSchema) });

/** The scout's reading of one news item, matched back to it by number. */
export const NewsAnalysisSchema = z.object({
  number: z.number().describe("The number of the item, copied from the list"),
  relevant: z.boolean().describe("false when it doesn't fit the Brand Kit's audience and pillars, or repeats another item's story"),
  title: z.string().describe("A short, plain headline in the language of the work"),
  summary: z.string().describe("Two or three sentences on what happened, using only the item's own text"),
  importance: z.number().describe("1 to 5: how much this matters to the author's audience this week"),
  angle: z.string().describe("The author's specific point of view on it. One sentence"),
  channel: z.string().describe("The best channel for it: blog, linkedin, story, carousel, reels or telegram"),
});
export type NewsAnalysis = z.infer<typeof NewsAnalysisSchema>;
export const NewsBatchSchema = z.object({ items: z.array(NewsAnalysisSchema) });

/** The evaluator's reading of one period: short sentences, each about something in the numbers. */
export const EvaluationSchema = z.object({
  good: z.array(z.string()).describe("What was strong this period, each one a short sentence naming the post, topic or goal and the number that shows it"),
  weak: z.array(z.string()).describe("What was weak, in the same way"),
  focus: z.array(z.string()).describe("What to work on more next period: concrete things to make, not general advice"),
  why: z.string().describe("Two or three sentences on the most likely reasons, saying where the numbers are too few to be sure"),
});
export type Evaluation = z.infer<typeof EvaluationSchema>;

export type NewsCandidate = { number: number; title: string; url: string; content: string; publishedDate: string | null; pasted: boolean };

export const ScenarioSchema = z.object({
  title: z.string(),
  hook: z.string(),
  mainPoints: z.array(z.string()),
  angle: z.string(),
  example: z.string(),
  callToAction: z.string(),
}) satisfies z.ZodType<ScenarioContent>;

/** The scenario writer's advice on channels, written with the scenario in the same request. */
export const ChannelPickSchema = z.object({
  platform: z.enum(PLATFORMS),
  score: z.number().describe("1 to 5: how well this idea fits this channel's job and audience"),
  recommended: z.boolean().describe("true for the 1 to 3 channels worth making this idea for"),
  angle: z.string().describe("The angle this channel's post takes, different from the other channels. One sentence"),
  brief: z.string().describe("Two or three sentences for this channel's writer: what to focus on and what to leave out"),
});
export type ChannelPickDraft = z.infer<typeof ChannelPickSchema>;

export const ScenarioPlanSchema = ScenarioSchema.extend({
  channels: z.array(ChannelPickSchema).describe("Every channel, scored"),
});

export const SocialPieceSchema = z.object({ body: z.string().describe("The complete post, exactly as it will appear") });

export const ImageWordsSchema = z.object({
  heading: z.string().describe("The image's main line, at most 90 characters. For a quote image, the quote itself"),
  text: z.string().describe("cover: one short line under the heading. quote and points: empty"),
  items: z.array(z.string()).describe("points: 2 to 4 short points of at most 60 characters. Otherwise empty"),
});

/** A template's look, chosen from the options the drawing knows. */
export const TemplateLookSchema = z.object({
  background: z.enum(LOOK_OPTIONS.background).describe("The page colour, from the brand's palette: cobalt is the main colour, deep the dark one, canvas the light one, amber the highlight"),
  accent: z.enum(LOOK_OPTIONS.accent).describe("The colour of the frame detail. Must differ from the background"),
  align: z.enum(LOOK_OPTIONS.align),
  position: z.enum(LOOK_OPTIONS.position).describe("Where the title sits on the page"),
  frame: z.enum(LOOK_OPTIONS.frame).describe("bar: a short bar above the title. border: a line inside the edge. corner: a coloured corner. none: plain"),
  scale: z.enum(LOOK_OPTIONS.scale).describe("How large the title is"),
});

export const InstagramPieceSchema = z.object({
  slides: z
    .array(
      z.object({
        title: z.string().describe("At most 8 words. On the first slide, the hook"),
        text: z.string().describe("At most 220 characters. May be empty on the first slide"),
      }),
    )
    .describe("5 to 8 slides: a cover, one point per slide, and a call to action last"),
  body: z.string().describe("The caption, exactly as it will appear, with the hashtags on the last line"),
});

/** The Studio carousel's slides: the same shape the Instagram post uses. */
export const CarouselSlidesSchema = z.object({ slides: InstagramPieceSchema.shape.slides });

export const CarouselCaptionSchema = z.object({
  caption: z.string().describe("The caption, exactly as it will appear, with no hashtags in it"),
  hashtags: z.array(z.string()).describe("5 to 10 relevant hashtags, each written without the # sign"),
});

export const CoverTitlesSchema = z.object({
  titles: z.array(z.string()).describe("Three different cover titles of at most 8 words each, the first being the best"),
});

/** After the edit: the cover, the caption and the hashtags, written from what was actually said. */
export const VideoPackageSchema = z.object({
  covers: z
    .array(
      z.object({
        lines: z.array(z.string()).describe("The cover title stacked in 2 to 5 short lines of 1 to 3 words, broken where it is paused when read aloud"),
        highlight: z.string().describe("The one word or short phrase of a line that carries the tension, copied exactly from that line"),
        why: z.string().describe("One short line on why this title works, in the language of the video"),
      }),
    )
    .describe("Three different cover titles, the best first"),
  caption: z.string().describe("The Instagram caption, without hashtags"),
  hashtags: z.array(z.string()).describe("3 to 5 hashtags without the # sign"),
});

/** The Reels tab's script: the parts of the video, from the hook to the call to action. */
export const ReelScriptSchema = z.object({
  script: z
    .array(
      z.object({
        say: z.string().describe("What the author says in this part, in their own spoken words"),
        show: z.string().describe("What the camera shows meanwhile: the shot, a screen recording, or what they hold up"),
      }),
    )
    .describe("4 to 7 parts in order; the first says the hook and the last is the call to action"),
});

export const VideoPieceSchema = z.object({
  title: z.string().describe("The video's title, at most 90 characters"),
  script: z
    .array(
      z.object({
        say: z.string().describe("What the author says in this part, in their own spoken words"),
        show: z.string().describe("What the camera shows meanwhile: the shot, a screen recording, or what they hold up"),
      }),
    )
    .describe("The parts of the video in order, from the hook to the call to action"),
  body: z.string().describe("The text posted with the video, exactly as it will appear"),
  tags: z.array(z.string()).describe("YouTube search tags. Empty for other networks"),
});

/** The AI's edit plan, by phrase number. The studio checks and completes it before saving. */
export const EditProposalSchema = z.object({
  level: z.enum(["light", "full"]).describe("light when the take is clean; full when it needs cuts or more motion to hold attention"),
  reason: z.string().describe("One or two sentences for the author on why this edit, in the language of the work"),
  cut: z.array(z.number()).describe("Phrase numbers to remove: false starts, repeated takes except the best, mistakes, filler-only phrases"),
  tightenPauses: z.boolean().describe("true to shorten long pauses"),
  titleCard: z.string().describe("At most 6 words shown over the opening, or an empty string"),
  callouts: z
    .array(z.object({ phrase: z.number(), text: z.string().describe("At most 4 words") }))
    .describe("Short labels that pop up on key moments. 0 to 5"),
  zooms: z.array(z.number()).describe("Phrase numbers for a slight push-in on the strongest moments. 0 to 6"),
  highlights: z.array(z.string()).describe("Up to 8 key words, exactly as they appear in the transcript, drawn in colour in the captions"),
  chapters: z
    .array(z.object({ phrase: z.number(), title: z.string() }))
    .describe("YouTube only: where each chapter starts, the first at the first kept phrase. Empty for other networks"),
  explainers: z
    .array(
      z.object({
        from: z.number().describe("The phrase number where the animation starts"),
        to: z.number().describe("The phrase number where it ends: the same as from for a single phrase"),
        mode: z.enum(["pip", "full"]).describe("pip: the clip in a small card, the animation fills the main area. full: only the animation, with the voice"),
        kind: z.enum(["title", "statement", "number", "points", "steps", "quote", "compare"]),
        heading: z.string().describe("At most 8 words"),
        text: z.string().describe("statement: a small label above. number: the big number. quote: the quote. compare: the two column names as 'A | B'. title: a subtitle. Otherwise empty"),
        items: z.array(z.string()).describe("points and steps: 2 to 5 items of at most 5 words (at most 3 in pip). compare: 2 to 3 rows as 'left | right'. Otherwise empty"),
      }),
    )
    .optional()
    .describe("Explainer animations over parts of the clip. Only when the edit prompts ask for them; otherwise empty"),
});
export type EditProposal = z.infer<typeof EditProposalSchema>;

export const MomentsSchema = z.object({
  moments: z
    .array(
      z.object({
        from: z.number().describe("The #number of the phrase the short video starts at, not a time in seconds: its first sentence must hook on its own"),
        to: z.number().describe("The #number of the last phrase it keeps, where the thought ends, not a time in seconds"),
        title: z.string().describe("A title of at most 60 characters, in the language of the transcript"),
        hook: z.string().describe("The caption's first line: at most 120 characters, in the language of the transcript"),
        why: z.string().describe("One sentence for the author on why this part works alone"),
        score: z.number().describe("1 to 10: how likely it is to hold a stranger scrolling past"),
      }),
    )
    .describe("3 to 5 moments, strongest first, that don't overlap"),
});
export type MomentsProposal = z.infer<typeof MomentsSchema>;

export const AnimationPlanSchema = z.object({
  scenes: z
    .array(
      z.object({
        kind: z.enum(["title", "statement", "number", "points", "steps", "quote", "compare", "end"]),
        say: z.string().describe("The exact words of the script read while this scene is on screen, copied verbatim. Empty only for a silent end card"),
        heading: z.string().describe("The on-screen heading: at most 8 words"),
        text: z.string().describe("title: a subtitle. statement: a small label above. number: the big number. quote: the quote. compare: the two column names as 'A | B'. Otherwise empty"),
        items: z.array(z.string()).describe("points and steps: 2 to 5 items of at most 6 words. compare: 2 to 4 rows as 'left | right'. Otherwise empty"),
      }),
    )
    .describe("The scenes in the order of the script"),
});
/**
 * Cartoon scenes. Places, actions and props are plain strings here, not enums, so a free model that
 * answers with a near miss isn't rejected; the studio maps anything unknown to a safe default.
 */
export const CartoonPlanSchema = z.object({
  scenes: z
    .array(
      z.object({
        say: z.string().describe("The exact words of the script read while this scene is on screen, copied verbatim. Empty only for the closing scene"),
        place: z.string().describe("Where it happens: office, home, street, park, classroom, shop, stage or night"),
        action: z.string().describe("What the host does: walk_in, talk, wave, point, think, surprised, celebrate, open_box, type_laptop, shrug, sad, present or run"),
        prop: z.string().describe("The one object in the scene: none, box, laptop, phone, lightbulb, chart, coffee, book, rocket, money, clock or key"),
        friend: z.boolean().describe("Whether a second character is in the scene with the host"),
        sign: z.string().describe("Optional sign at the top of the screen, at most 6 words. Usually empty; use it for the title and key turns"),
        bubble: z.string().describe("Optional speech bubble from the host, at most 8 words, that adds to what is said rather than repeating it. Often empty"),
      }),
    )
    .describe("The scenes in the order of the script"),
});

/** The planned scenes, in either style. The studio cleans them into drawable scenes. */
export type AnimationPlan = {
  scenes: { kind: string; say: string; heading: string; text: string; items: string[]; cartoon?: Record<string, unknown> }[];
};

export const ArticlePieceSchema = z.object({
  title: z.string().describe("The article headline, at most 100 characters"),
  excerpt: z.string().describe("A one or two sentence summary, at most 300 characters"),
  tags: z.array(z.string()).describe("Three to six short topic tags"),
  body: z.string().describe("The article in Markdown, without repeating the title"),
});

/**
 * Three openings to choose from. The kind is a plain string, not an enum, so a free model that
 * answers "Question" or "statistic" isn't rejected; the studio maps it to a known kind.
 */
const HookOptionsField = z
  .array(
    z.object({
      kind: z.string().describe("One of: question, number, story, bold, problem"),
      text: z.string().describe("The hook exactly as it would appear in its place"),
    }),
  )
  .describe("Always include: three hooks of three different kinds. The first is the one the post uses, word for word");

/** Optional on a post, so a model that leaves the hooks out still delivers the post; you can ask for hooks later. */
const PostHooksField = HookOptionsField.optional();

export const HookOptionsSchema = z.object({ hooks: HookOptionsField });

/** A post as first written: the post itself, and its three hooks. */
export const PIECE_WITH_HOOKS = {
  social: SocialPieceSchema.extend({ hooks: PostHooksField }),
  instagram: InstagramPieceSchema.extend({ hooks: PostHooksField }),
  video: VideoPieceSchema.extend({ hooks: PostHooksField }),
  article: ArticlePieceSchema.extend({ hooks: PostHooksField }),
};

const NOTE = {
  noteEn: z.string().describe("One short sentence for the author on this draft's quality, in English"),
  noteFa: z.string().describe("The same sentence in natural Persian"),
};

/** The manager's check of one draft. Whether it passes is decided by the studio from the score. */
export const ReviewSchema = z.object({
  score: z.number().describe("1 to 10. 7 or more means it's ready for the author; below 7 sends it back"),
  problems: z.array(z.string()).describe("Each a specific, fixable problem, in English. Empty when there are none"),
  instructions: z.string().describe("For a score below 7: exactly what the writer must change. Otherwise empty"),
  ...NOTE,
});
export type Review = z.infer<typeof ReviewSchema>;

export const LessonUpdateSchema = z.object({
  agents: z.array(
    z.object({
      agent: z.enum(AGENT_IDS),
      lessons: z
        .array(
          z.object({
            en: z.string().describe("The lesson as one instruction to the agent, in English, at most 250 characters"),
            fa: z.string().describe("The same lesson in natural Persian, for the author to read"),
            appliesTo: z.string().describe('The language code of the work it is about, from the codes given, or "both" for all of it'),
          }),
        )
        .describe("The agent's complete new list of coach lessons, at most 8"),
    }),
  ),
  summaryEn: z.string().describe("One or two sentences for the author on what the team learned this time, in English"),
  summaryFa: z.string().describe("The same in natural Persian"),
});
export type LessonUpdate = z.infer<typeof LessonUpdateSchema>;

/** A post as the writer returns it: its hooks as written, before the studio checks them. */
export type WrittenPiece = Omit<PieceContent, "hooks"> & { hooks?: { kind: string; text: string }[] };

/** The manager's reasons for sending a draft back, given to the writer for its second try. */
export type Feedback = { previous: unknown; problems: string[]; instructions: string };

export type LearningInput = {
  agents: {
    agent: AgentId;
    coachLessons: string[];
    ownerLessons: string[];
    /** The author's standing instructions for this agent: for every language, and for each language on its own. */
    ownerInstructions: { both: string; byLanguage: Record<string, string> };
    signals: { kind: string; language: string; detail: string }[];
  }[];
};

export type SearchResult = { title: string; url: string; content: string; publishedDate: string | null };

/**
 * lessons holds each agent's current lessons for this language, and instructions the author's own
 * instructions for each agent in this language. Both are read fresh for every run.
 * owner is who the work is for, from Setup: the name the AI writes as, and every content language.
 */
export type WritingContext = {
  language: Language;
  owner?: { name: string; languages: Language[] };
  brand: BrandKitFields;
  lessons?: Partial<Record<AgentId, string[]>>;
  /** Rules for the whole team, from the Brand page, given to every agent. */
  instructions?: Partial<Record<AgentId, string>>;
  /** Each agent's Skill; custom when the author edited it. Missing agents use their default Skill file. */
  skills?: Partial<Record<AgentId, { text: string; custom: boolean }>>;
};

export interface WritingModel {
  /** The scout filters and analyses collected news, or redoes one item with your feedback. */
  analyseNews(
    context: WritingContext,
    input: {
      items: NewsCandidate[];
      focus: string;
      /** What was strong and weak lately, for the scout to weigh. */
      actionPlan: string[];
      today: string;
      revise?: { previous: unknown; request: string };
    },
  ): Promise<NewsAnalysis[]>;
  /** The evaluator reads one period's dashboard and earlier plans, or redoes its reading with your feedback. */
  evaluate(
    context: WritingContext,
    input: {
      /** The dashboard as plain lines of numbers. */
      dashboard: string;
      /** The approved plans of earlier periods, newest first. */
      earlierPlans: string[];
      today: string;
      revise?: { previous: Evaluation; request: string };
    },
  ): Promise<Evaluation>;
  writePiece(
    context: WritingContext,
    input: {
      platform: Platform;
      scenario: ScenarioContent;
      sources: { title: string; url: string }[];
      /** The scenario writer's angle and brief for this channel, when it gave one. */
      channel?: { angle: string; brief: string };
      /** Which kinds of hook {OWNER} keeps, and how they did once live on this network. */
      hookRecord?: string[];
      feedback?: Feedback;
    },
  ): Promise<WrittenPiece>;
  /** Three new hooks of different kinds for a post, without changing the post. */
  writeHooks(
    context: WritingContext,
    input: { platform: Platform; content: PieceContent; hookRecord?: string[] },
  ): Promise<{ kind: string; text: string }[]>;
  revisePiece(
    context: WritingContext,
    input: { platform: Platform; content: PieceContent; request: string },
  ): Promise<PieceContent>;
  planEdit(
    context: WritingContext,
    input: {
      platform: VideoPlatform;
      title: string;
      script: ScriptPart[];
      phrases: { number: number; start: number; end: number; text: string }[];
      duration: number;
      /** Videos the author likes the editing of, as measured by the studio, with their notes. */
      samples?: { platform: VideoPlatform | null; note: string; measures: SampleMeasures }[];
      /** What the author asked this edit to do, in their own words. Picks prompts from their prompt file. */
      request?: string;
    },
  ): Promise<EditProposal>;
  /** The video editor finds the parts of a long clip that work as short videos on their own. */
  findMoments(
    context: WritingContext,
    input: {
      title: string;
      phrases: { number: number; start: number; end: number; text: string }[];
      duration: number;
      /** For one video of the main moments, about this many seconds long, instead of separate shorts. */
      highlights?: number;
      /** For a flashback hook: a single line from the video to play first, 2 to 9 seconds long. */
      flashback?: boolean;
    },
  ): Promise<MomentsProposal>;
  /** The video editor turns a script into scenes for an animation: cartoon moments, or animated text cards. */
  planAnimation(
    context: WritingContext,
    input: { platform: VideoPlatform; title: string; script: string; style?: AnimationStyle },
  ): Promise<AnimationPlan>;
  /** A Studio tab's draft, from its topic, source, goal and the author's view. */
  writeStudioPost(
    context: WritingContext,
    input: {
      platform: "linkedin" | "telegram" | "story";
      topic: string;
      goal: Goal;
      /** The author's own view; empty when they asked the writer to go without it. */
      angle: string;
      source: { url: string; title: string; summary: string; text: string } | null;
    },
  ): Promise<{ body: string }>;
  /** The Blog tab's article, from the same inputs. */
  writeStudioArticle(
    context: WritingContext,
    input: {
      topic: string;
      goal: Goal;
      angle: string;
      source: { url: string; title: string; summary: string; text: string } | null;
    },
  ): Promise<z.infer<typeof ArticlePieceSchema>>;
  /** The words on a post's brand image, or a change to them the author asked for. */
  writeImageWords(
    context: WritingContext,
    input: { platform: "linkedin" | "telegram" | "website" | "story"; post: string; kind: ImageKind; previous: unknown; request: string },
  ): Promise<z.infer<typeof ImageWordsSchema>>;
  /** The Carousel tab's slide texts, or a change to them the author asked for. */
  writeCarouselSlides(
    context: WritingContext,
    input: {
      topic: string;
      goal: Goal;
      angle: string;
      source: { url: string; title: string; summary: string; text: string } | null;
      previous: Slide[] | null;
      request: string;
    },
  ): Promise<z.infer<typeof CarouselSlidesSchema>>;
  /** The carousel's caption and hashtags from its approved slides, or a change the author asked for. */
  writeCarouselCaption(
    context: WritingContext,
    input: { topic: string; goal: Goal; slides: Slide[]; previous: { caption: string; hashtags: string[] } | null; request: string },
  ): Promise<z.infer<typeof CarouselCaptionSchema>>;
  /** Three titles for the cover slide. */
  writeCoverTitles(context: WritingContext, input: { topic: string; slides: Slide[]; request: string }): Promise<z.infer<typeof CoverTitlesSchema>>;
  /** The Reels tab's script, spoken to camera, opening with the chosen hook; or a change to it the author asked for. */
  writeReelScript(
    context: WritingContext,
    input: {
      topic: string;
      goal: Goal;
      angle: string;
      source: { url: string; title: string; summary: string; text: string } | null;
      hook: string;
      previous: ScriptPart[] | null;
      request: string;
    },
  ): Promise<z.infer<typeof ReelScriptSchema>>;
  /** The reel's caption and hashtags, from its hook and script (or its topic alone for a video that exists). */
  writeReelCaption(
    context: WritingContext,
    input: { topic: string; goal: Goal; hook: string; script: ScriptPart[] | null; previous: { caption: string; hashtags: string[] } | null; request: string },
  ): Promise<z.infer<typeof CarouselCaptionSchema>>;
  /** After the edit: cover titles, caption and hashtags from the words kept in the finished video. */
  writeVideoPackage(
    context: WritingContext,
    input: { platform: VideoPlatform; title: string; spoken: string; script: ScriptPart[] | null; request: string },
  ): Promise<z.infer<typeof VideoPackageSchema>>;
  /** Three titles for the reel's cover. */
  writeReelCoverTitles(
    context: WritingContext,
    input: { topic: string; hook: string; script: ScriptPart[] | null; request: string },
  ): Promise<z.infer<typeof CoverTitlesSchema>>;
  /** A new template's look from its name and type, or a change to it the author asked for. */
  designTemplate(
    context: WritingContext,
    input: { name: string; type: TemplateType; samples: number; previous: unknown; request: string },
  ): Promise<z.infer<typeof TemplateLookSchema>>;
  /** The manager checks a channel's final draft. Ideas and scenarios are checked by you. */
  reviewPiece(
    context: WritingContext,
    input: { platform: Platform; content: PieceContent; scenario: ScenarioContent; sources: { title: string; url: string }[] },
  ): Promise<Review>;
  /** The coach turns feedback into lessons. */
  learn(context: WritingContext, input: LearningInput): Promise<LessonUpdate>;
}

export interface SearchProvider {
  /** With `domains`, searches only those sites, over a longer period, since a few sites publish less often. */
  search(queries: string[], options?: { domains?: string[] }): Promise<SearchResult[]>;
  /** Reads pages the owner pasted. Links that can't be opened come back in `failed`. */
  read?(urls: string[]): Promise<{ pages: SearchResult[]; failed: string[] }>;
}
