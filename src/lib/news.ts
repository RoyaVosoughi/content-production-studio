import { and, desc, eq, gte } from "drizzle-orm";
import { describeEdit, recordOwnerFeedback } from "./agents/team";
import type { NewsAnalysis, SearchResult } from "./ai/types";
import type { Db } from "./db/client";
import { newsItems } from "./db/schema";
import { topicWords } from "./duplicate";
import { StudioError } from "./errors";
import { approvedPlanLines, latestApprovedPlan } from "./evaluation";
import { bestAndWorst, patternsOf } from "./insights";
import type { Language } from "./language";
import { cleanChannel, isNewsChannel, type NewsChannel } from "./news-channels";
import { requireProfile } from "./profile";
import { resultsOverview, type RankedRow } from "./results";
import { parseSources, pickFeedItems, readFeeds } from "./sources";
import { getBrandKit, splitLinks, writingContext, type StudioDeps } from "./studio";
import { MIN_COMPARED_FOR_ADVICE, weekLessons } from "./weekly";

// Step 1, before the studio: collect the week's news, drop repeats and what doesn't fit the brand,
// analyse what is left, and let you send each item to a channel's queue. One agent, the Idea Scout.

/** The most items analysed in one run, so it stays one AI request that a free model can answer. */
export const MAX_CANDIDATES = 20;
const SNIPPET_LENGTH = 800;
const MAX_QUERIES = 4;
/** "This week's news": what the page lists, apart from items already sent to a queue. */
export const NEWS_DAYS = 7;
/** Headlines that share this much of their words are the same story from two places. */
const SAME_STORY = 0.7;

export type NewsItem = typeof newsItems.$inferSelect;
export type NewsFilter = "all" | "unrouted" | "sent";

/** One address for one page: no tracking parameters, anchor, "www." or closing slash. Null unless it's a web address. */
export function normalizeUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.hash = "";
  url.hostname = url.hostname.replace(/^www\./, "");
  for (const name of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$|mc_)/i.test(name)) url.searchParams.delete(name);
  }
  return url.toString().replace(/\/(?=$|\?)/, "");
}

function sameStory(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  const shared = [...a].filter((word) => b.has(word)).length;
  return shared / (a.size + b.size - shared) >= SAME_STORY;
}

/** The free first filter, in plain code: web addresses only, each story once, nothing listed before. */
export function dropRepeats(results: SearchResult[], known: { url: string; title: string }[]): SearchResult[] {
  const urls = new Set(known.map((item) => normalizeUrl(item.url) ?? item.url));
  const titles = known.map((item) => topicWords(item.title));
  return results.flatMap((result) => {
    const url = normalizeUrl(result.url);
    if (!url || urls.has(url)) return [];
    const words = topicWords(result.title);
    if (titles.some((other) => sameStory(words, other))) return [];
    urls.add(url);
    titles.push(words);
    return [{ ...result, url }];
  });
}

export type ActionPlan = {
  /** Posts of the last 7 days that beat your usual, and those that clearly fell short. */
  strong: string[];
  weak: string[];
  /** The topic that does best across all your compared posts, once there are enough of them. */
  focus: string | null;
};

/** What was strong, what was weak and what to work on more, from your results. Code only, no AI. */
export function actionPlanFrom(rows: RankedRow[], now = new Date()): ActionPlan {
  const week = weekLessons(rows, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6));
  const compared = rows.filter((row) => row.score !== null);
  const topics = compared.length >= MIN_COMPARED_FOR_ADVICE ? bestAndWorst(patternsOf(compared).topics, 2) : null;
  return {
    strong: [...new Set(week.worked.map((row) => row.ideaTitle))],
    weak: [...new Set(week.weak.map((row) => row.ideaTitle))],
    focus: topics && topics.best.score >= 1 ? topics.best.key : null,
  };
}

/** One language's plan, so its titles and topics are in the language you're working in. */
export async function actionPlan(db: Db, language: Language, now = new Date()): Promise<ActionPlan> {
  const rows = await resultsOverview(db);
  return actionPlanFrom(rows.filter((row) => row.language === language), now);
}

/** What the scout weighs: the plan you approved after the last evaluation, then the week's numbers. */
async function scoutPlanLines(db: Db, language: Language, now = new Date()): Promise<string[]> {
  return [...approvedPlanLines(await latestApprovedPlan(db, language)), ...planLines(await actionPlan(db, language, now))];
}

