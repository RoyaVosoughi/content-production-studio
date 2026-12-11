import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WritingModel } from "@/lib/ai/types";
import { getPieces } from "@/lib/content";
import { newsItems } from "@/lib/db/schema";
import { toggleRoute } from "@/lib/news";
import {
  answerAngle,
  approveDraft,
  approveImage,
  chooseGoal,
  chooseTemplate,
  discardItem,
  giveSourceText,
  listQueue,
  reopenStep,
  requireItem,
  reviseDraft,
  reviseImage,
  saveDraft,
  sendToPublish,
  startFromInput,
  startFromNews,
  undoDraft,
} from "@/lib/pipeline";
import { currentStep } from "@/lib/pipeline-steps";
import { telegramPublisher } from "@/lib/publishers/telegram";
import type { StudioDeps } from "@/lib/studio";
import { studioDb } from "./fixtures/brand";

let deps: StudioDeps;
let writeStudioPost: ReturnType<typeof vi.fn>;
let writeImageWords: ReturnType<typeof vi.fn>;
let writeStudioArticle: ReturnType<typeof vi.fn>;
let read: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  writeStudioPost = vi.fn(async () => ({ body: "The first line.\n\nThe second part." }));
  writeImageWords = vi.fn(async () => ({ heading: "On the image", text: "", items: [] }));
  writeStudioArticle = vi.fn(async () => ({
    title: "Ordering without the phone",
    excerpt: "How a small café stopped losing orders.",
    tags: ["cafes"],
    body: "## The problem\n\nSee [the study](https://example.com/a).",
  }));
  read = vi.fn(async (urls: string[]) => ({ pages: urls.map((url) => ({ url, title: "The page", content: "The full article", publishedDate: null })), failed: [] }));
  deps = {
    db: await studioDb(),
    writer: {
      writeStudioPost,
      writeStudioArticle,
      writeImageWords,
      revisePiece: vi.fn(async () => ({ body: "Rewritten." })),
      learn: vi.fn(),
    } as unknown as WritingModel,
    searcher: { search: vi.fn(), read: read as unknown as StudioDeps["searcher"]["read"] },
  };
});

const stepOf = async (id: string) => currentStep(await requireItem(deps.db, id));

/** An item taken to an approved text. */
async function approved(channel: "linkedin" | "telegram" = "linkedin") {
  const id = await startFromInput(deps.db, "en", channel, "Ordering without the phone https://example.com/a");
  await chooseGoal(deps, id, "trust");
  await answerAngle(deps, id, "Phones lose orders.");
  await approveDraft(deps.db, id, 1);
  return id;
}

describe("a tab's queue", () => {
  it("holds what the Scout sent there until it is started, and gets it back when discarded", async () => {
    const [news] = await deps.db
      .insert(newsItems)
      .values({ language: "en", url: "https://example.com/n", title: "News", summary: "S", angle: "A", importance: 3, suggested: "blog", routes: ["linkedin"] })
      .returning();
    expect(await listQueue(deps.db, "en", "linkedin")).toHaveLength(1);
    expect(await listQueue(deps.db, "en", "telegram")).toHaveLength(0);

    const id = await startFromNews(deps.db, news.id, "linkedin");
    expect(await startFromNews(deps.db, news.id, "linkedin")).toBe(id);
    expect(await listQueue(deps.db, "en", "linkedin")).toHaveLength(0);

    await discardItem(deps.db, id);
    expect(await listQueue(deps.db, "en", "linkedin")).toHaveLength(1);
  });
});

