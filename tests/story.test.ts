import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WritingModel } from "@/lib/ai/types";
import { getPieces } from "@/lib/content";
import { eq } from "drizzle-orm";
import { footage, templates } from "@/lib/db/schema";
import { attachStoryClip, useStoryVideo } from "@/lib/story-video";
import { PAUSES_VERSION } from "@/lib/video/edit";
import { waitForJob } from "@/lib/video/footage";
import {
  addAiPicture,
  answerAngle,
  approveDraft,
  approveImage,
  chooseGoal,
  chooseTemplate,
  requireItem,
  saveItemImage,
  sendToPublish,
  startFromInput,
  useLibraryTemplate,
} from "@/lib/pipeline";
import { currentStep } from "@/lib/pipeline-steps";
import { contentProblem } from "@/lib/platforms";
import { instagramStoryPublisher } from "@/lib/publishers/instagram";
import { PublishRejected } from "@/lib/publishers/types";
import { suggestImage } from "@/lib/post-image";
import type { StudioDeps } from "@/lib/studio";
import { LOOK_DEFAULT } from "@/lib/templates";
import { studioDb } from "./fixtures/brand";

let deps: StudioDeps;
let writeStudioPost: ReturnType<typeof vi.fn>;
let writeImageWords: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  writeStudioPost = vi.fn(async () => ({ body: "Stop losing orders.\nThe phone costs you sales." }));
  writeImageWords = vi.fn(async () => ({ heading: "Stop losing orders", text: "The phone costs you sales.", items: [] }));
  deps = {
    db: await studioDb(),
    writer: { writeStudioPost, writeImageWords, learn: vi.fn() } as unknown as WritingModel,
    searcher: { search: vi.fn() },
  };
});

const stepOf = async (id: string) => currentStep(await requireItem(deps.db, id));

/** A story taken to its approved words. */
async function approvedStory() {
  const id = await startFromInput(deps.db, "en", "story", "Ordering without the phone");
  await chooseGoal(deps, id, "attract");
  await answerAngle(deps, id, "");
  await approveDraft(deps.db, id, 1);
  return id;
}

describe("the AI picture", () => {
  it("goes behind a cover as its photo, keeping the words, and a failure leaves the image as it was", async () => {
    const id = await approvedStory();
    await chooseTemplate(deps, id, "cover");
    const before = (await requireItem(deps.db, id)).image!;
    const generate = vi.fn(async (_prompt: string) => "made.png");
    await addAiPicture(deps.db, id, generate);
    const after = (await requireItem(deps.db, id)).image!;
    expect(after).toMatchObject({ kind: "cover", heading: before.heading, photo: "made.png", size: before.size });
    expect(generate.mock.calls[0][0]).toMatch(/vertical 9:16/);
    await expect(addAiPicture(deps.db, id, async () => { throw new Error("limit"); })).rejects.toThrow("limit");
    expect((await requireItem(deps.db, id)).image!.photo).toBe("made.png");
  });

  it("needs a template first", async () => {
    const id = await approvedStory();
    await expect(addAiPicture(deps.db, id, async () => "x.png")).rejects.toThrow(/template first/);
  });
});

describe("the Story tab", () => {
  it("writes the words for a story, then makes one tall picture from them", async () => {
    const id = await startFromInput(deps.db, "en", "story", "Ordering without the phone");
    await chooseGoal(deps, id, "attract");
    await answerAngle(deps, id, "");
    expect(writeStudioPost.mock.calls[0][1]).toMatchObject({ platform: "story", goal: "attract" });
    expect(await stepOf(id)).toBe("review");

    await approveDraft(deps.db, id, 1);
    expect(await stepOf(id)).toBe("template");
    await chooseTemplate(deps, id, "cover");
    expect(await stepOf(id)).toBe("image");
    expect(writeImageWords.mock.calls[0][1]).toMatchObject({ platform: "story", kind: "cover" });
    expect((await requireItem(deps.db, id)).image).toMatchObject({ kind: "cover", size: "tall", heading: "Stop losing orders" });
  });

  it("is always a cover, whatever the template asked for, and never goes without a picture", async () => {
    const id = await approvedStory();
    await expect(chooseTemplate(deps, id, "none")).rejects.toThrow("A story is its picture");
    await chooseTemplate(deps, id, "quote");
    expect((await requireItem(deps.db, id)).image?.kind).toBe("cover");
  });

  it("keeps the picture tall", async () => {
    const id = await approvedStory();
    await chooseTemplate(deps, id, "cover");
    await expect(saveItemImage(deps.db, id, { kind: "cover", size: "square", heading: "H", text: "", items: [] })).rejects.toThrow("tall");
    await saveItemImage(deps.db, id, { kind: "cover", size: "tall", heading: "Another", text: "", items: [] });
    expect((await requireItem(deps.db, id)).image?.heading).toBe("Another");
  });

  it("takes a look from the library's story templates only", async () => {
    const id = await approvedStory();
    await chooseTemplate(deps, id, "cover");
    const [story] = await deps.db.insert(templates).values({ name: "Warm", type: "story", look: { ...LOOK_DEFAULT, background: "amber", accent: "deep" }, approved: true }).returning();
    const [blog] = await deps.db.insert(templates).values({ name: "Wide", type: "blog_cover", look: LOOK_DEFAULT, approved: true }).returning();
    await expect(useLibraryTemplate(deps.db, id, blog.id)).rejects.toThrow("right kind");
    await useLibraryTemplate(deps.db, id, story.id);
    expect((await requireItem(deps.db, id)).image).toMatchObject({ size: "tall", look: { background: "amber" } });
  });

  it("is sent to publish as one story post with its picture", async () => {
    const id = await approvedStory();
    await chooseTemplate(deps, id, "cover");
    await approveImage(deps.db, id);
    const { ideaId } = await sendToPublish(deps.db, id);
    const [post] = await getPieces(deps.db, ideaId);
    expect(post.platform).toBe("story");
    expect(post.current.content).toMatchObject({ image: { size: "tall", heading: "Stop losing orders" } });
    expect(await stepOf(id)).toBe("done");
  });
});

