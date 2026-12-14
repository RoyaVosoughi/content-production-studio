import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WritingModel } from "@/lib/ai/types";
import { eq } from "drizzle-orm";
import { getPieces, videoState } from "@/lib/content";
import { footage, ideas, libraryClips } from "@/lib/db/schema";
import { PAUSES_VERSION } from "@/lib/video/edit";
import { waitForJob } from "@/lib/video/footage";
import { answerAngle, chooseGoal, requireItem, reopenStep, sendToPublish, startFromInput } from "@/lib/pipeline";
import { reelStep } from "@/lib/pipeline-steps";
import {
  approveCaption,
  approveStoryboard,
  approveScript,
  attachClip,
  chooseBranch,
  chooseCoverTitle,
  chooseHook,
  chooseFlashback,
  choosePart,
  findBestParts,
  findFlashbacks,
  makeCover,
  makeShotPicture,
  partSeconds,
  proposeCoverTitles,
  saveBrief,
  saveCaption,
  saveHashtags,
  saveScript,
  undoScript,
  writeCaption,
  writeHooks,
  writeScript,
} from "@/lib/reels";
import type { StudioDeps } from "@/lib/studio";
import { approveTemplate, createTemplate } from "@/lib/template-library";
import { LOOK_DEFAULT } from "@/lib/templates";
import { studioDb } from "./fixtures/brand";

const HOOKS = [
  { kind: "question", text: "Why do orders vanish on the phone?" },
  { kind: "bold", text: "Your phone is costing you sales." },
  { kind: "number", text: "Three calls a day, all missed." },
];
const SCRIPT = [
  { say: "Why do orders vanish on the phone?", show: "Close-up" },
  { say: "Because you can't answer while you bake.", show: "You at the oven" },
  { say: "Follow for more.", show: "Close-up" },
];

let deps: StudioDeps;
let writeReelHooks: ReturnType<typeof vi.fn>;
let writeReelScript: ReturnType<typeof vi.fn>;
let writeReelCaption: ReturnType<typeof vi.fn>;
let writeReelCoverTitles: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  writeReelHooks = vi.fn(async () => HOOKS);
  writeReelScript = vi.fn(async () => ({ script: SCRIPT }));
  writeReelCaption = vi.fn(async () => ({ caption: "Orders slip away on the phone.", hashtags: ["#bakery", "orders", "Bakery"] }));
  writeReelCoverTitles = vi.fn(async () => ({ titles: ["Stop losing orders", "Your phone costs you sales", "Stop losing orders"] }));
  deps = {
    db: await studioDb(),
    writer: {
      writeHooks: writeReelHooks,
      writeReelScript,
      writeReelCaption,
      writeReelCoverTitles,
      designTemplate: vi.fn(async () => ({ ...LOOK_DEFAULT, background: "deep" })),
      learn: vi.fn(),
    } as unknown as WritingModel,
    searcher: { search: vi.fn() },
  };
});

const stepOf = async (id: string) => reelStep(await requireItem(deps.db, id));
const version = async (id: string) => (await requireItem(deps.db, id)).version;
const dataOf = async (id: string) => (await requireItem(deps.db, id)).reel!;

/** An item taken to the choice between a new video and one you have. */
async function atBranch() {
  const id = await startFromInput(deps.db, "en", "reels", "Ordering without the phone");
  await chooseGoal(deps, id, "trust");
  await answerAngle(deps, id, "Phones lose orders.");
  return id;
}

/** A new video taken to the end: everything approved, ready to send. */
async function finishedNew() {
  const id = await atBranch();
  await chooseBranch(deps, id, "new");
  await chooseHook(deps.db, id, HOOKS[0].text);
  await writeScript(deps, id);
  await approveScript(deps.db, id, await version(id));
  await writeCaption(deps, id);
  await approveCaption(deps.db, id);
  await saveHashtags(deps.db, id, "#bakery #orders");
  await proposeCoverTitles(deps, id);
  await chooseCoverTitle(deps.db, id, "Stop losing orders");
  await makeCover(deps.db, id, null);
  await saveBrief(deps.db, id, "", false, false);
  await approveStoryboard(deps.db, id);
  return id;
}

