import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { vi } from "vitest";
import type { Db } from "@/lib/db/client";
import { ideas, scenarios, scenarioVersions } from "@/lib/db/schema";
import type { Language } from "@/lib/language";

const PASS = { score: 9, problems: [], instructions: "", noteEn: "Ready for Sam.", noteFa: "آماده برای سم." };

/** A manager that passes every draft and a coach that learns nothing, for tests about other things. */
export function passingTeam() {
  return {
    reviewPiece: vi.fn(async () => PASS),
    learn: vi.fn(async () => ({ agents: [], summaryEn: "", summaryFa: "" })),
  };
}

/**
 * An approved idea with an approved scenario (version 1), in English and optionally a second
 * language, the way a post sent from a Studio tab leaves it. Tests that start from a finished idea use it.
 */
export async function seedIdea(
  db: Db,
  { title = "Idea", second }: { title?: string; second?: { language: Language; title: string } } = {},
) {
  const content = { title: "S", hook: "H", mainPoints: ["1"], angle: "A", example: "E", callToAction: "C" };
  const pairId = randomUUID();
  const make = async (language: Language, ideaTitle: string) => {
    const [idea] = await db
      .insert(ideas)
      .values({ pairId, language, title: ideaTitle, hook: "H", angle: "A", whyNow: "N", pillar: "P", sources: [], status: "approved" })
      .returning();
    await db.insert(scenarios).values({ ideaId: idea.id, currentVersion: 1, approvedVersion: 1, channels: null });
    await db.insert(scenarioVersions).values({ ideaId: idea.id, version: 1, content, origin: "edit" });
    return idea;
  };
  const idea = await make("en", title);
  const sibling = second ? await make(second.language, second.title) : null;
  return { idea, sibling };
}

/** Saves an edit to a scenario: a new version that is not approved yet. */
export async function editScenario(db: Db, ideaId: string, title: string) {
  const [row] = await db.select().from(scenarios).where(eq(scenarios.ideaId, ideaId));
  const version = row.currentVersion + 1;
  await db.update(scenarios).set({ currentVersion: version, approvedVersion: null }).where(eq(scenarios.ideaId, ideaId));
  await db
    .insert(scenarioVersions)
    .values({ ideaId, version, content: { title, hook: "H", mainPoints: ["1"], angle: "A", example: "E", callToAction: "C" }, origin: "edit" });
  return version;
}

/** Approves one version of a scenario. */
export async function approveScenarioVersion(db: Db, ideaId: string, version: number) {
  await db.update(scenarios).set({ approvedVersion: version }).where(eq(scenarios.ideaId, ideaId));
}