describe("a story from your own video", () => {
  const FILE = "00000000-0000-4000-8000-0000000000aa.mp4";
  /** Uploads a clip and finishes reading it without FFmpeg: the studio's own reading fails on this fake file, so the result is written after. */
  async function uploaded(id: string) {
    const clipId = await attachStoryClip(deps.db, id, { file: FILE, originalName: "me.mp4", size: 10 });
    await waitForJob(`footage:${clipId}`);
    return clipId;
  }
  const makeReady = (clipId: string) =>
    deps.db
      .update(footage)
      .set({ status: "ready", stage: null, error: null, duration: 40, width: 1080, height: 1920, phrases: [{ start: 0, end: 5, text: "Hello" }] as never, pauses: [], pausesVersion: PAUSES_VERSION })
      .where(eq(footage.id, clipId));

  it("waits for the clip to be read, then takes the place of the picture", async () => {
    const id = await approvedStory();
    expect(await stepOf(id)).toBe("template");
    await expect(useStoryVideo(deps.db, id)).rejects.toThrow(/Upload your video first/);
    const clipId = await uploaded(id);
    await expect(useStoryVideo(deps.db, id)).rejects.toThrow(/Wait until the video has been read/);
    await makeReady(clipId);
    await useStoryVideo(deps.db, id);
    expect(await stepOf(id)).toBe("publish");
  });

  it("is sent to publish as a Story video: the words, the clip, and a plan that fills the tall frame", async () => {
    const id = await approvedStory();
    const clipId = await uploaded(id);
    await makeReady(clipId);
    await useStoryVideo(deps.db, id);
    const { ideaId } = await sendToPublish(deps.db, id);
    const [post] = await getPieces(deps.db, ideaId);
    expect(post.platform).toBe("story_video");
    expect(post.current.content).toMatchObject({
      body: "Stop losing orders.\nThe phone costs you sales.",
      title: "Stop losing orders.",
      footage: clipId,
      edit: { framing: "fill", endCard: false },
    });
    expect(await stepOf(id)).toBe("done");
  });

  it("asks again when a different clip is uploaded, and only works on a story", async () => {
    const id = await approvedStory();
    await makeReady(await uploaded(id));
    await useStoryVideo(deps.db, id);
    await uploaded(id);
    expect(await stepOf(id)).toBe("template");
    const blog = await startFromInput(deps.db, "en", "linkedin", "Not a story");
    await expect(attachStoryClip(deps.db, blog, { file: FILE, originalName: "x.mp4", size: 1 })).rejects.toThrow(/Only a story/);
  });
});

describe("a story's words and picture", () => {
  it("puts the first line large and the second under it", () => {
    expect(suggestImage("story", { body: "Stop losing orders.\nThe phone costs you sales." })).toMatchObject({
      kind: "cover",
      size: "tall",
      heading: "Stop losing orders.",
      text: "The phone costs you sales.",
    });
  });

  it("can't be posted without a tall picture", () => {
    const image = { kind: "cover" as const, size: "tall" as const, heading: "H", text: "", items: [] };
    expect(contentProblem("story", { body: "x" })).toContain("picture");
    expect(contentProblem("story", { body: "x", image: { ...image, size: "square" } })).toContain("tall");
    expect(contentProblem("story", { body: "x", image })).toBeNull();
  });
});

describe("posting a story", () => {
  it("makes a story container from the uploaded picture and publishes it", async () => {
    vi.stubEnv("INSTAGRAM_ACCESS_TOKEN", "token");
    vi.stubEnv("SUPABASE_URL", "https://x.supabase.co");
    vi.stubEnv("SUPABASE_SECRET_KEY", "key");
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { body?: unknown }) => {
        calls.push(`${url} ${init?.body instanceof URLSearchParams ? init.body.toString() : ""}`);
        if (url.includes("/storage/")) return Response.json({});
        if (url.includes("status_code")) return Response.json({ status_code: "FINISHED" });
        if (/\/me\?/.test(url)) return Response.json({ user_id: "u1" });
        if (url.includes("permalink")) return Response.json({ permalink: "https://instagram.com/stories/x" });
        return Response.json({ id: "m1" });
      }),
    );
    try {
      const published = await instagramStoryPublisher.publish({
        language: "en",
        content: { body: "x" },
        key: "k",
        images: async () => [],
        image: async () => ({ jpeg: Buffer.from("jpeg"), alt: "", width: 1080, height: 1920 }),
      });
      expect(published).toEqual({ externalId: "m1", url: "https://instagram.com/stories/x" });
      expect(calls.some((call) => call.includes("media_type=STORIES"))).toBe(true);
      expect(calls.some((call) => call.includes("media_publish"))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("posts nothing when the story has no picture", async () => {
    await expect(
      instagramStoryPublisher.publish({ language: "en", content: { body: "x" }, key: "k", images: async () => [], image: async () => null }),
    ).rejects.toBeInstanceOf(PublishRejected);
  });
});