describe("the cover's AI picture", () => {
  it("is made when no photo of your own is chosen, and your photo wins when there is one", async () => {
    const id = await atBranch();
    await chooseBranch(deps, id, "new");
    await chooseHook(deps.db, id, HOOKS[0].text);
    await writeScript(deps, id);
    await approveScript(deps.db, id, await version(id));
    await writeCaption(deps, id);
    await approveCaption(deps.db, id);
    await saveHashtags(deps.db, id, "#bakery #orders");
    await proposeCoverTitles(deps, id);
    await chooseCoverTitle(deps.db, id, "Stop losing orders");
    const generate = vi.fn(async (_prompt: string) => "made.png");
    await makeCover(deps.db, id, null, undefined, generate);
    expect((await dataOf(id)).cover?.photo).toBe("made.png");
    expect(generate.mock.calls[0][0]).toContain("Stop losing orders");
    await makeCover(deps.db, id, null, "mine.jpg", generate);
    expect((await dataOf(id)).cover?.photo).toBe("mine.jpg");
    expect(generate).toHaveBeenCalledTimes(1);
  });
});

describe("the reel's steps", () => {
  it("go in order for a new video, and each waits for its own answer", async () => {
    const id = await startFromInput(deps.db, "en", "reels", "Ordering without the phone");
    expect(await stepOf(id)).toBe("topic");
    await chooseGoal(deps, id, "trust");
    expect(await stepOf(id)).toBe("angle");
    await answerAngle(deps, id, "");
    // Nothing is written until you say whether the video is new.
    expect(await stepOf(id)).toBe("branch");
    expect(writeReelHooks).not.toHaveBeenCalled();
    await chooseBranch(deps, id, "new");
    expect(await stepOf(id)).toBe("hook");
    expect((await dataOf(id)).hooks).toHaveLength(3);
    await chooseHook(deps.db, id, HOOKS[1].text);
    expect(await stepOf(id)).toBe("script");
    await writeScript(deps, id);
    // The writer made the script, but it still waits for your approval.
    expect(await stepOf(id)).toBe("script");
    await approveScript(deps.db, id, await version(id));
    expect(await stepOf(id)).toBe("caption");
    await writeCaption(deps, id);
    await approveCaption(deps.db, id);
    expect(await stepOf(id)).toBe("hashtags");
    await saveHashtags(deps.db, id, "bakery orders");
    expect(await stepOf(id)).toBe("titles");
    await chooseCoverTitle(deps.db, id, "A better cover");
    expect(await stepOf(id)).toBe("cover");
    await makeCover(deps.db, id, null);
    expect(await stepOf(id)).toBe("brief");
    await saveBrief(deps.db, id, "", false, false);
    // A new video's shots are looked at before anything is filmed.
    expect(await stepOf(id)).toBe("storyboard");
    await approveStoryboard(deps.db, id);
    expect(await stepOf(id)).toBe("publish");
  });

  it("skip the script for a video you already have", async () => {
    const id = await atBranch();
    await chooseBranch(deps, id, "existing");
    await chooseHook(deps.db, id, HOOKS[0].text);
    // The clip and its part come instead of the script.
    expect(await stepOf(id)).toBe("clip");
    await readyClip(id);
    await choosePart(deps.db, id, null);
    expect(await stepOf(id)).toBe("flashback");
    await chooseFlashback(deps.db, id, null);
    expect(await stepOf(id)).toBe("caption");
    await expect(writeScript(deps, id)).rejects.toThrow(/hook/);
    await writeCaption(deps, id);
    expect(writeReelCaption).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ script: null }));
  });

  it("refuse a step that comes before its turn", async () => {
    const id = await startFromInput(deps.db, "en", "reels", "Ordering without the phone");
    await expect(chooseBranch(deps, id, "new")).rejects.toThrow(/Finish the steps/);
    await chooseGoal(deps, id, "trust");
    await answerAngle(deps, id, "");
    await expect(writeHooks(deps, id)).rejects.toThrow(/new video or existing/);
    await expect(chooseBranch(deps, id, "both")).rejects.toThrow(/Choose new video/);
    await chooseBranch(deps, id, "new");
    await expect(writeCaption(deps, id)).rejects.toThrow(/hook/);
    await chooseHook(deps.db, id, HOOKS[0].text);
    await expect(writeCaption(deps, id)).rejects.toThrow(/Approve the script/);
  });
});

