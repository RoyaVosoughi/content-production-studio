import type { AgentId } from "../agents/roster";
import { StudioError } from "../errors";
import { claudeJson, DEFAULT_CLAUDE_MODEL } from "./claude";
import { AiUnavailableError } from "./errors";
import { geminiJson } from "./gemini";
import { openRouterJson, openRouterModelJson } from "./openrouter";
import type { GenerateJson } from "./writer";

/**
 * Which AI answers each job, cheapest first. The studio is meant to cost nothing in daily use:
 *
 * - Writing (ideas, scenarios, posts): Gemini Flash, which writes best but has a small free allowance
 *   (about 20 requests a day), then Gemini Flash-Lite (about 500 a day), then OpenRouter's free models.
 * - Checking, teaching and setup (manager, coach, reading a brand file): Flash-Lite first, since these
 *   don't need the stronger writer.
 * - Claude only for the jobs named in CLAUDE_AGENTS (the video editor by default), and only when
 *   ANTHROPIC_API_KEY is set, because it costs money for every request.
 *
 * On the Connections page you can pick a different first model for any team member; see ModelChoice.
 *
 * Free limits and model names change; the names can be set in .env.local without touching code.
 */
export type AiTask = AgentId | "setup";
export type Tier = "writer" | "light";

export const TIERS: Record<AiTask, Tier> = {
  scout: "writer",
  storyteller: "writer",
  telegram: "writer",
  linkedin: "writer",
  carousel: "writer",
  scriptwriter: "writer",
  blogger: "writer",
  editor: "writer",
  manager: "light",
  coach: "light",
  setup: "light",
};

export const DEFAULT_MODELS = { writer: "gemini-3.8-flash", light: "gemini-3.5-flash-lite" } as const;

/** One model to try. */
export type Step = { provider: "claude" | "gemini" | "openrouter"; model: string };

const env = (name: string) => process.env[name]?.trim() || "";

/** The jobs that may use Claude, from CLAUDE_AGENTS (comma separated). The video editor by default. */
export function claudeTasks(): string[] {
  const raw = process.env.CLAUDE_AGENTS;
  const list = raw === undefined ? ["editor"] : raw.split(",");
  return list.map((item) => item.trim()).filter(Boolean);
}

/**
 * The model a team member asks first, picked on the Connections page: "auto", or a provider and model
 * such as "gemini:gemini-3.8-flash", "openrouter:google/gemma-4-31b-it:free" or "claude:claude-sonnet-5-5".
 * "auto" keeps the cheapest-first line above. Any other pick goes first, and the free models follow it
 * as backups, so a used-up allowance never stops the work.
 */
export type ModelChoice = string;
const PROVIDERS = ["gemini", "openrouter", "claude"] as const;
const MODEL_NAME = /^[\w.\-/:]{1,120}$/;

/** The first picks, before any model could be named. They still work. */
const OLD_CHOICES: Record<string, () => string> = {
  "gemini-writer": () => `gemini:${env("GEMINI_WRITER_MODEL") || DEFAULT_MODELS.writer}`,
  "gemini-light": () => `gemini:${env("GEMINI_LIGHT_MODEL") || DEFAULT_MODELS.light}`,
  openrouter: () => "openrouter:free",
  claude: () => `claude:${DEFAULT_CLAUDE_MODEL}`,
};

/** The model a pick stands for, whether or not its key is set. Null for "auto" or anything unknown. */
export function parseChoice(choice: string): Step | null {
  const value = OLD_CHOICES[choice]?.() ?? choice;
  const split = value.indexOf(":");
  const provider = value.slice(0, split) as Step["provider"];
  const model = value.slice(split + 1);
  if (split < 1 || !PROVIDERS.includes(provider) || !MODEL_NAME.test(model)) return null;
  return { provider, model };
}

export function isModelChoice(value: unknown): value is ModelChoice {
  return typeof value === "string" && (value === "auto" || parseChoice(value) !== null);
}

const KEYS: Record<Step["provider"], string> = { gemini: "GEMINI_API_KEY", openrouter: "OPENROUTER_API_KEY", claude: "ANTHROPIC_API_KEY" };

