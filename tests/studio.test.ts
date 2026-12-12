import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { extractJson, openRouterJson } from "@/lib/ai/openrouter";
import { buildSystemPrompt } from "@/lib/ai/writer";
import { EXAMPLE_BRAND as BRAND_SEED, studioDb } from "./fixtures/brand";
import { StudioError } from "@/lib/errors";
import { getBrandKit, saveBrandKit } from "@/lib/studio";
import type { Db } from "@/lib/db/client";

let db: Db;

beforeEach(async () => {
  db = await studioDb();
});

describe("language button", () => {
  it("keeps the two Brand Kits separate", async () => {
    await saveBrandKit(db, "en", { ...BRAND_SEED.en, voiceGuide: "Changed" });
    expect((await getBrandKit(db, "fa")).voiceGuide).toBe(BRAND_SEED.fa.voiceGuide);
    expect((await getBrandKit(db, "fa")).isDraft).toBe(true);
    expect((await getBrandKit(db, "en")).isDraft).toBe(false);
  });

  it("gives Claude Persian instructions only for a Farsi run", () => {
    const fa = buildSystemPrompt({ language: "fa", brand: BRAND_SEED.fa });
    const en = buildSystemPrompt({ language: "en", brand: BRAND_SEED.en });
    expect(fa).toContain("native Farsi");
    expect(fa).toContain(BRAND_SEED.fa.voiceGuide);
    expect(en).not.toContain("native Farsi");
  });
});

describe("free AI through OpenRouter", () => {
  const schema = z.object({ title: z.string() });
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const answer = (content: string) => reply(200, { choices: [{ message: { content } }] });
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    vi.stubEnv("OPENROUTER_MODEL", "");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("reads JSON wrapped in a code fence or a sentence", () => {
    expect(extractJson('Here you go:\n```json\n{"title":"A"}\n```')).toEqual({ title: "A" });
    expect(() => extractJson("no json here")).toThrow();
  });

  it("asks only for free models and sends the schema", async () => {
    fetchMock.mockResolvedValue(answer('{"title":"A"}'));
    await expect(openRouterJson("system", "prompt", schema)).resolves.toEqual({ title: "A" });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toMatch(/:free$/);
    expect(body.messages[1].content).toContain('"title"');
  });

  it("moves to the next free model when one is busy or answers with no text", async () => {
    fetchMock
      .mockResolvedValueOnce(reply(429, { error: { code: 429 } }))
      .mockResolvedValueOnce(reply(200, { choices: [{ finish_reason: "length", message: { content: null } }] }))
      .mockResolvedValueOnce(answer('{"title":"A"}'));
    await expect(openRouterJson("system", "prompt", schema)).resolves.toEqual({ title: "A" });
    const models = fetchMock.mock.calls.map((call) => JSON.parse(call[1].body).model);
    expect(new Set(models).size).toBe(3);
    expect(models.every((model: string) => model.endsWith(":free"))).toBe(true);
  });

  it("retries once after an unusable answer, then stops", async () => {
    fetchMock.mockImplementation(async () => answer("not json"));
    await expect(openRouterJson("system", "prompt", schema)).rejects.toBeInstanceOf(StudioError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("explains a missing key, a bad key and the free limit without retrying", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "");
    await expect(openRouterJson("s", "p", schema)).rejects.toThrow("OPENROUTER_API_KEY");
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    fetchMock.mockResolvedValueOnce(reply(401, { error: { code: 401 } }));
    await expect(openRouterJson("s", "p", schema)).rejects.toThrow("rejected the key");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The limit message appears only once every free model has refused.
    fetchMock.mockImplementation(async () => reply(429, { error: { code: 429 } }));
    await expect(openRouterJson("s", "p", schema)).rejects.toThrow("50 a day");
    fetchMock.mockImplementation(async () => reply(200, { error: { code: 429 } }));
    await expect(openRouterJson("s", "p", schema)).rejects.toThrow("50 a day");
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });
});
