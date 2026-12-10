import { DEFAULT_MODELS } from "./routing";

/**
 * The models you can pick from on the Connections page. Gemini and OpenRouter are asked for their
 * current lists, so new models show up without a code change; Claude's list is fixed, because each
 * model there needs slightly different request settings (see claude.ts).
 */
export type ModelOption = { model: string; label: string };
export type ModelLists = { gemini: ModelOption[]; openrouter: ModelOption[]; claude: ModelOption[] };

export const CLAUDE_MODELS: ModelOption[] = [
  { model: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
  { model: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { model: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { model: "claude-fable-5-2", label: "Claude Fable 5.2" },
];

/** Gemini models that make speech, images, music, embeddings or live audio can't write a post. */
const NOT_FOR_WRITING = /tts|image|banana|embedding|live|transcribe|robotics|computer-use|omni|lyria|audio|customtools|deep-research|antigravity|decision|aqa/i;

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`${response.status} from ${new URL(url).host}`);
  return response.json();
}

async function geminiModels(): Promise<ModelOption[]> {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return [];
  const body = (await getJson("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { "x-goog-api-key": key })) as {
    models?: { name?: string; displayName?: string; supportedGenerationMethods?: string[] }[];
  };
  return (body.models ?? [])
    .map((entry) => ({ model: (entry.name ?? "").replace(/^models\//, ""), label: entry.displayName ?? "", methods: entry.supportedGenerationMethods ?? [] }))
    .filter((entry) => /^(gemini|gemma)-/.test(entry.model) && entry.methods.includes("generateContent") && !NOT_FOR_WRITING.test(entry.model))
    .map(({ model, label }) => ({ model, label: label || model }));
}

/** OpenRouter's free models that answer in text. The list is public, so it needs no key. */
async function openRouterModels(): Promise<ModelOption[]> {
  if (!process.env.OPENROUTER_API_KEY?.trim()) return [];
  const body = (await getJson("https://openrouter.ai/api/v1/models")) as {
    data?: { id: string; name?: string; architecture?: { output_modalities?: string[] } }[];
  };
  return (body.data ?? [])
    .filter((entry) => entry.id.endsWith(":free") && (entry.architecture?.output_modalities ?? ["text"]).every((kind) => kind === "text"))
    .map((entry) => ({ model: entry.id, label: entry.name ?? entry.id }));
}

const byLabel = (a: ModelOption, b: ModelOption) => a.label.localeCompare(b.label);

/** A list that couldn't be fetched falls back to the models the studio uses anyway. */
async function orFallback(list: () => Promise<ModelOption[]>, fallback: ModelOption[]): Promise<{ options: ModelOption[]; fetched: boolean }> {
  try {
    const options = await list();
    return { options: options.length ? options.sort(byLabel) : fallback, fetched: true };
  } catch (error) {
    console.error("Couldn't list AI models:", error);
    return { options: fallback, fetched: false };
  }
}

const HOUR = 60 * 60 * 1000;
const cache = globalThis as unknown as { __studioModelLists?: { at: number; lists: ModelLists; complete: boolean } };

/** The lists, kept for an hour (or a few minutes after a failed fetch) so the page stays fast. */
export async function modelLists(now = Date.now()): Promise<ModelLists> {
  const saved = cache.__studioModelLists;
  if (saved && now - saved.at < (saved.complete ? HOUR : 5 * 60 * 1000)) return saved.lists;
  const geminiFallback = [...new Set([process.env.GEMINI_WRITER_MODEL?.trim() || DEFAULT_MODELS.writer, process.env.GEMINI_LIGHT_MODEL?.trim() || DEFAULT_MODELS.light])].map(
    (model) => ({ model, label: model }),
  );
  const [gemini, openrouter] = await Promise.all([orFallback(geminiModels, geminiFallback), orFallback(openRouterModels, [])]);
  const lists = { gemini: gemini.options, openrouter: openrouter.options, claude: CLAUDE_MODELS };
  cache.__studioModelLists = { at: now, lists, complete: gemini.fetched && openrouter.fetched };
  return lists;
}