const planLines = (plan: ActionPlan) => [
  ...plan.strong.map((title) => `Strong this week: ${title}`),
  ...plan.weak.map((title) => `Weak this week: ${title}`),
  ...(plan.focus ? [`Work more on the topic: ${plan.focus}`] : []),
];

/** An analysis as it is saved, with a channel and an importance the studio understands. */
function analysisFields(analysis: NewsAnalysis) {
  return {
    title: analysis.title.trim(),
    summary: analysis.summary.trim(),
    angle: analysis.angle.trim(),
    importance: Math.min(5, Math.max(1, Math.round(analysis.importance) || 3)),
    suggested: cleanChannel(analysis.channel),
  };
}

const BRAND_FIRST = "Tell the scout about your brand first: fill in the Brand Kit on the Scout page and save it.";

/** Whether the scout knows enough about the brand to judge what news fits it. */
export function brandReady(kit: { isDraft: boolean; positioning: string; pillars: string[] }): boolean {
  return !kit.isDraft && kit.positioning.trim() !== "" && kit.pillars.length > 0;
}

/**
 * Collects news, removes repeats, and has the scout analyse what is left. With only links in the box,
 * just those pages are read, so pasting a link costs no search. Returns the number of new items.
 */
export async function collectNews(
  { db, writer, searcher, fetchFeed }: StudioDeps,
  language: Language,
  input: string,
  stopIfAsked: () => void = () => {},
  now = new Date(),
): Promise<number> {
  const profile = await requireProfile(db);
  if (!profile.languages.includes(language)) throw new StudioError("Choose one of your content languages first.");
  if (!brandReady(await getBrandKit(db, language))) throw new StudioError(BRAND_FIRST);
  const context = await writingContext(db, language);
  const { request, links } = splitLinks(input);
  const shared = links.length && searcher.read ? await searcher.read(links) : { pages: [], failed: links };
  stopIfAsked();
  const linksOnly = links.length > 0 && !request;
  if (linksOnly && shared.pages.length === 0) {
    throw new StudioError("The link couldn't be opened. Try another one, or write a few words about what you want.");
  }

  let found: SearchResult[] = [];
  let feedItems: SearchResult[] = [];
  if (!linksOnly) {
    const { domains, feeds } = parseSources((await getBrandKit(db, language)).sources);
    const topics = context.brand.searchTopics;
    const queries = [...(request ? [request] : []), ...topics].slice(0, MAX_QUERIES);
    if (queries.length === 0 && feeds.length === 0 && shared.pages.length === 0) {
      throw new StudioError("Add at least one search topic or source to the Brand Kit.");
    }
    const [web, own, read] = await Promise.all([
      queries.length ? searcher.search(queries) : Promise.resolve([]),
      queries.length && domains.length ? searcher.search(queries, { domains }) : Promise.resolve([]),
      feeds.length ? readFeeds(feeds, fetchFeed, now) : Promise.resolve({ items: [], report: [] }),
    ]);
    // Your own sources go ahead of the wider web.
    found = [...own, ...web];
    feedItems = pickFeedItems(read.items, [request, ...topics]);
  }
  stopIfAsked();

  const known = await db.select({ url: newsItems.url, title: newsItems.title }).from(newsItems).where(eq(newsItems.language, language));
  const candidates = dropRepeats([...shared.pages, ...feedItems, ...found], known).slice(0, MAX_CANDIDATES);
  if (candidates.length === 0) throw new StudioError("Nothing new since the last time: these items are already on your list.");

  const pasted = new Set(shared.pages.map((page) => normalizeUrl(page.url)));
  const analysed = await writer.analyseNews(context, {
    items: candidates.map((item, index) => ({
      number: index + 1,
      title: item.title,
      url: item.url,
      content: item.content.slice(0, SNIPPET_LENGTH),
      publishedDate: item.publishedDate,
      pasted: pasted.has(item.url),
    })),
    focus: request,
    actionPlan: await scoutPlanLines(db, language, now),
    today: now.toISOString().slice(0, 10),
  });
  stopIfAsked();

  const seen = new Set<number>();
  const rows = analysed.flatMap((analysis) => {
    const number = Math.round(analysis.number);
    const source = candidates[number - 1];
    // What you pasted yourself stays, whatever the scout thinks of its relevance.
    if (!source || seen.has(number) || (!analysis.relevant && !pasted.has(source.url))) return [];
    seen.add(number);
    const fields = analysisFields(analysis);
    return [
      {
        ...fields,
        title: fields.title || source.title,
        language,
        url: source.url,
        publishedDate: source.publishedDate,
        excerpt: source.content.slice(0, SNIPPET_LENGTH),
        createdAt: now,
      },
    ];
  });
  if (rows.length === 0) throw new StudioError("None of what was found fits your brand. Try a topic, or change your search topics.");
  const saved = await db.insert(newsItems).values(rows).onConflictDoNothing().returning({ id: newsItems.id });
  return saved.length;
}