describe("the hook", () => {
  it("can be yours, and must fit before 'see more'", async () => {
    const id = await atBranch();
    await chooseBranch(deps, id, "new");
    await chooseHook(deps.db, id, "My own opening");
    expect((await dataOf(id)).hook).toBe("My own opening");
    await expect(chooseHook(deps.db, id, "x".repeat(200))).rejects.toThrow(/up to 125/);
    await expect(chooseHook(deps.db, id, "  ")).rejects.toThrow(/Choose a hook/);
  });

  it("changing it clears the script and what was built on it", async () => {
    const id = await finishedNew();
    await chooseHook(deps.db, id, HOOKS[2].text);
    expect(await dataOf(id)).toMatchObject({ hook: HOOKS[2].text, script: null, scriptApproved: false, caption: null, hashtagsDone: false, coverTitle: null, coverDone: false });
    expect(await stepOf(id)).toBe("script");
  });
});

describe("the script", () => {
  it("opens with the hook even when the writer opened another way", async () => {
    const id = await atBranch();
    await chooseBranch(deps, id, "new");
    await chooseHook(deps.db, id, HOOKS[1].text);
    await writeScript(deps, id);
    expect((await dataOf(id)).script![0].say).toBe(HOOKS[1].text);
  });

  it("can be edited, and undone, but not without its hook", async () => {
    const id = await atBranch();
    await chooseBranch(deps, id, "new");
    await chooseHook(deps.db, id, HOOKS[0].text);
    await writeScript(deps, id);
    const edited = [{ ...SCRIPT[0] }, { say: "A shorter middle.", show: "" }, { ...SCRIPT[2] }];
    await saveScript(deps.db, id, await version(id), edited);
    expect((await dataOf(id)).script).toHaveLength(3);
    expect((await dataOf(id)).script![1].say).toBe("A shorter middle.");
    await expect(saveScript(deps.db, id, await version(id), [{ say: "No hook here", show: "" }])).rejects.toThrow(/open with your hook/);
    await undoScript(deps.db, id, await version(id));
    expect((await dataOf(id)).script![1].say).toBe(SCRIPT[1].say);
  });

  it("refuses an edit made on an old version of the page", async () => {
    const id = await atBranch();
    await chooseBranch(deps, id, "new");
    await chooseHook(deps.db, id, HOOKS[0].text);
    await writeScript(deps, id);
    const old = await version(id);
    await writeScript(deps, id, "Make it shorter");
    await expect(saveScript(deps.db, id, old, SCRIPT)).rejects.toThrow(/changed since/);
    expect(writeReelScript).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ request: "Make it shorter", previous: SCRIPT }));
  });

  it("must be free of square-bracket placeholders to be approved", async () => {
    writeReelScript.mockResolvedValueOnce({ script: [SCRIPT[0], { say: "Tell [your story] here.", show: "" }] });
    const id = await atBranch();
    await chooseBranch(deps, id, "new");
    await chooseHook(deps.db, id, HOOKS[0].text);
    await writeScript(deps, id);
    await expect(approveScript(deps.db, id, await version(id))).rejects.toThrow(/square brackets/);
  });
});