describe("the steps of a post", () => {
  it("run in order, reading the link and writing from the goal and your view", async () => {
    const id = await startFromInput(deps.db, "en", "linkedin", "Ordering https://example.com/a");
    expect(await stepOf(id)).toBe("topic");
    await expect(answerAngle(deps, id, "Too soon")).rejects.toThrow("steps before");

    await chooseGoal(deps, id, "attract");
    expect(read).toHaveBeenCalledWith(["https://example.com/a"]);
    expect(await stepOf(id)).toBe("angle");

    await answerAngle(deps, id, "My view");
    expect(writeStudioPost.mock.calls[0][1]).toMatchObject({ goal: "attract", angle: "My view", source: { text: "The full article" } });
    expect(await stepOf(id)).toBe("review");
    await expect(chooseTemplate(deps, id, "quote")).rejects.toThrow("Approve the text");

    await approveDraft(deps.db, id, 1);
    expect(await stepOf(id)).toBe("template");
    await chooseTemplate(deps, id, "quote");
    expect(await stepOf(id)).toBe("image");
    await expect(sendToPublish(deps.db, id)).rejects.toThrow("steps before");
    await approveImage(deps.db, id);
    expect(await stepOf(id)).toBe("publish");
  });

  it("waits for the text when the page can't be opened", async () => {
    read.mockResolvedValueOnce({ pages: [], failed: ["https://example.com/a"] });
    const id = await startFromInput(deps.db, "en", "linkedin", "https://example.com/a");
    await chooseGoal(deps, id, "trust");
    expect(await stepOf(id)).toBe("fetch");
    await giveSourceText(deps.db, id, "Pasted text");
    expect(await stepOf(id)).toBe("angle");
  });

  it("keeps the earlier text through feedback, and refuses a stale edit", async () => {
    const id = await approved();
    await reviseDraft(deps, id, 1, "Shorter");
    let item = await requireItem(deps.db, id);
    expect(item).toMatchObject({ draft: "Rewritten.", approved: false, version: 2 });
    await expect(saveDraft(deps.db, id, 1, "Old tab")).rejects.toThrow("changed since");
    await undoDraft(deps.db, id, 2);
    item = await requireItem(deps.db, id);
    expect(item.draft).toBe("The first line.\n\nThe second part.");
  });

  it("doesn't approve a text with a placeholder", async () => {
    writeStudioPost.mockResolvedValueOnce({ body: "We saved [number] hours." });
    const id = await startFromInput(deps.db, "en", "linkedin", "Hours");
    await chooseGoal(deps, id, "trust");
    await answerAngle(deps, id, "");
    await expect(approveDraft(deps.db, id, 1)).rejects.toThrow("square brackets");
  });

  it("makes the image's words in code when the writer can't, but not for a change you asked for", async () => {
    writeImageWords.mockRejectedValue(new Error("The AI is busy"));
    const id = await approved();
    await chooseTemplate(deps, id, "quote");
    expect((await requireItem(deps.db, id)).image).toMatchObject({ kind: "quote", heading: "The first line." });
    await expect(reviseImage(deps, id, "Bolder")).rejects.toThrow("busy");
  });

  it("clears what came after a step you open again", async () => {
    const id = await approved();
    await chooseTemplate(deps, id, "quote");
    await reopenStep(deps.db, id, "angle");
    expect(await requireItem(deps.db, id)).toMatchObject({ angle: null, approved: false, template: null, image: null });
  });
});

