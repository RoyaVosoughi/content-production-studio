import { eq } from "drizzle-orm";
import { getTeamSettings } from "../agents/team";
import type { Db } from "../db/client";
import { teamSettings } from "../db/schema";
import { isModelChoice, TIERS, type AiTask, type ModelChoice } from "./routing";

/** The model each team member asks first, as picked on the Connections page. Unpicked ones are automatic. */
export async function modelChoices(db?: Db): Promise<Partial<Record<AiTask, ModelChoice>>> {
  const database = db ?? (await (await import("../db/client")).getDb());
  const saved = (await getTeamSettings(database)).aiModels ?? {};
  return Object.fromEntries(Object.entries(saved).filter(([task, choice]) => task in TIERS && isModelChoice(choice) && choice !== "auto"));
}

/** Saves the picks. Unknown jobs and models are dropped, and "auto" isn't stored. */
export async function saveModelChoices(db: Db, picks: Record<string, string>): Promise<void> {
  await getTeamSettings(db);
  const clean = Object.fromEntries(Object.entries(picks).filter(([task, choice]) => task in TIERS && isModelChoice(choice) && choice !== "auto"));
  await db.update(teamSettings).set({ aiModels: clean }).where(eq(teamSettings.id, 1));
}
