import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NewsAnalysis, NewsCandidate, SearchResult, WritingModel } from "@/lib/ai/types";
import { collectNews, dropRepeats, listNews, normalizeUrl, reanalyseNews, saveNewsEdit, toggleRoute } from "@/lib/news";
import { brandKits, evaluations } from "@/lib/db/schema";
import { getBrandKit, type StudioDeps } from "@/lib/studio";
import { studioDb } from "./fixtures/brand";

const result = (url: string, title: string): SearchResult => ({ url, title, content: "Details", publishedDate: null });
const FIRST = result("https://example.com/a", "A new assistant for small shops");
const SECOND = result("https://example.com/b", "Report about meetings at work");

const analysis = (item: NewsCandidate, extra: Partial<NewsAnalysis> = {}): NewsAnalysis => ({
  number: item.number,
  relevant: true,
  title: item.title,
  summary: "Summary",
  importance: 9,
  angle: "Angle",
  channel: "website",
  ...extra,
});

type Input = { items: NewsCandidate[] };

let deps: StudioDeps;
let analyseNews: ReturnType<typeof vi.fn>;
let search: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  analyseNews = vi.fn(async (_context, { items }: Input) => items.map((item) => analysis(item)));
  search = vi.fn(async () => [FIRST, SECOND]);
  const db = await studioDb();
  // The sample kit counts as one you have saved: the scout collects nothing before that.
  await getBrandKit(db, "en");
  await db.update(brandKits).set({ isDraft: false });
  deps = {
    db,
    writer: { analyseNews, learn: vi.fn() } as unknown as WritingModel,
    searcher: {
      search: search as unknown as StudioDeps["searcher"]["search"],
      read: async (urls) => ({ pages: urls.map((url) => result(url, "A page you pasted")), failed: [] }),
    },
  };
});

describe("removing repeats", () => {
  it("treats tracking parameters and www as the same address, and skips what isn't a web address", () => {
    expect(normalizeUrl("https://www.example.com/a/?utm_source=x#top")).toBe("https://example.com/a");
    expect(normalizeUrl("javascript:alert(1)")).toBeNull();
  });

  it("keeps one of two items with the same headline, and nothing already listed", () => {
    const copy = result("https://other.com/a", FIRST.title);
    expect(dropRepeats([FIRST, copy, SECOND], [{ url: SECOND.url, title: SECOND.title }])).toEqual([FIRST]);
  });
});

describe("collecting news", () => {
  it("saves the relevant items with a known channel and an importance from 1 to 5", async () => {
    analyseNews.mockImplementationOnce(async (_context, { items }: Input) => items.map((item) => analysis(item, { relevant: item.number === 1 })));
    expect(await collectNews(deps, "en", "")).toBe(1);
    const [item] = await listNews(deps.db, "en");
    expect(item).toMatchObject({ url: FIRST.url, suggested: "blog", importance: 5, routes: [] });
  });

  it("doesn't list the same news twice", async () => {
    await collectNews(deps, "en", "");
    await expect(collectNews(deps, "en", "")).rejects.toThrow("Nothing new");
  });

  it("reads only the pasted link, without searching, and keeps it", async () => {
    analyseNews.mockImplementationOnce(async (_context, { items }: Input) => items.map((item) => analysis(item, { relevant: false })));
    expect(await collectNews(deps, "en", "https://example.com/mine")).toBe(1);
    expect(search).not.toHaveBeenCalled();
  });
});

describe("the brand kit", () => {
  it("is needed before collecting", async () => {
    await deps.db.update(brandKits).set({ isDraft: true });
    await expect(collectNews(deps, "en", "")).rejects.toThrow("about your brand");
    expect(search).not.toHaveBeenCalled();
  });
});

describe("queues", () => {
  it("sends an item to several queues and takes it out again", async () => {
    await collectNews(deps, "en", "");
    const [item] = await listNews(deps.db, "en");
    await toggleRoute(deps.db, item.id, "reels");
    await toggleRoute(deps.db, item.id, "story");
    expect(await listNews(deps.db, "en", "sent", "reels")).toHaveLength(1);
    expect(await listNews(deps.db, "en", "unrouted")).toHaveLength(1);
    await toggleRoute(deps.db, item.id, "reels");
    expect(await listNews(deps.db, "en", "sent", "reels")).toHaveLength(0);
    await expect(toggleRoute(deps.db, item.id, "fax")).rejects.toThrow("Unknown channel");
  });

  it("keeps a queued item after its week, and drops the rest from the list", async () => {
    await collectNews(deps, "en", "");
    const [item] = await listNews(deps.db, "en");
    await toggleRoute(deps.db, item.id, "telegram");
    const later = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    expect(await listNews(deps.db, "en", "all", undefined, later)).toHaveLength(0);
    expect(await listNews(deps.db, "en", "sent", undefined, later)).toHaveLength(1);
  });
});

describe("changing an analysis", () => {
  it("redoes it from your feedback, or keeps your own words", async () => {
    await collectNews(deps, "en", "");
    const [item] = await listNews(deps.db, "en");
    const current = async () => (await listNews(deps.db, "en")).find((row) => row.id === item.id);
    analyseNews.mockImplementationOnce(async (_context, { items }: Input) => [analysis(items[0], { angle: "Sharper" })]);
    await reanalyseNews(deps, item.id, "Be sharper");
    expect((await current())?.angle).toBe("Sharper");
    await saveNewsEdit(deps.db, item.id, { summary: "My words", angle: "Mine" });
    expect(await current()).toMatchObject({ summary: "My words", angle: "Mine" });
  });
});

describe("the approved evaluation plan", () => {
  const plan = { language: "en", periodKind: "week", periodFrom: new Date(2026, 11, 1), periodTo: new Date(2026, 11, 8), content: { good: ["Café stories did well"], weak: [], focus: ["More café stories"], why: "" } };
  const sentToScout = () => (analyseNews.mock.calls.at(-1)![1] as { actionPlan: string[] }).actionPlan;

  it("goes to the scout when collecting, and a draft doesn't", async () => {
    await deps.db.insert(evaluations).values({ ...plan, status: "draft" });
    await collectNews(deps, "en", "");
    expect(sentToScout().some((line) => line.includes("Approved plan"))).toBe(false);

    await deps.db.update(evaluations).set({ status: "approved", approvedAt: new Date() });
    await deps.db.delete((await import("@/lib/db/schema")).newsItems);
    await collectNews(deps, "en", "");
    expect(sentToScout()).toContain("Approved plan (2026-12-01 to 2026-12-07), work more on: More café stories");
    expect(sentToScout()).toContain("Approved plan (2026-12-01 to 2026-12-07), was good: Café stories did well");
  });

  it("goes to the scout when it redoes one item, and the newest approved plan wins", async () => {
    await deps.db.insert(evaluations).values({ ...plan, status: "approved", approvedAt: new Date() });
    await deps.db.insert(evaluations).values({
      ...plan,
      periodFrom: new Date(2026, 11, 8),
      periodTo: new Date(2026, 11, 15),
      content: { good: [], weak: [], focus: ["Newer focus"], why: "" },
      status: "approved",
      approvedAt: new Date(),
    });
    await collectNews(deps, "en", "");
    const [item] = await listNews(deps.db, "en");
    await reanalyseNews(deps, item.id, "Be sharper");
    const lines = sentToScout().filter((line) => line.startsWith("Approved plan"));
    expect(lines).toEqual(["Approved plan (2026-12-08 to 2026-12-14), work more on: Newer focus"]);
  });
});