describe("the caption, hashtags and cover", () => {
  it("keep each hashtag once and check the count in code", async () => {
    const id = await atBranch();
    await chooseBranch(deps, id, "existing");
    await chooseHook(deps.db, id, HOOKS[0].text);
    await writeCaption(deps, id);
    expect((await dataOf(id)).hashtags).toEqual(["bakery", "orders"]);
    await expect(saveHashtags(deps.db, id, "bakery")).rejects.toThrow(/Approve the caption/);
    await saveCaption(deps.db, id, "My own caption");
    await approveCaption(deps.db, id);
    await expect(saveHashtags(deps.db, id, Array.from({ length: 31 }, (_, n) => `tag${n}`).join(" "))).rejects.toThrow(/up to 30/);
  });

  it("takes the title you tick or write, and the look of an approved Reels cover template", async () => {
    const id = await finishedNew();
    const cover = (await dataOf(id)).cover!;
    expect(cover).toMatchObject({ kind: "cover", size: "tall", heading: "Stop losing orders" });
    expect(cover.look).toBeUndefined();

    const made = await createTemplate(deps, "en", { name: "Dark", type: "reels_cover", samples: [] });
    await expect(makeCover(deps.db, id, made)).rejects.toThrow(/approved Reels cover/);
    await approveTemplate(deps.db, made);
    await makeCover(deps.db, id, made, "cover.jpg");
    expect((await dataOf(id)).cover).toMatchObject({ look: { background: "deep" }, photo: "cover.jpg" });
    expect((await dataOf(id)).styleName).toBe("Dark");

    const carousel = await createTemplate(deps, "en", { name: "Slides", type: "carousel", samples: [] });
    await approveTemplate(deps.db, carousel);
    await expect(makeCover(deps.db, id, carousel)).rejects.toThrow(/Reels cover/);
  });
});

describe("going back", () => {
  it("to a step clears it and the steps after it, and the earlier answers stay", async () => {
    const id = await finishedNew();
    await reopenStep(deps.db, id, "caption");
    expect(await stepOf(id)).toBe("caption");
    expect(await dataOf(id)).toMatchObject({ caption: null, hashtagsDone: false, coverDone: false, coverTitle: null, branch: "new", scriptApproved: true });
    await reopenStep(deps.db, id, "angle");
    const item = await requireItem(deps.db, id);
    expect(item).toMatchObject({ angle: null, reel: null });
    expect(reelStep(item)).toBe("angle");
  });
});

describe("the edit brief and the shots", () => {
  /** A new video taken to the brief. */
  async function atBrief() {
    const id = await finishedNew();
    await reopenStep(deps.db, id, "brief");
    return id;
  }

  it("keeps what you wrote when an earlier step is opened again, but asks to agree again", async () => {
    const id = await atBrief();
    await saveBrief(deps.db, id, "  Show my screen while I say the price.  ", true, true);
    expect(await dataOf(id)).toMatchObject({ editBrief: "Show my screen while I say the price.", intro: true, outro: true, briefDone: true });
    await reopenStep(deps.db, id, "storyboard");
    expect(await stepOf(id)).toBe("storyboard");
    await reopenStep(deps.db, id, "brief");
    expect(await stepOf(id)).toBe("brief");
    expect((await dataOf(id)).editBrief).toBe("Show my screen while I say the price.");
  });

  it("goes to the post with the brief and the cards you asked for", async () => {
    const id = await atBrief();
    await saveBrief(deps.db, id, "Show my screen while I say the price.", true, false);
    await approveStoryboard(deps.db, id);
    const { ideaId } = await sendToPublish(deps.db, id);
    const [post] = (await getPieces(deps.db, ideaId)).filter((piece) => piece.platform === "reel");
    expect(post.current.content).toMatchObject({ editBrief: "Show my screen while I say the price.", intro: true });
    expect(post.current.content.outro).toBeUndefined();
  });

  it("won't take the brief before the cover, or agree shots for a video you already have", async () => {
    const id = await atBranch();
    await chooseBranch(deps, id, "existing");
    await expect(saveBrief(deps.db, id, "x", false, false)).rejects.toThrow(/cover first/);
    await expect(approveStoryboard(deps.db, id)).rejects.toThrow(/script/);
  });

  it("times each shot from the words said", () => {
    expect(partSeconds("one two three four five")).toBe(2);
    expect(partSeconds(Array(25).fill("word").join(" "))).toBe(10);
    expect(partSeconds("")).toBe(2);
  });
});