describe("sending to publish", () => {
  it("makes one post with the approved text and image, and locks the steps", async () => {
    const id = await approved();
    await chooseTemplate(deps, id, "quote");
    await approveImage(deps.db, id);
    const { ideaId } = await sendToPublish(deps.db, id);
    expect(await sendToPublish(deps.db, id)).toEqual({ ideaId });

    const posts = await getPieces(deps.db, ideaId);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ platform: "linkedin", publication: null });
    expect(posts[0].current.content).toMatchObject({ body: "The first line.\n\nThe second part.", image: { heading: "On the image" } });
    expect(await stepOf(id)).toBe("done");
    await expect(reopenStep(deps.db, id, "review")).rejects.toThrow("already sent");
  });

  it("makes a post without an image when you choose none", async () => {
    const id = await approved("telegram");
    await chooseTemplate(deps, id, "none");
    const { ideaId } = await sendToPublish(deps.db, id);
    const [post] = await getPieces(deps.db, ideaId);
    expect(post.platform).toBe("telegram");
    expect(post.current.content.image).toBeUndefined();
  });

  it("sends a Telegram image as one photo with the text under it", async () => {
    const fetched = vi.fn(async () => Response.json({ ok: true, result: { message_id: 7, chat: { id: -1001, username: "sam" } } }));
    vi.stubGlobal("fetch", fetched);
    try {
      const published = await telegramPublisher.publish({
        language: "en",
        content: { body: "The post" },
        key: "k",
        images: async () => [],
        image: async () => ({ jpeg: Buffer.from("jpeg"), alt: "", width: 1200, height: 1200 }),
      });
      const [url, request] = fetched.mock.calls[0] as unknown as [string, { body: FormData }];
      expect(url).toContain("/sendPhoto");
      expect(request.body.get("caption")).toBe("The post");
      expect(published.url).toBe("https://t.me/sam/7");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("a blog article", () => {
  /** An article taken to the review step. */
  async function written(input = "Ordering https://example.com/a") {
    const id = await startFromInput(deps.db, "en", "blog", input);
    await chooseGoal(deps, id, "trust");
    await answerAngle(deps, id, "Phones lose orders.");
    return id;
  }

  it("is written with a title, summary and address, and gets its cover on approval without asking the writer", async () => {
    const id = await written();
    expect(writeStudioPost).not.toHaveBeenCalled();
    expect((await requireItem(deps.db, id)).meta).toMatchObject({ title: "Ordering without the phone", slug: "ordering-without-the-phone" });

    // The link in the text is Markdown, not an unfilled placeholder.
    await approveDraft(deps.db, id, 1);
    expect(writeImageWords).not.toHaveBeenCalled();
    expect(await stepOf(id)).toBe("image");
    expect((await requireItem(deps.db, id)).image).toMatchObject({ kind: "cover", size: "wide", heading: "Ordering without the phone" });
  });

  it("keeps its address through edits and feedback, and brings the earlier title back", async () => {
    const id = await written();
    const fields = { title: "A new title", excerpt: "Summary", slug: "ordering-without-the-phone" };
    await saveDraft(deps.db, id, 1, "Text", fields);
    expect((await requireItem(deps.db, id)).meta).toMatchObject({ title: "A new title", tags: ["cafes"] });

    await reviseDraft(deps, id, 2, "Shorter");
    expect((await requireItem(deps.db, id)).meta).toMatchObject({ title: "A new title", slug: "ordering-without-the-phone" });

    await undoDraft(deps.db, id, 3);
    await undoDraft(deps.db, id, 4);
    expect((await requireItem(deps.db, id)).draft).toBe("Rewritten.");
  });

  it("gives a title in Persian an address of its own", async () => {
    writeStudioArticle.mockResolvedValueOnce({ title: "سفارش", excerpt: "", tags: [], body: "متن" });
    const id = await written("Orders");
    expect((await requireItem(deps.db, id)).meta?.slug).toBe(`post-${id.slice(0, 8)}`);
  });

  it("is sent to publish as a website article with its cover", async () => {
    const id = await written();
    await approveDraft(deps.db, id, 1);
    await approveImage(deps.db, id);
    const { ideaId } = await sendToPublish(deps.db, id);
    const [post] = await getPieces(deps.db, ideaId);
    expect(post.platform).toBe("website");
    expect(post.current.content).toMatchObject({
      title: "Ordering without the phone",
      slug: "ordering-without-the-phone",
      tags: ["cafes"],
      image: { size: "wide" },
    });
  });
});

describe("choosing a channel on the Scout page", () => {
  it("says whether the item was sent to the queue or taken out of it", async () => {
    const [news] = await deps.db
      .insert(newsItems)
      .values({ language: "en", url: "https://example.com/r", title: "News", summary: "S", angle: "A", importance: 3, suggested: "blog" })
      .returning();
    expect(await toggleRoute(deps.db, news.id, "linkedin")).toBe(true);
    expect(await toggleRoute(deps.db, news.id, "linkedin")).toBe(false);
  });
});
