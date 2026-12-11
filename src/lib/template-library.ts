import { and, asc, eq } from "drizzle-orm";
import type { Db } from "./db/client";
import { templates } from "./db/schema";
import { StudioError } from "./errors";
import type { Language } from "./language";
import { writingContext, type StudioDeps } from "./studio";
import {
  cleanLook,
  guessLook,
  isTemplateType,
  MAX_SAMPLES,
  TEMPLATE_NAME_LIMIT,
  type TemplateLook,
  type TemplateType,
} from "./templates";

export type Template = typeof templates.$inferSelect;

async function requireTemplate(db: Db, id: string): Promise<Template> {
  const [template] = await db.select().from(templates).where(eq(templates.id, id));
  if (!template) throw new StudioError("This template no longer exists.");
  return template;
}

/** The library, grouped by the caller. Drafts wait for your approval and are not offered for use. */
export async function listTemplates(db: Db, options: { type?: TemplateType; approvedOnly?: boolean } = {}): Promise<Template[]> {
  const filters = [
    ...(options.type ? [eq(templates.type, options.type)] : []),
    ...(options.approvedOnly ? [eq(templates.approved, true)] : []),
  ];
  return db
    .select()
    .from(templates)
    .where(filters.length ? and(...filters) : undefined)
    .orderBy(asc(templates.createdAt), asc(templates.id));
}

/** The AI designs the look; when it can't, code gives one from the name so you still get a preview. */
async function designLook(
  { db, writer }: StudioDeps,
  language: Language,
  input: { name: string; type: TemplateType; samples: number; previous: unknown; request: string },
): Promise<TemplateLook> {
  try {
    return cleanLook(await writer.designTemplate(await writingContext(db, language), input));
  } catch (error) {
    // A change you asked for must not be swapped for a guess without telling you.
    if (input.request) throw error;
    console.error("The designer couldn't make the template:", error);
    return guessLook(input.name);
  }
}

/** A new template from a name, a type and a few samples. It is a draft until you approve it. */
export async function createTemplate(
  deps: StudioDeps,
  language: Language,
  input: { name: string; type: string; samples: string[] },
): Promise<string> {
  const name = input.name.trim().slice(0, TEMPLATE_NAME_LIMIT);
  if (!name) throw new StudioError("Give the template a name.");
  if (!isTemplateType(input.type)) throw new StudioError("Choose what the template is for.");
  if (input.samples.length > MAX_SAMPLES) throw new StudioError(`Use at most ${MAX_SAMPLES} samples.`);
  const [same] = await deps.db
    .select({ id: templates.id })
    .from(templates)
    .where(and(eq(templates.type, input.type), eq(templates.name, name)));
  if (same) throw new StudioError("A template of this kind already has this name. Choose another.");
  const look = await designLook(deps, language, { name, type: input.type, samples: input.samples.length, previous: null, request: "" });
  const [made] = await deps.db
    .insert(templates)
    .values({ name, type: input.type, look, samples: input.samples })
    .returning({ id: templates.id });
  return made.id;
}

/** Feedback on a template's look: the designer changes it. An approved template goes back to a draft. */
export async function reviseTemplate(deps: StudioDeps, language: Language, id: string, request: string) {
  const template = await requireTemplate(deps.db, id);
  const look = await designLook(deps, language, {
    name: template.name,
    type: template.type as TemplateType,
    samples: template.samples.length,
    previous: template.look,
    request,
  });
  await deps.db.update(templates).set({ look, approved: false }).where(eq(templates.id, id));
}

/** Your own choices for the look. They too need approving before the template can be used. */
export async function saveTemplateLook(db: Db, id: string, look: unknown) {
  await requireTemplate(db, id);
  await db.update(templates).set({ look: cleanLook(look), approved: false }).where(eq(templates.id, id));
}

export async function approveTemplate(db: Db, id: string) {
  await requireTemplate(db, id);
  await db.update(templates).set({ approved: true }).where(eq(templates.id, id));
}

/** Posts that already used it keep their look: it is copied onto each post, not looked up. */
export async function deleteTemplate(db: Db, id: string) {
  await requireTemplate(db, id);
  await db.delete(templates).where(eq(templates.id, id));
}