/** Whether the key a model needs is set. */
export function hasKey(provider: Step["provider"]): boolean {
  return Boolean(env(KEYS[provider]));
}

/** The models to try for a job, in order. */
export function modelChain(task: AiTask, choice: ModelChoice = "auto"): Step[] {
  const writer = env("GEMINI_WRITER_MODEL") || DEFAULT_MODELS.writer;
  const light = env("GEMINI_LIGHT_MODEL") || DEFAULT_MODELS.light;
  const steps: Step[] = [];
  if (choice === "auto" && env("ANTHROPIC_API_KEY") && claudeTasks().includes(task)) steps.push({ provider: "claude", model: DEFAULT_CLAUDE_MODEL });
  if (env("GEMINI_API_KEY")) {
    const models = TIERS[task] === "writer" ? [writer, light] : [light];
    for (const model of [...new Set(models)]) steps.push({ provider: "gemini", model });
  }
  if (env("OPENROUTER_API_KEY")) steps.push({ provider: "openrouter", model: "free" });
  const first = parseChoice(choice);
  if (!first || !hasKey(first.provider)) return steps;
  return [first, ...steps.filter((step) => step.provider !== first.provider || step.model !== first.model)];
}

/** Each team member's saved pick. Reading it must never stop the work, so a failure means automatic. */
async function savedChoice(task: AiTask): Promise<ModelChoice> {
  try {
    const { modelChoices } = await import("./model-choices");
    return (await modelChoices())[task] ?? "auto";
  } catch (error) {
    console.error("Couldn't read the chosen AI models:", error);
    return "auto";
  }
}

function generatorFor(step: Step): GenerateJson {
  if (step.provider === "claude") return claudeJson(step.model);
  if (step.provider === "gemini") return geminiJson(step.model);
  return step.model === "free" ? openRouterJson : openRouterModelJson(step.model);
}

/** How long to wait before going through the models once more when all of them were busy or offline. */
const RETRY_PAUSE_MS = 15_000;

/**
 * Asks the first model in line, and moves to the next only when one can't answer right now (its free
 * limit is used up, it's busy, or it's offline). A real problem, such as a wrong key, stops at once.
 * When every model was busy or offline, which is often a blip such as a laptop just waking up, it
 * waits a moment and goes through the line once more. A used-up allowance isn't tried again.
 */
export function routedJson(task: AiTask, pauseMs = RETRY_PAUSE_MS): GenerateJson {
  return async (system, prompt, schema) => {
    const chain = modelChain(task, await savedChoice(task));
    if (chain.length === 0) {
      throw new StudioError("Add a free GEMINI_API_KEY (or OPENROUTER_API_KEY) to .env.local, then restart the studio.");
    }
    let misses: AiUnavailableError[] = [];
    for (let round = 0; round < 2; round++) {
      if (round === 1) {
        if (misses.every((miss) => miss.reason === "limit")) break;
        console.error(`No AI model answered; trying again in ${Math.round(pauseMs / 1000)} seconds.`);
        await new Promise((resolve) => setTimeout(resolve, pauseMs));
      }
      misses = [];
      for (const step of chain) {
        try {
          return await generatorFor(step)(system, prompt, schema);
        } catch (error) {
          if (!(error instanceof AiUnavailableError)) throw error;
          console.error(`AI ${step.provider}:${step.model} couldn't answer (${error.reason}): ${error.message}`);
          misses.push(error);
        }
      }
    }
    const last = misses.at(-1);
    if (misses.every((miss) => miss.reason === "limit")) {
      throw new StudioError("Today's free AI allowance is used up on every model. Try again later, or tomorrow.");
    }
    throw new StudioError(last?.message ?? "No AI model answered, so nothing was saved. Please try again in a few minutes.");
  };
}

/** Every AI job goes through the routing, picked by the agent doing it. */
export const routedGenerate: GenerateJson = (system, prompt, schema, meta) => routedJson(meta?.agent ?? "setup")(system, prompt, schema);