/** One language's list. "All" and "unrouted" cover the last 7 days; "sent" keeps everything in a queue. */
export async function listNews(db: Db, language: Language, filter: NewsFilter = "all", channel?: NewsChannel, now = new Date()) {
  const since = new Date(now.getTime() - NEWS_DAYS * 24 * 60 * 60 * 1000);
  const rows = await db
    .select()
    .from(newsItems)
    .where(and(eq(newsItems.language, language), filter === "sent" ? undefined : gte(newsItems.createdAt, since)))
    .orderBy(desc(newsItems.createdAt), desc(newsItems.importance), newsItems.id);
  if (filter === "unrouted") return rows.filter((item) => item.routes.length === 0);
  if (filter === "sent") return rows.filter((item) => (channel ? item.routes.includes(channel) : item.routes.length > 0));
  return rows;
}

async function requireNews(db: Db, id: string): Promise<NewsItem> {
  const [item] = await db.select().from(newsItems).where(eq(newsItems.id, id));
  if (!item) throw new StudioError("This news item no longer exists.");
  return item;
}

/** Sends an item to a channel's queue, or takes it out again when it's already there. True when it was sent. */
export async function toggleRoute(db: Db, id: string, channel: string): Promise<boolean> {
  if (!isNewsChannel(channel)) throw new StudioError("Unknown channel.");
  const item = await requireNews(db, id);
  const routes = item.routes.includes(channel) ? item.routes.filter((other) => other !== channel) : [...item.routes, channel];
  await db.update(newsItems).set({ routes }).where(eq(newsItems.id, id));
  return routes.includes(channel);
}

/** Analyses one item again, following your feedback. */
export async function reanalyseNews({ db, writer }: StudioDeps, id: string, request: string) {
  const item = await requireNews(db, id);
  const language = item.language as Language;
  await recordOwnerFeedback(db, {
    agent: "scout",
    language,
    kind: "refined",
    subject: item.id,
    detail: `{OWNER} asked to change the analysis of "${item.title}" (angle: ${item.angle}): ${request}`,
  });
  const [analysis] = await writer.analyseNews(await writingContext(db, language), {
    items: [{ number: 1, title: item.title, url: item.url, content: item.excerpt, publishedDate: item.publishedDate, pasted: true }],
    focus: "",
    actionPlan: await scoutPlanLines(db, language),
    today: new Date().toISOString().slice(0, 10),
    revise: { previous: { summary: item.summary, angle: item.angle, importance: item.importance, channel: item.suggested }, request },
  });
  if (!analysis) throw new StudioError("No analysis came back. Please try again.");
  const fields = analysisFields(analysis);
  await db
    .update(newsItems)
    .set({ ...fields, title: fields.title || item.title })
    .where(eq(newsItems.id, id));
}

/** Your own wording for an item's summary and angle. The scout learns from the change. */
export async function saveNewsEdit(db: Db, id: string, edit: { summary: string; angle: string }) {
  const item = await requireNews(db, id);
  if (!edit.summary.trim()) throw new StudioError("The summary is empty.");
  const next = { summary: edit.summary.trim().slice(0, 2000), angle: edit.angle.trim().slice(0, 1000) };
  const change = describeEdit(item, next, ["summary", "angle"]);
  if (!change) return;
  await db.update(newsItems).set(next).where(eq(newsItems.id, id));
  await recordOwnerFeedback(db, {
    agent: "scout",
    language: item.language as Language,
    kind: "edit",
    subject: item.id,
    detail: `{OWNER} edited the analysis of "${item.title}": ${change}`,
  });
}
