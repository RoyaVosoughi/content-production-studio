import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WritingModel } from "@/lib/ai/types";
import {
  approveCaption,
  approvePreview,
  approveSlides,
  chooseCoverTitle,
  chooseFormat,
  chooseStyle,
  finishImages,
  parseHashtags,
  proposeCoverTitles,
  reopenCarousel,
  saveCaption,
  saveHashtags,
  saveSlides,
  setSlideAiPicture,
  setSlidePhoto,
  undoSlides,
  writeCaption,
  writeSlides,
} from "@/lib/carousel";
import { eq } from "drizzle-orm";
import { getPieces, readyClip } from "@/lib/content";
import { footage } from "@/lib/db/schema";
import { footagePath } from "@/lib/video/footage";
import { answerAngle, chooseGoal, requireItem, reopenStep, sendToPublish, startFromInput } from "@/lib/pipeline";
import { carouselStep } from "@/lib/pipeline-steps";
import { slideHtml } from "@/lib/slides";
import type { StudioDeps } from "@/lib/studio";
import { approveTemplate, createTemplate } from "@/lib/template-library";
import { LOOK_DEFAULT } from "@/lib/templates";
import { studioDb } from "./fixtures/brand";

// Drawing the slides needs a browser, which these tests don't need: four small pictures stand in for them.
vi.mock("@/lib/render", async () => {
  const { mkdtemp, readFile: read } = await import("node:fs/promises");
  const { tmpdir: tmp } = await import("node:os");
  const { default: p } = await import("node:path");
  const { FFMPEG: ffmpeg, run: exec } = await import("@/lib/video/tools");
  return {
    renderSlides: async (content: { slides?: unknown[] }) => {
      const dir = await mkdtemp(p.join(tmp(), "slides-"));
      const out: Buffer[] = [];
      for (const [index] of (content.slides ?? []).entries()) {
        const file = p.join(dir, `${index}.jpg`);
        await exec(ffmpeg(), ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=navy:s=216x270", "-frames:v", "1", file]);
        out.push(await read(file));
      }
      return out;
    },
  };
});

const dataDir = mkdtempSync(path.join(tmpdir(), "carousel-video-"));
const previousDataDir = process.env.VIDEO_DATA_DIR;
beforeAll(() => {
  process.env.VIDEO_DATA_DIR = dataDir;
});
afterAll(() => {
  if (previousDataDir === undefined) delete process.env.VIDEO_DATA_DIR;
  else process.env.VIDEO_DATA_DIR = previousDataDir;
});

const SLIDES = [
  { title: "Stop losing orders", text: "" },
  { title: "Phones lose orders", text: "A call you miss is a sale you miss." },
  { title: "Order online", text: "Customers order while you bake." },
  { title: "Save this post", text: "Follow for more." },
];

let deps: StudioDeps;
let writeCarouselSlides: ReturnType<typeof vi.fn>;
let writeCarouselCaption: ReturnType<typeof vi.fn>;
let writeCoverTitles: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  writeCarouselSlides = vi.fn(async () => ({ slides: SLIDES }));
  writeCarouselCaption = vi.fn(async () => ({ caption: "Orders slip away on the phone.", hashtags: ["#bakery", "orders", "Bakery"] }));
  writeCoverTitles = vi.fn(async () => ({ titles: ["Stop losing orders", "Your phone costs you sales", "Stop losing orders"] }));
  deps = {
    db: await studioDb(),
    writer: {
      writeCarouselSlides,
      writeCarouselCaption,
      writeCoverTitles,
      designTemplate: vi.fn(async () => ({ ...LOOK_DEFAULT, background: "deep" })),
      learn: vi.fn(),
    } as unknown as WritingModel,
    searcher: { search: vi.fn() },
  };
});

const stepOf = async (id: string) => carouselStep(await requireItem(deps.db, id));
const version = async (id: string) => (await requireItem(deps.db, id)).version;
const dataOf = async (id: string) => (await requireItem(deps.db, id)).carousel!;

/** An item taken to approved slide texts. */
async function withSlides() {
  const id = await startFromInput(deps.db, "en", "carousel", "Ordering without the phone");
  await chooseGoal(deps, id, "trust");
  await answerAngle(deps, id, "Phones lose orders.");
  await approveSlides(deps.db, id, await version(id));
  return id;
}

/** An item taken to the end: everything approved, ready to send. */
async function finished() {
  const id = await withSlides();
  await finishImages(deps.db, id);
  await approvePreview(deps.db, id);
  await chooseFormat(deps.db, id, "slides");
  await writeCaption(deps, id);
  await approveCaption(deps.db, id);
  await saveHashtags(deps.db, id, "#bakery #orders");
  await proposeCoverTitles(deps, id);
  await chooseCoverTitle(deps.db, id, "Stop losing orders");
  return id;
}

