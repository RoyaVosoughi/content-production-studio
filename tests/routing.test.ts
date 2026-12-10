import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { interactionText } from "@/lib/ai/gemini";
import { isModelChoice, modelChain } from "@/lib/ai/routing";

const KEYS = ["GEMINI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "CLAUDE_AGENTS", "GEMINI_WRITER_MODEL", "GEMINI_LIGHT_MODEL"];
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
});
afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  vi.unstubAllGlobals();
  vi.resetModules();
});

const names = (task: Parameters<typeof modelChain>[0], choice?: Parameters<typeof modelChain>[1]) =>
  modelChain(task, choice).map((step) => `${step.provider}:${step.model}`);

describe("which model each team member uses", () => {
  it("writers try Gemini Flash, then Flash-Lite, then OpenRouter's free models", () => {
    process.env.GEMINI_API_KEY = "g";
    process.env.OPENROUTER_API_KEY = "o";
    expect(names("linkedin")).toEqual(["gemini:gemini-3.8-flash", "gemini:gemini-3.5-flash-lite", "openrouter:free"]);
  });

  it("the manager, coach and setup go straight to the light model", () => {
    process.env.GEMINI_API_KEY = "g";
    expect(names("manager")).toEqual(["gemini:gemini-3.5-flash-lite"]);
    expect(names("setup")).toEqual(["gemini:gemini-3.5-flash-lite"]);
  });

  it("uses Claude only for the video editor by default, and only with its key", () => {
    process.env.GEMINI_API_KEY = "g";
    expect(names("editor")[0]).toBe("gemini:gemini-3.8-flash");
    process.env.ANTHROPIC_API_KEY = "a";
    expect(names("editor")[0]).toBe("claude:claude-opus-5-5");
    expect(names("linkedin")[0]).toBe("gemini:gemini-3.8-flash");
  });

  it("CLAUDE_AGENTS can turn Claude off or give it to others", () => {
    process.env.ANTHROPIC_API_KEY = "a";
    process.env.CLAUDE_AGENTS = "";
    expect(names("editor")).toEqual([]);
    process.env.CLAUDE_AGENTS = "storyteller, editor";
    expect(names("storyteller")).toEqual(["claude:claude-opus-5-5"]);
  });

  it("model names can be changed in .env.local", () => {
    process.env.GEMINI_API_KEY = "g";
    process.env.GEMINI_WRITER_MODEL = "gemini-flash-latest";
    process.env.GEMINI_LIGHT_MODEL = "gemini-flash-latest";
    expect(names("scout")).toEqual(["gemini:gemini-flash-latest"]);
  });

  it("a picked model goes first, with the free models behind it", () => {
    process.env.GEMINI_API_KEY = "g";
    process.env.OPENROUTER_API_KEY = "o";
    expect(names("linkedin", "openrouter")).toEqual(["openrouter:free", "gemini:gemini-3.8-flash", "gemini:gemini-3.5-flash-lite"]);
    expect(names("linkedin", "gemini-light")).toEqual(["gemini:gemini-3.5-flash-lite", "gemini:gemini-3.8-flash", "openrouter:free"]);
    expect(names("manager", "gemini-writer")).toEqual(["gemini:gemini-3.8-flash", "gemini:gemini-3.5-flash-lite", "openrouter:free"]);
  });

  it("Claude can be picked for anyone, and picking another model takes it away from the editor", () => {
    process.env.GEMINI_API_KEY = "g";
    process.env.ANTHROPIC_API_KEY = "a";
    expect(names("linkedin", "claude")).toEqual(["claude:claude-opus-5-5", "gemini:gemini-3.8-flash", "gemini:gemini-3.5-flash-lite"]);
    expect(names("editor", "gemini-writer")).toEqual(["gemini:gemini-3.8-flash", "gemini:gemini-3.5-flash-lite"]);
  });

  it("any listed model can be picked by name", () => {
    process.env.GEMINI_API_KEY = "g";
    process.env.OPENROUTER_API_KEY = "o";
    process.env.ANTHROPIC_API_KEY = "a";
    expect(names("scout", "gemini:gemini-2.5-pro")).toEqual(["gemini:gemini-2.5-pro", "gemini:gemini-3.8-flash", "gemini:gemini-3.5-flash-lite", "openrouter:free"]);
    expect(names("coach", "openrouter:google/gemma-4-31b-it:free")).toEqual(["openrouter:google/gemma-4-31b-it:free", "gemini:gemini-3.5-flash-lite", "openrouter:free"]);
    expect(names("blogger", "claude:claude-sonnet-5-5")[0]).toBe("claude:claude-sonnet-5-5");
  });

  it("ignores a pick it can't read", () => {
    process.env.GEMINI_API_KEY = "g";
    for (const bad of ["", "mystery:model", "gemini:", "gemini:has spaces"]) expect(isModelChoice(bad)).toBe(false);
    expect(names("manager", "mystery:model")).toEqual(["gemini:gemini-3.5-flash-lite"]);
  });

  it("a pick without its key falls back to the automatic line", () => {
    process.env.GEMINI_API_KEY = "g";
    expect(names("scout", "claude")).toEqual(["gemini:gemini-3.8-flash", "gemini:gemini-3.5-flash-lite"]);
  });

  it("works with only OpenRouter, as before", () => {
    process.env.OPENROUTER_API_KEY = "o";
    expect(names("scout")).toEqual(["openrouter:free"]);
  });
});

