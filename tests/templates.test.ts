import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WritingModel } from "@/lib/ai/types";
import { answerAngle, approveDraft, chooseGoal, requireItem, startFromInput, useLibraryTemplate } from "@/lib/pipeline";
import { imageHtml, cleanImage } from "@/lib/post-image";
import type { StudioDeps } from "@/lib/studio";
import {
  approveTemplate,
  createTemplate,
  deleteTemplate,
  listTemplates,
  reviseTemplate,
  saveTemplateLook,
} from "@/lib/template-library";
import { cleanLook, guessLook, LOOK_DEFAULT } from "@/lib/templates";
import { studioDb } from "./fixtures/brand";

const BRAND = {
  label: "Sam Bakes",
  colors: { primary: "#1d3fd6", dark: "#0b1640", light: "#f6f1e8", highlight: "#f5a524" },
  headingStyle: "serif" as const,
};

let deps: StudioDeps;
let designTemplate: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  designTemplate = vi.fn(async () => ({ ...LOOK_DEFAULT, background: "deep", position: "bottom" }));
  deps = {
    db: await studioDb(),
    writer: {
      designTemplate,
      writeStudioPost: vi.fn(async () => ({ body: "A post." })),
      writeStudioArticle: vi.fn(async () => ({ title: "Title", excerpt: "Summary", tags: [], body: "Text." })),
    } as unknown as WritingModel,
    searcher: { search: vi.fn() },
  };
});

describe("a template's look", () => {
  it("keeps only choices the drawing knows, and never an accent the colour of the page", () => {
    expect(cleanLook({ background: "pink", frame: "border", accent: "cobalt" })).toMatchObject({ background: "cobalt", frame: "border", accent: "amber" });
    expect(cleanLook(null)).toEqual(LOOK_DEFAULT);
  });

  it("is the same for the same name when code has to guess", () => {
    expect(guessLook("Calm")).toEqual(guessLook("Calm"));
  });

  it("changes the picture: the page colour, the frame and the shape", () => {
    const brand = BRAND;
    const plain = imageHtml({ kind: "cover", size: "wide", heading: "Hi", text: "", items: [] }, { language: "en", brand });
    const looked = imageHtml(
      cleanImage({ kind: "cover", size: "tall", heading: "Hi", look: { ...LOOK_DEFAULT, frame: "border", background: "canvas", accent: "cobalt" } })!,
      { language: "en", brand },
    );
    expect(plain).not.toContain("solid");
    expect(looked).toContain("solid");
    expect(looked).toContain("height: 1920px");
  });
});

describe("the library", () => {
  it("makes a draft from a name, a type and samples, and offers it only once approved", async () => {
    const id = await createTemplate(deps, "en", { name: " Calm ", type: "blog_cover", samples: ["a.jpg"] });
    expect(designTemplate.mock.calls[0][1]).toMatchObject({ name: "Calm", type: "blog_cover", samples: 1 });
    expect(await listTemplates(deps.db, { approvedOnly: true })).toHaveLength(0);
    await approveTemplate(deps.db, id);
    const [template] = await listTemplates(deps.db, { type: "blog_cover", approvedOnly: true });
    expect(template).toMatchObject({ name: "Calm", look: { background: "deep", position: "bottom" }, samples: ["a.jpg"] });
    expect(await listTemplates(deps.db, { type: "story" })).toHaveLength(0);
  });

  it("gives a look from the name when the designer can't, but not for a change you asked for", async () => {
    designTemplate.mockRejectedValue(new Error("The AI is busy"));
    const id = await createTemplate(deps, "en", { name: "Calm", type: "story", samples: [] });
    expect((await listTemplates(deps.db))[0].look).toEqual(guessLook("Calm"));
    await expect(reviseTemplate(deps, "en", id, "Darker")).rejects.toThrow("busy");
  });

  it("refuses a missing name, an unknown type and a repeated name", async () => {
    await expect(createTemplate(deps, "en", { name: " ", type: "story", samples: [] })).rejects.toThrow("name");
    await expect(createTemplate(deps, "en", { name: "A", type: "poster", samples: [] })).rejects.toThrow("what the template is for");
    await createTemplate(deps, "en", { name: "A", type: "story", samples: [] });
    await expect(createTemplate(deps, "en", { name: "A", type: "story", samples: [] })).rejects.toThrow("already has this name");
    await createTemplate(deps, "en", { name: "A", type: "carousel", samples: [] });
  });

  it("needs approval again after any change to the look", async () => {
    const id = await createTemplate(deps, "en", { name: "A", type: "story", samples: [] });
    await approveTemplate(deps.db, id);
    await saveTemplateLook(deps.db, id, { ...LOOK_DEFAULT, scale: "large" });
    expect((await listTemplates(deps.db))[0]).toMatchObject({ approved: false, look: { scale: "large" } });
    await approveTemplate(deps.db, id);
    await reviseTemplate(deps, "en", id, "Darker");
    expect((await listTemplates(deps.db))[0].approved).toBe(false);
    await deleteTemplate(deps.db, id);
    expect(await listTemplates(deps.db)).toHaveLength(0);
  });
});

describe("using a template on a blog cover", () => {
  async function coverStep() {
    const id = await startFromInput(deps.db, "en", "blog", "Ordering");
    await chooseGoal(deps, id, "trust");
    await answerAngle(deps, id, "");
    await approveDraft(deps.db, id, 1);
    return id;
  }

  it("copies its look and shape onto the cover and keeps the words", async () => {
    const id = await coverStep();
    const template = await createTemplate(deps, "en", { name: "Calm", type: "blog_cover", samples: [] });
    await expect(useLibraryTemplate(deps.db, id, template)).rejects.toThrow("approved template");
    await approveTemplate(deps.db, template);
    await useLibraryTemplate(deps.db, id, template);
    const item = await requireItem(deps.db, id);
    expect(item.image).toMatchObject({ kind: "cover", size: "wide", heading: "Title", look: { background: "deep" } });
    expect(item.imageApproved).toBe(false);

    // Deleting the template later leaves the cover as it was.
    await deleteTemplate(deps.db, template);
    expect((await requireItem(deps.db, id)).image?.look?.background).toBe("deep");
  });

  it("refuses a template of another kind", async () => {
    const id = await coverStep();
    const story = await createTemplate(deps, "en", { name: "S", type: "story", samples: [] });
    await approveTemplate(deps.db, story);
    await expect(useLibraryTemplate(deps.db, id, story)).rejects.toThrow("right kind");
  });
});

describe("using a template on a LinkedIn post image", () => {
  it("takes the square picture type and keeps the heading", async () => {
    const id = await startFromInput(deps.db, "en", "linkedin", "Ordering");
    await chooseGoal(deps, id, "trust");
    await answerAngle(deps, id, "");
    await approveDraft(deps.db, id, 1);
    const made = await createTemplate(deps, "en", { name: "Post", type: "post_image", samples: [] });
    await approveTemplate(deps.db, made);
    await expect(useLibraryTemplate(deps.db, id, made)).rejects.toThrow("Make the image first");
  });
});