/** 20 phrases of 6 seconds, so a clip of two minutes. */
const PHRASES = Array.from({ length: 20 }, (_, index) => ({
  start: index * 6,
  end: index * 6 + 5.5,
  text: `Phrase ${index}`,
  words: [{ text: `Phrase ${index}`, start: index * 6, end: index * 6 + 5.5 }],
}));

/** Uploads a clip and finishes reading it without FFmpeg: the studio's own reading fails on this fake file, so the result is written after. */
async function readyClip(id: string, duration = 120) {
  const clipId = await attachClip(deps.db, id, { file: "00000000-0000-4000-8000-000000000001.mp4", originalName: "take.mp4", size: 10 });
  await waitForJob(`footage:${clipId}`);
  await deps.db
    .update(footage)
    .set({ status: "ready", stage: null, error: null, duration, width: 1080, height: 1920, phrases: PHRASES, pauses: [], pausesVersion: PAUSES_VERSION })
    .where(eq(footage.id, clipId));
  return clipId;
}

describe("a picture for each shot", () => {
  it("draws a card from what the shot shows, takes your photo, or asks the image model", async () => {
    const id = await finishedNew();
    await makeShotPicture(deps.db, id, 0, "card");
    expect((await dataOf(id)).shotPictures[0]).toMatchObject({ kind: "cover", size: "tall", heading: "Close-up" });
    await makeShotPicture(deps.db, id, 1, "photo", { photo: "11111111-1111-4111-8111-111111111111.jpg" });
    expect((await dataOf(id)).shotPictures[1]).toMatchObject({ heading: "You at the oven", photo: "11111111-1111-4111-8111-111111111111.jpg" });
    const generate = vi.fn(async () => "22222222-2222-4222-8222-222222222222.png");
    await makeShotPicture(deps.db, id, 2, "ai", { generate });
    // The prompt carries what the camera shows and what is said, and asks for no text on the picture.
    expect(generate).toHaveBeenCalledWith(expect.stringMatching(/Close-up.*Follow for more.*no text/s));
    const data = await dataOf(id);
    expect(data.shotPictures[2]).toMatchObject({ heading: "", photo: "22222222-2222-4222-8222-222222222222.png" });
    // Making one shot's picture leaves the others as they were.
    expect(data.shotPictures).toHaveLength(3);
    expect(data.shotPictures[0]?.heading).toBe("Close-up");
  });

  it("refuses a shot that isn't there, a way it doesn't know, a missing photo, and a script that was changed", async () => {
    const id = await finishedNew();
    await expect(makeShotPicture(deps.db, id, 9, "card")).rejects.toThrow(/no longer there/);
    await expect(makeShotPicture(deps.db, id, 0, "paint")).rejects.toThrow(/Choose how/);
    await expect(makeShotPicture(deps.db, id, 0, "photo")).rejects.toThrow(/Choose a photo/);
    await expect(makeShotPicture(deps.db, id, 0, "ai")).rejects.toThrow(/isn't set up/);
    await makeShotPicture(deps.db, id, 0, "card");
    await reopenStep(deps.db, id, "script");
    expect((await dataOf(id)).shotPictures).toEqual([]);
  });
});

describe("a video you already have", () => {
  const moments = (extra: object[] = []) => ({
    moments: [
      { from: 0, to: 3, title: "The opening", hook: "Open", why: "Clear start", score: 6 },
      { from: 6, to: 11, title: "The price story", hook: "Price", why: "A real story", score: 9 },
      ...extra,
    ],
  });
  const withFindMoments = (answer: object) => {
    (deps.writer as unknown as { findMoments: unknown }).findMoments = vi.fn(async () => answer);
  };

  async function atClip() {
    const id = await atBranch();
    await chooseBranch(deps, id, "existing");
    await chooseHook(deps.db, id, HOOKS[0].text);
    return id;
  }

  it("asks for the clip after the hook, then for the part, and skips both for a new video", async () => {
    const id = await atClip();
    expect(await stepOf(id)).toBe("clip");
    await readyClip(id);
    expect(await stepOf(id)).toBe("part");
    await choosePart(deps.db, id, null);
    expect(await stepOf(id)).toBe("flashback");
    await chooseFlashback(deps.db, id, null);
    expect(await stepOf(id)).toBe("caption");

    const fresh = await atBranch();
    await chooseBranch(deps, fresh, "new");
    await chooseHook(deps.db, fresh, HOOKS[0].text);
    expect(await stepOf(fresh)).toBe("script");
  });

  it("files the clip under a pair id the post takes later, and keeps it when the hook changes", async () => {
    const id = await atClip();
    const clipId = await readyClip(id);
    const data = await dataOf(id);
    expect(data.pairId).toMatch(/^[0-9a-f-]{36}$/);
    const [row] = await deps.db.select().from(footage).where(eq(footage.id, clipId));
    expect(row.pairId).toBe(data.pairId);
    expect(row.language).toBe("en");
    await reopenStep(deps.db, id, "hook");
    await chooseHook(deps.db, id, HOOKS[1].text);
    expect((await dataOf(id)).footageId).toBe(clipId);
  });

  it("lets the editor find the best parts, and keeps the one you choose", async () => {
    const id = await atClip();
    await readyClip(id);
    withFindMoments(moments());
    await findBestParts(deps, id);
    // The best-scored part comes first.
    expect((await dataOf(id)).moments.map((moment) => moment.title)).toEqual(["The price story", "The opening"]);
    await choosePart(deps.db, id, 0);
    expect((await dataOf(id)).part).toEqual({ from: 6, to: 11 });
    expect(await stepOf(id)).toBe("flashback");
    await chooseFlashback(deps.db, id, null);
    expect(await stepOf(id)).toBe("caption");
    await reopenStep(deps.db, id, "part");
    expect((await dataOf(id)).part).toBeNull();
    expect(await stepOf(id)).toBe("part");
  });

  it("refuses to look for parts before the clip is read, in a short clip, or when nothing fits", async () => {
    const id = await atClip();
    const clipId = await attachClip(deps.db, id, { file: "00000000-0000-4000-8000-000000000002.mp4", originalName: "take.mp4", size: 10 });
    await waitForJob(`footage:${clipId}`);
    await expect(findBestParts(deps, id)).rejects.toThrow(/Wait until your clip is read/);
    await expect(choosePart(deps.db, id, null)).rejects.toThrow(/Wait until your clip is read/);
    await readyClip(id, 40);
    await expect(findBestParts(deps, id)).rejects.toThrow(/already short/);
    await readyClip(id, 120);
    withFindMoments({ moments: [{ from: 0, to: 0, title: "Too short", hook: "", why: "", score: 5 }] });
    await expect(findBestParts(deps, id)).rejects.toThrow(/didn't find a part/);
    await expect(choosePart(deps.db, id, 3)).rejects.toThrow(/no longer there/);
  });

  it("starts again when a different clip is uploaded", async () => {
    const id = await atClip();
    await readyClip(id);
    withFindMoments(moments());
    await findBestParts(deps, id);
    await choosePart(deps.db, id, 0);
    const second = await readyClip(id);
    const data = await dataOf(id);
    expect(data.footageId).toBe(second);
    expect(data.moments).toEqual([]);
    expect(data.part).toBeNull();
    expect(await stepOf(id)).toBe("part");
  });

  it("lets the editor find a flashback line, and keeps your choice until the clip changes", async () => {
    const id = await atClip();
    await readyClip(id);
    await choosePart(deps.db, id, null);
    expect(await stepOf(id)).toBe("flashback");
    const find = vi.fn(async () => ({
      moments: [
        { from: 14, to: 14, title: "The result", hook: "", why: "Gripping", score: 9 },
        { from: 16, to: 16, title: "The price", hook: "", why: "A number", score: 7 },
        // Too long for a hook: 12 seconds.
        { from: 2, to: 3, title: "Too long", hook: "", why: "", score: 8 },
      ],
    }));
    (deps.writer as unknown as { findMoments: unknown }).findMoments = find;
    await findFlashbacks(deps, id);
    expect(find).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ flashback: true }));
    expect((await dataOf(id)).flashbacks.map((line) => line.title)).toEqual(["The result", "The price"]);
    await chooseFlashback(deps.db, id, 1);
    expect((await dataOf(id)).flashback).toEqual({ from: 16, to: 16 });
    expect(await stepOf(id)).toBe("caption");
    await expect(chooseFlashback(deps.db, id, 5)).rejects.toThrow(/no longer there/);
    // A different clip has different phrases, so the line is asked for again.
    await readyClip(id);
    expect((await dataOf(id)).flashback).toBeNull();
    expect((await dataOf(id)).flashbacks).toEqual([]);
  });

  it("can go without a flashback, and refuses a search before the clip is read", async () => {
    const id = await atClip();
    await expect(findFlashbacks(deps, id)).rejects.toThrow(/Wait until your clip is read/);
    await readyClip(id);
    await choosePart(deps.db, id, null);
    await chooseFlashback(deps.db, id, null);
    expect((await dataOf(id)).flashback).toBeNull();
    expect(await stepOf(id)).toBe("caption");
    (deps.writer as unknown as { findMoments: unknown }).findMoments = vi.fn(async () => ({ moments: [{ from: 0, to: 5, title: "Too long", hook: "", why: "", score: 5 }] }));
    await expect(findFlashbacks(deps, id)).rejects.toThrow(/didn't find a line/);
  });

  it("only lets an approved intro or outro clip from the library open or close the reel", async () => {
    const id = await atBranch();
    await chooseBranch(deps, id, "new");
    await chooseHook(deps.db, id, HOOKS[0].text);
    await writeScript(deps, id);
    await approveScript(deps.db, id, await version(id));
    await writeCaption(deps, id);
    await approveCaption(deps.db, id);
    await saveHashtags(deps.db, id, "#bakery");
    await proposeCoverTitles(deps, id);
    await chooseCoverTitle(deps.db, id, "Stop losing orders");
    await makeCover(deps.db, id, null);
    const [intro] = await deps.db.insert(libraryClips).values({ kind: "intro", name: "Logo", file: "x.mp4", duration: 2, width: 640, height: 360 }).returning();
    await expect(saveBrief(deps.db, id, "", false, false, { intro: intro.id })).rejects.toThrow(/approved intro/);
    await deps.db.update(libraryClips).set({ approved: true }).where(eq(libraryClips.id, intro.id));
    await expect(saveBrief(deps.db, id, "", false, false, { outro: intro.id })).rejects.toThrow(/approved outro/);
    await saveBrief(deps.db, id, "", false, false, { intro: intro.id });
    expect((await dataOf(id)).introClip).toBe(intro.id);
    await approveStoryboard(deps.db, id);
    const { ideaId } = await sendToPublish(deps.db, id);
    const [post] = (await getPieces(deps.db, ideaId)).filter((piece) => piece.platform === "reel");
    expect(post.current.content.introClip).toBe(intro.id);
    expect(post.current.content.outroClip).toBeUndefined();
  });

  it("only takes a clip for a video you already have", async () => {
    const id = await atBranch();
    await expect(attachClip(deps.db, id, { file: "x.mp4", originalName: "x.mp4", size: 1 })).rejects.toThrow();
    await chooseBranch(deps, id, "new");
    await chooseHook(deps.db, id, HOOKS[0].text);
    await expect(attachClip(deps.db, id, { file: "x.mp4", originalName: "x.mp4", size: 1 })).rejects.toThrow(/already have a video/);
  });
});