describe("the carousel's steps", () => {
  it("go in order, and each waits for its own answer", async () => {
    const id = await startFromInput(deps.db, "en", "carousel", "Ordering without the phone");
    expect(await stepOf(id)).toBe("topic");
    await chooseGoal(deps, id, "trust");
    // With no link there is nothing to read, so the step is passed on its own.
    expect(await stepOf(id)).toBe("angle");
    await answerAngle(deps, id, "");
    // The writer made the slides on the angle, but they still wait for your approval.
    expect(await stepOf(id)).toBe("slides");
    expect(writeCarouselSlides).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ goal: "trust", request: "" }));
    await approveSlides(deps.db, id, await version(id));
    expect(await stepOf(id)).toBe("images");
    await finishImages(deps.db, id);
    expect(await stepOf(id)).toBe("preview");
    await approvePreview(deps.db, id);
    expect(await stepOf(id)).toBe("format");
    await chooseFormat(deps.db, id, "slides");
    expect(await stepOf(id)).toBe("caption");
    await writeCaption(deps, id);
    await approveCaption(deps.db, id);
    expect(await stepOf(id)).toBe("hashtags");
    await saveHashtags(deps.db, id, "bakery orders");
    expect(await stepOf(id)).toBe("cover");
    await chooseCoverTitle(deps.db, id, "A better cover");
    expect(await stepOf(id)).toBe("publish");
  });

  it("refuse a step that comes before its turn", async () => {
    const id = await startFromInput(deps.db, "en", "carousel", "Ordering without the phone");
    await expect(finishImages(deps.db, id)).rejects.toThrow(/Approve the slides/);
    await chooseGoal(deps, id, "trust");
    await answerAngle(deps, id, "");
    await expect(approvePreview(deps.db, id)).rejects.toThrow(/Approve the slides/);
    await approveSlides(deps.db, id, await version(id));
    await expect(approvePreview(deps.db, id)).rejects.toThrow(/Choose the pictures/);
    await expect(writeCaption(deps, id)).rejects.toThrow(/format/);
  });
});

describe("the slides' texts", () => {
  it("can be edited, which clears everything built on them, and undone", async () => {
    const id = await finished();
    await reopenCarousel(deps.db, id, "slides");
    const edited = SLIDES.map((slide, index) => (index === 1 ? { ...slide, title: "Phones lose orders daily" } : slide));
    await saveSlides(deps.db, id, await version(id), edited);
    const data = await dataOf(id);
    expect(data.slides![1].title).toBe("Phones lose orders daily");
    expect(data).toMatchObject({ slidesApproved: false, imagesDone: false, previewApproved: false, format: null, caption: null, hashtagsDone: false, coverDone: false });
    await undoSlides(deps.db, id, await version(id));
    expect((await dataOf(id)).slides![1].title).toBe("Phones lose orders");
  });

  it("can't be saved over a newer change, or with a slide with no title", async () => {
    const id = await withSlides();
    await reopenCarousel(deps.db, id, "slides");
    const stale = await version(id);
    await saveSlides(deps.db, id, stale, [...SLIDES, { title: "One more", text: "" }]);
    await expect(saveSlides(deps.db, id, stale, SLIDES)).rejects.toThrow(/changed since you opened/);
    await expect(saveSlides(deps.db, id, await version(id), [{ title: " ", text: "" }])).rejects.toThrow(/needs a title/);
  });

  it("don't pass a square-bracket placeholder", async () => {
    writeCarouselSlides.mockResolvedValueOnce({ slides: [{ title: "[Your name] tells", text: "" }, ...SLIDES.slice(1)] });
    const id = await startFromInput(deps.db, "en", "carousel", "Ordering without the phone");
    await chooseGoal(deps, id, "trust");
    await answerAngle(deps, id, "");
    await expect(approveSlides(deps.db, id, await version(id))).rejects.toThrow(/square brackets/);
  });

  it("are changed by feedback with the old slides and the request", async () => {
    const id = await withSlides();
    await reopenCarousel(deps.db, id, "slides");
    await writeSlides(deps, id, "Make it shorter");
    expect(writeCarouselSlides).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ request: "Make it shorter", previous: SLIDES }));
  });
});

