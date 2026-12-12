import { cleanSources, type FetchText } from "./sources";
import { allSkills } from "./agents/skills";
import { and, desc, eq, ne } from "drizzle-orm";
import { instructionsFor, learnFromFeedback, lessonsFor } from "./agents/team";
import { tavilySearch } from "./ai/tavily";
import type { SearchProvider, WritingContext, WritingModel } from "./ai/types";
import { studioWriter } from "./ai/writer";
import { emptyBrandKit, type BrandKitFields } from "./brand-seed";
import { getDb, type Db } from "./db/client";
import { brandKits, ideas, scenarios, scenarioVersions } from "./db/schema";
import { StudioError } from "./errors";
import { type Language } from "./language";
import { getProfile } from "./profile";

export type StudioDeps = {
  db: Db;
  writer: WritingModel;
  searcher: SearchProvider;
  /** Reads an RSS feed; the real web unless a test passes its own. */
  fetchFeed?: FetchText;
};

export async function defaultDeps(): Promise<StudioDeps> {
  return { db: await getDb(), writer: studioWriter, searcher: tavilySearch };
}

export async function getBrandKit(db: Db, language: Language) {
  await db
    .insert(brandKits)
    .values({ language, ...emptyBrandKit() })
    .onConflictDoNothing();
  const [kit] = await db.select().from(brandKits).where(eq(brandKits.language, language));
  return kit;
}

export async function saveBrandKit(db: Db, language: Language, fields: BrandKitFields & { sources?: string[] }) {
  await getBrandKit(db, language);
  const { sources, ...kit } = fields;
  await db
    .update(brandKits)
    .set({ ...kit, ...(sources ? { sources: cleanSources(sources) } : {}), isDraft: false, updatedAt: new Date() })
    .where(eq(brandKits.language, language));
}

export async function writingContext(db: Db, language: Language): Promise<WritingContext> {
  const { positioning, audience, pillars, voiceGuide, avoid, samples, searchTopics } = await getBrandKit(
    db,
    language,
  );
  const profile = await getProfile(db);
  return {
    language,
    owner: profile ? { name: profile.name, languages: profile.languages } : undefined,
    brand: { positioning, audience, pillars, voiceGuide, avoid, samples, searchTopics },
    lessons: await lessonsFor(db, language),
    instructions: await instructionsFor(db, language),
    skills: await allSkills(db),
  };
}

export async function requireIdea(db: Db, id: string) {
  const [idea] = await db.select().from(ideas).where(eq(ideas.id, id));
  if (!idea) throw new StudioError("This idea no longer exists.");
  return idea;
}

/** The same idea in the other content language. Null when the person writes in only one language. */
export async function getSibling(db: Db, idea: { id: string; pairId: string }) {
  const [sibling] = await db
    .select()
    .from(ideas)
    .where(and(eq(ideas.pairId, idea.pairId), ne(ideas.id, idea.id)));
  return sibling ?? null;
}

/** The most links read from one request, to keep the search credits and the prompt small. */
const MAX_LINKS = 5;

/** Separates the links someone pasted from the words around them. */
export function splitLinks(input: string): { request: string; links: string[] } {
  const found = input.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  const links = [...new Set(found.map((link) => link.replace(/[.,;:!?)\]]+$/, "")))].slice(0, MAX_LINKS);
  const request = input.replace(/https?:\/\/[^\s<>"']+/gi, " ").replace(/\s+/g, " ").trim();
  return { request, links };
}

export async function getScenario(db: Db, ideaId: string) {
  const [scenario] = await db.select().from(scenarios).where(eq(scenarios.ideaId, ideaId));
  if (!scenario) return null;
  const versions = await db
    .select()
    .from(scenarioVersions)
    .where(eq(scenarioVersions.ideaId, ideaId))
    .orderBy(desc(scenarioVersions.version));
  const current = versions.find((version) => version.version === scenario.currentVersion);
  if (!current) throw new Error(`Scenario ${ideaId} is missing version ${scenario.currentVersion}`);
  return { ...scenario, versions, current };
}

/** The main content language, which the coach's context is built in. */
async function mainLanguage(db: Db): Promise<Language> {
  return (await getProfile(db))?.languages[0] ?? "en";
}

/** The coach learns whenever enough feedback has built up. Run after your actions, outside your wait. */
export async function learnInBackground() {
  try {
    const { db, writer } = await defaultDeps();
    await learnFromFeedback({ db, writer }, await writingContext(db, await mainLanguage(db)));
  } catch (error) {
    console.error("The learning coach couldn't finish:", error);
  }
}

/** "Learn now": the coach runs even with only a little new feedback. */
export async function learnNow({ db, writer }: Pick<StudioDeps, "db" | "writer">) {
  await learnFromFeedback({ db, writer }, await writingContext(db, await mainLanguage(db)), { force: true });
}
