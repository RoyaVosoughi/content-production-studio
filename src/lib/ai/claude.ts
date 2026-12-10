import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { StudioError } from "../errors";
import { AiUnavailableError } from "./errors";
import type { GenerateJson } from "./writer";

/** The Claude model used when none is picked. */
export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";

/** Models that can hand a declined request to another Claude model on Anthropic's side. Haiku can't. */
const WITH_FALLBACKS = new Set(["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5"]);

/** Asks one Claude model for JSON matching the schema. */
export const claudeJson = (model: string = DEFAULT_CLAUDE_MODEL): GenerateJson => async (system, prompt, schema) => {
  // A stuck request gives up after three minutes, so the next model in line can answer instead.
  const client = new Anthropic({ timeout: 180_000, maxRetries: 1 });
  try {
    const response = await client.beta.messages.parse({
      model,
      max_tokens: 16000,
      ...(WITH_FALLBACKS.has(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      output_config: { effort: "high", format: betaZodOutputFormat(schema) },
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: prompt }],
    });
    if (response.stop_reason === "refusal") {
      throw new StudioError("Claude declined this request. Try rewording it.");
    }
    if (response.stop_reason === "max_tokens" || response.parsed_output == null) {
      throw new StudioError("Claude's answer was incomplete, so nothing was saved. Please try again.");
    }
    return response.parsed_output as ReturnType<typeof schema.parse>;
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      throw new StudioError("Claude rejected the API key. Check ANTHROPIC_API_KEY in .env.local.");
    }
    // Busy, limited or unreachable: the next model in line answers instead of the step failing.
    if (error instanceof Anthropic.RateLimitError) {
      throw new AiUnavailableError("Claude's rate limit was reached.", "limit");
    }
    if (error instanceof Anthropic.APIConnectionError) {
      throw new AiUnavailableError("Couldn't reach Claude, or it took too long to answer.", "offline");
    }
    if (error instanceof Anthropic.InternalServerError || error instanceof Anthropic.RequestTimeoutError) {
      throw new AiUnavailableError("Claude is busy right now.", "busy");
    }
    throw error;
  }
};