describe("the pictures and style", () => {
  it("put a photo behind one slide only, and a new text keeps the photo with its slide", async () => {
    const id = await withSlides();
    await setSlidePhoto(deps.db, id, 2, "photo.jpg");
    expect((await dataOf(id)).slides!.map((slide) => slide.photo)).toEqual([undefined, undefined, "photo.jpg", undefined]);
    await reopenCarousel(deps.db, id, "slides");
    // Removing the cover moves the photo up with its slide.
    await saveSlides(deps.db, id, await version(id), (await dataOf(id)).slides!.slice(1));
    expect((await dataOf(id)).slides![1].photo).toBe("photo.jpg");
    await approveSlides(deps.db, id, await version(id));
    await expect(setSlidePhoto(deps.db, id, 9, "photo.jpg")).rejects.toThrow(/doesn't exist/);
  });

  it("can get an AI picture behind one slide, made from that slide's words", async () => {
    const id = await withSlides();
    const generate = vi.fn(async (_prompt: string) => "made.png");
    await setSlideAiPicture(deps.db, id, 1, generate);
    expect(generate.mock.calls[0][0]).toContain((await dataOf(id)).slides![1].title);
    expect((await dataOf(id)).slides!.map((slide) => slide.photo)).toEqual([undefined, "made.png", undefined, undefined]);
    await expect(setSlideAiPicture(deps.db, id, 9, generate)).rejects.toThrow(/doesn't exist/);
    // A picture maker that fails leaves the slides as they were.
    await expect(setSlideAiPicture(deps.db, id, 2, async () => { throw new Error("limit"); })).rejects.toThrow("limit");
    expect((await dataOf(id)).slides![2].photo).toBeUndefined();
  });

  it("take the look of an approved carousel template, copied, and nothing else", async () => {
    const id = await withSlides();
    const made = await createTemplate(deps, "en", { name: "Dark", type: "carousel", samples: [] });
    await expect(chooseStyle(deps.db, id, made)).rejects.toThrow(/approved carousel template/);
    await approveTemplate(deps.db, made);
    await chooseStyle(deps.db, id, made);
    expect(await dataOf(id)).toMatchObject({ styleName: "Dark", look: { background: "deep" } });
    await chooseStyle(deps.db, id, null);
    expect((await dataOf(id)).look).toBeNull();
  });

  it("are drawn into the slide: its own photo, and a look's colours", () => {
    const brand = { label: "Sam", colors: { primary: "#1d3fd6", dark: "#0b1640", light: "#f6f1e8", highlight: "#f5a524" }, headingStyle: "serif" as const };
    const plain = slideHtml({ title: "A point", text: "Words" }, { index: 1, total: 3, language: "en", brand });
    const looked = slideHtml({ title: "A point", text: "Words" }, { index: 1, total: 3, language: "en", brand, photoSrc: "/p.jpg", look: { ...LOOK_DEFAULT, frame: "border" } });
    expect(plain).not.toContain('class="photo"');
    expect(looked).toContain('class="photo"');
    expect(looked).toContain("solid");
  });
});

describe("the format", () => {
  it("can be a video of the slides, which goes on to the caption", async () => {
    const id = await withSlides();
    await finishImages(deps.db, id);
    await approvePreview(deps.db, id);
    await expect(chooseFormat(deps.db, id, "gif")).rejects.toThrow(/Choose a format/);
    await chooseFormat(deps.db, id, "video");
    expect(await stepOf(id)).toBe("caption");
    expect(await dataOf(id)).toMatchObject({ format: "video", audio: null });
    // Choosing slides afterwards drops the sound.
    await chooseFormat(deps.db, id, "slides", "ignored.mp3");
    expect(await dataOf(id)).toMatchObject({ format: "slides", audio: null });
  });

  it("is sent as a Reel whose clip is the slides, ready for the video editor", async () => {
    const id = await withSlides();
    await finishImages(deps.db, id);
    await approvePreview(deps.db, id);
    await chooseFormat(deps.db, id, "video");
    await writeCaption(deps, id);
    await approveCaption(deps.db, id);
    await saveHashtags(deps.db, id, "#bakery #orders");
    await proposeCoverTitles(deps, id);
    await chooseCoverTitle(deps.db, id, "Stop losing orders");
    const { ideaId } = await sendToPublish(deps.db, id);
    const [piece] = await getPieces(deps.db, ideaId);
    expect(piece.platform).toBe("reel");
    const content = piece.current.content;
    expect(content.body).toContain("#bakery");
    expect(content.edit).toMatchObject({ framing: "fit", captions: false, endCard: false });
    const [clip] = await deps.db.select().from(footage).where(eq(footage.id, content.footage!));
    expect(clip).toMatchObject({ status: "ready", phrases: [] });
    // Four slides of four seconds each.
    expect(clip.duration).toBeGreaterThan(15.5);
    expect(clip.duration).toBeLessThan(16.6);
    expect(await readyClip(deps.db, clip.id)).not.toBeNull();
    expect(footagePath(clip.file)).not.toBeNull();
  });
});

describe("the caption and hashtags", () => {
  it("come from the writer, with the tags cleaned and each kept once", async () => {
    const id = await withSlides();
    await finishImages(deps.db, id);
    await approvePreview(deps.db, id);
    await chooseFormat(deps.db, id, "slides");
    await writeCaption(deps, id);
    expect(await dataOf(id)).toMatchObject({ caption: "Orders slip away on the phone.", hashtags: ["bakery", "orders"] });
    // An edited caption must be approved again.
    await approveCaption(deps.db, id);
    await saveCaption(deps.db, id, "My own words.");
    expect((await dataOf(id)).captionApproved).toBe(false);
  });

  it("are checked by code: no more than 30, none too long, and the caption within the limit with them", async () => {
    expect(parseHashtags("#a, b\n#c  #A").tags).toEqual(["a", "b", "c"]);
    expect(parseHashtags(Array.from({ length: 31 }, (_, n) => `t${n}`).join(" ")).problem).toMatch(/up to 30/);
    expect(parseHashtags("x".repeat(61)).problem).toMatch(/up to 60/);
    const id = await withSlides();
    await finishImages(deps.db, id);
    await approvePreview(deps.db, id);
    await chooseFormat(deps.db, id, "slides");
    await writeCaption(deps, id);
    await expect(saveHashtags(deps.db, id, "late")).rejects.toThrow(/Approve the caption/);
    await approveCaption(deps.db, id);
    await expect(saveHashtags(deps.db, id, Array.from({ length: 31 }, (_, n) => `t${n}`).join(" "))).rejects.toThrow(/up to 30/);
    // The caption and its hashtags share one limit.
    await expect(saveCaption(deps.db, id, "x".repeat(2200))).rejects.toThrow(/2200 characters together/);
  });
});

describe("the cover", () => {
  it("offers three different titles, and the one you choose becomes the first slide's title", async () => {
    const id = await withSlides();
    await finishImages(deps.db, id);
    await approvePreview(deps.db, id);
    await chooseFormat(deps.db, id, "slides");
    await writeCaption(deps, id);
    await approveCaption(deps.db, id);
    await saveHashtags(deps.db, id, "bakery");
    await proposeCoverTitles(deps, id);
    expect((await dataOf(id)).coverTitles).toEqual(["Stop losing orders", "Your phone costs you sales"]);
    await expect(chooseCoverTitle(deps.db, id, "  ")).rejects.toThrow(/needs a title/);
    await chooseCoverTitle(deps.db, id, "Your phone costs you sales");
    expect((await dataOf(id)).slides![0].title).toBe("Your phone costs you sales");
  });
});

describe("going back", () => {
  it("to a step clears it and the steps after it, and the slides' texts stay", async () => {
    const id = await finished();
    await reopenCarousel(deps.db, id, "caption");
    expect(await stepOf(id)).toBe("caption");
    expect(await dataOf(id)).toMatchObject({ caption: null, hashtagsDone: false, coverDone: false, format: "slides", previewApproved: true });
    await reopenStep(deps.db, id, "angle");
    const item = await requireItem(deps.db, id);
    expect(item).toMatchObject({ angle: null, carousel: null });
    expect(carouselStep(item)).toBe("angle");
  });
});

describe("sending to publish", () => {
  it("makes one Instagram post with the slides, their look, and the caption with its hashtags", async () => {
    const id = await finished();
    const made = await createTemplate(deps, "en", { name: "Dark", type: "carousel", samples: [] });
    await approveTemplate(deps.db, made);
    await reopenCarousel(deps.db, id, "images");
    await chooseStyle(deps.db, id, made);
    await setSlidePhoto(deps.db, id, 0, "cover.jpg");
    await finishImages(deps.db, id);
    await approvePreview(deps.db, id);
    await chooseFormat(deps.db, id, "slides");
    await writeCaption(deps, id);
    await approveCaption(deps.db, id);
    await saveHashtags(deps.db, id, "bakery orders");
    await chooseCoverTitle(deps.db, id, "Stop losing orders");

    const { ideaId } = await sendToPublish(deps.db, id);
    expect((await sendToPublish(deps.db, id)).ideaId).toBe(ideaId);
    const [post] = (await getPieces(deps.db, ideaId)).filter((piece) => piece.platform === "instagram");
    expect(post.current.content.body).toBe("Orders slip away on the phone.\n\n#bakery #orders");
    expect(post.current.content.slides).toHaveLength(4);
    expect(post.current.content.slides![0].photo).toBe("cover.jpg");
    expect(post.current.content.look).toMatchObject({ background: "deep" });
    expect(await stepOf(id)).toBe("done");
  });

  it("only after every step is finished", async () => {
    const id = await withSlides();
    await expect(sendToPublish(deps.db, id)).rejects.toThrow(/Finish the steps/);
  });
});