describe("sending to publish", () => {
  it("makes one Instagram Reel post with the caption, cover title, cover picture and script", async () => {
    const id = await finishedNew();
    const { ideaId } = await sendToPublish(deps.db, id);
    expect((await sendToPublish(deps.db, id)).ideaId).toBe(ideaId);
    const [post] = (await getPieces(deps.db, ideaId)).filter((piece) => piece.platform === "reel");
    expect(post.current.content).toMatchObject({
      body: "Orders slip away on the phone.\n\n#bakery #orders",
      title: "Stop losing orders",
      script: SCRIPT,
      image: { kind: "cover", size: "tall", heading: "Stop losing orders" },
    });
    expect(await stepOf(id)).toBe("done");
  });

  it("only offers flashback lines from the part you kept", async () => {
    const id = await atBranch();
    await chooseBranch(deps, id, "existing");
    await chooseHook(deps.db, id, HOOKS[0].text);
    await readyClip(id);
    (deps.writer as unknown as { findMoments: unknown }).findMoments = vi.fn(async () => ({
      moments: [{ from: 6, to: 11, title: "The price story", hook: "", why: "", score: 9 }],
    }));
    await findBestParts(deps, id);
    await choosePart(deps.db, id, 0);
    const find = vi.fn(async () => ({
      moments: [
        // Inside the kept part (phrases 6 to 11), and one from a part that was cut away.
        { from: 10, to: 10, title: "Inside", hook: "", why: "", score: 8 },
        { from: 14, to: 14, title: "Cut away", hook: "", why: "", score: 9 },
      ],
    }));
    (deps.writer as unknown as { findMoments: unknown }).findMoments = find;
    await findFlashbacks(deps, id);
    expect((await dataOf(id)).flashbacks.map((line) => line.title)).toEqual(["Inside"]);
    const asked = (find.mock.calls[0] as unknown as [unknown, { phrases: { number: number }[] }])[1].phrases.map((phrase) => phrase.number);
    expect(Math.min(...asked)).toBe(6);
    expect(Math.max(...asked)).toBe(11);
  });

  it("sends an existing video with no script, carrying its clip and the part kept", async () => {
    const id = await atBranch();
    await chooseBranch(deps, id, "existing");
    await chooseHook(deps.db, id, HOOKS[0].text);
    const clipId = await readyClip(id);
    (deps.writer as unknown as { findMoments: unknown }).findMoments = vi.fn(async () => ({
      moments: [
        { from: 0, to: 3, title: "The opening", hook: "", why: "", score: 4 },
        { from: 6, to: 11, title: "The price story", hook: "", why: "", score: 9 },
      ],
    }));
    await findBestParts(deps, id);
    // The best part comes first.
    await choosePart(deps.db, id, 0);
    (deps.writer as unknown as { findMoments: unknown }).findMoments = vi.fn(async () => ({
      moments: [{ from: 10, to: 10, title: "The result", hook: "", why: "Gripping", score: 9 }],
    }));
    await findFlashbacks(deps, id);
    await chooseFlashback(deps.db, id, 0);
    await writeCaption(deps, id);
    await approveCaption(deps.db, id);
    await saveHashtags(deps.db, id, "bakery");
    await chooseCoverTitle(deps.db, id, "Stop losing orders");
    await makeCover(deps.db, id, null);
    await saveBrief(deps.db, id, "", false, false);
    // An existing video has no shots to look at.
    expect(await stepOf(id)).toBe("publish");
    const { ideaId } = await sendToPublish(deps.db, id);
    const [post] = (await getPieces(deps.db, ideaId)).filter((piece) => piece.platform === "reel");
    expect(post.current.content.script).toBeUndefined();
    expect(post.current.content.title).toBe("Stop losing orders");
    expect(post.current.content.footage).toBe(clipId);
    expect(post.current.content.window).toEqual({ from: 6, to: 11 });
    expect(post.current.content.flashback).toEqual({ from: 10, to: 10 });
    // The post's video editor finds the clip, because the idea took the pair id the clip was filed under.
    const [idea] = await deps.db.select().from(ideas).where(eq(ideas.id, ideaId));
    expect(idea.pairId).toBe((await dataOf(id)).pairId);
    const state = await videoState(deps.db, post.id, "reel", "en", post.current.content);
    expect(state.clip?.id).toBe(clipId);
  });

  it("only after every step is finished", async () => {
    const id = await atBranch();
    await expect(sendToPublish(deps.db, id)).rejects.toThrow(/Finish the steps/);
  });
});