describe("Gemini answers", () => {
  it("reads the text from the model's output steps", () => {
    const body = {
      status: "completed",
      steps: [
        { type: "thought", content: [{ type: "text", text: "thinking" }] },
        { type: "model_output", content: [{ type: "text", text: '{"a":' }, { type: "text", text: "1}" }] },
      ],
    };
    expect(interactionText(body)).toBe('{"a":1}');
    expect(interactionText({ output_text: "hi" })).toBe("hi");
    expect(interactionText(null)).toBe("");
  });
});

describe("falling back when a free allowance runs out", () => {
  const schema = z.object({ ok: z.boolean() });
  const geminiAnswer = (text: string) =>
    new Response(JSON.stringify({ status: "completed", steps: [{ type: "model_output", content: [{ type: "text", text }] }] }), { status: 200 });

  async function routed(choices: Record<string, string> = {}) {
    vi.doMock("@/lib/ai/usage", () => ({ recordRequest: async () => {} }));
    vi.doMock("@/lib/ai/model-choices", () => ({ modelChoices: async () => choices }));
    return (await import("@/lib/ai/routing")).routedJson;
  }

  it("moves from Flash to Flash-Lite when Flash's limit is used up", async () => {
    process.env.GEMINI_API_KEY = "g";
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const model = JSON.parse(String(init.body)).model as string;
      asked.push(model);
      return model === "gemini-3.8-flash" ? new Response("{}", { status: 429 }) : geminiAnswer('{"ok":true}');
    });
    const routedJson = await routed();
    await expect(routedJson("linkedin")("system", "prompt", schema)).resolves.toEqual({ ok: true });
    expect(asked).toEqual(["gemini-3.8-flash", "gemini-3.5-flash-lite"]);
  });

  it("asks the saved pick first", async () => {
    process.env.GEMINI_API_KEY = "g";
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      asked.push(JSON.parse(String(init.body)).model as string);
      return geminiAnswer('{"ok":true}');
    });
    const routedJson = await routed({ linkedin: "gemini-light" });
    await expect(routedJson("linkedin")("system", "prompt", schema)).resolves.toEqual({ ok: true });
    expect(asked).toEqual(["gemini-3.5-flash-lite"]);
  });

  it("stops at once on a wrong key instead of trying other models", async () => {
    process.env.GEMINI_API_KEY = "bad";
    process.env.OPENROUTER_API_KEY = "o";
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: "API key not valid" } }), { status: 400 });
    });
    const routedJson = await routed();
    await expect(routedJson("scout")("system", "prompt", schema)).rejects.toThrow(/GEMINI_API_KEY/);
    expect(calls).toBe(1);
  });

  it("says plainly when every free allowance is used up", async () => {
    process.env.GEMINI_API_KEY = "g";
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 429 }));
    const routedJson = await routed();
    await expect(routedJson("coach")("system", "prompt", schema)).rejects.toThrow(/free AI allowance is used up/);
  });

  it("waits and tries the whole line once more when every model was busy or offline", async () => {
    process.env.GEMINI_API_KEY = "g";
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      if (calls <= 2) throw new TypeError("fetch failed");
      return geminiAnswer('{"ok":true}');
    });
    const routedJson = await routed();
    await expect(routedJson("linkedin", 0)("system", "prompt", schema)).resolves.toEqual({ ok: true });
    // Flash and Flash-Lite both missed, then Flash answered on the second round.
    expect(calls).toBe(3);
  });

  it("gives up after the second round, and doesn't retry a used-up allowance", async () => {
    process.env.GEMINI_API_KEY = "g";
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      return new Response("{}", { status: 503 });
    });
    const routedJson = await routed();
    await expect(routedJson("coach", 0)("system", "prompt", schema)).rejects.toThrow(/busy/);
    expect(calls).toBe(2);
    calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      return new Response("{}", { status: 429 });
    });
    await expect(routedJson("coach", 0)("system", "prompt", schema)).rejects.toThrow(/free AI allowance is used up/);
    expect(calls).toBe(1);
  });

  it("asks for a key when none is set", async () => {
    const routedJson = await routed();
    await expect(routedJson("scout")("system", "prompt", schema)).rejects.toThrow(/GEMINI_API_KEY/);
  });
});

describe("the models you can pick from", () => {
  it("lists Gemini's writing models and OpenRouter's free text models", async () => {
    process.env.GEMINI_API_KEY = "g";
    process.env.OPENROUTER_API_KEY = "o";
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("googleapis")) {
        return Response.json({
          models: [
            { name: "models/gemini-3.8-flash", displayName: "Gemini 3.8 Flash", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-3.8-flash-tts", displayName: "TTS", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-embedding-2", displayName: "Embedding", supportedGenerationMethods: ["embedContent"] },
          ],
        });
      }
      return Response.json({
        data: [
          { id: "google/gemma-4-31b-it:free", name: "Gemma 4 31B (free)", architecture: { output_modalities: ["text"] } },
          { id: "google/lyria-3-pro-preview", name: "Lyria", architecture: { output_modalities: ["text", "audio"] } },
          { id: "anthropic/paid-model", name: "Paid", architecture: { output_modalities: ["text"] } },
        ],
      });
    });
    const { modelLists } = await import("@/lib/ai/model-list");
    const lists = await modelLists(Number.MAX_SAFE_INTEGER);
    expect(lists.gemini.map((option) => option.model)).toEqual(["gemini-3.8-flash"]);
    expect(lists.openrouter.map((option) => option.model)).toEqual(["google/gemma-4-31b-it:free"]);
    expect(lists.claude.length).toBeGreaterThan(0);
  });
});
