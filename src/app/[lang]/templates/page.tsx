import { createTemplateAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { LibraryClips } from "@/components/library-clips";
import { TemplateEditor } from "@/components/template-editor";
import { listLibraryClips } from "@/lib/library-clips";
import { slideBrand } from "@/lib/slides";
import { listTemplates } from "@/lib/template-library";
import { MAX_SAMPLES, TEMPLATE_TYPES, TEMPLATE_NAME_LIMIT } from "@/lib/templates";
import { readyPage } from "@/lib/view";

export const dynamic = "force-dynamic";

/** The template library: the looks that covers, stories and carousels are drawn with. */
export default async function TemplatesPage({ params }: { params: Promise<{ lang: string }> }) {
  const { lang: param } = await params;
  const { t, view, db, profile, ui: lang } = await readyPage(param);
  const x = t.templates;
  const brand = slideBrand(profile);
  const all = await listTemplates(db);
  const clips = await listLibraryClips(db);

  return (
    <>
      <h1 className="font-display text-3xl font-semibold">{x.title}</h1>
      <p className="mt-2 max-w-2xl text-ink-soft">{x.intro}</p>

      <section className="mt-6 rounded-xl border border-mist p-4" aria-label={x.newTitle}>
        <h2 className="font-display text-xl font-semibold">{x.newTitle}</h2>
        <p className="mt-1 text-sm text-ink-soft">{x.newHint}</p>
        <ActionForm action={createTemplateAction} resetOnSuccess className="mt-3 grid gap-3 text-sm md:grid-cols-2">
          <input type="hidden" name="language" value={view} />
          <label className="block">
            <span className="label mb-1 block">{x.name}</span>
            <input name="name" required maxLength={TEMPLATE_NAME_LIMIT} dir="auto" className="field" />
          </label>
          <label className="block">
            <span className="label mb-1 block">{x.type}</span>
            <select name="type" className="field" defaultValue="blog_cover">
              {TEMPLATE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {x.types[type]}
                </option>
              ))}
            </select>
          </label>
          <label className="block md:col-span-2">
            <span className="label mb-1 block">{x.samples.replace("{count}", String(MAX_SAMPLES))}</span>
            <input type="file" name="samples" multiple accept="image/jpeg,image/png,image/webp" className="max-w-full text-sm" />
          </label>
          <div className="md:col-span-2">
            <SubmitButton pendingLabel={x.designing} className="btn-primary">
              {x.design}
            </SubmitButton>
          </div>
        </ActionForm>
      </section>

      {TEMPLATE_TYPES.map((type) => {
        const list = all.filter((template) => template.type === type);
        return (
          <section key={type} className="mt-8" aria-label={x.types[type]}>
            <h2 className="font-display text-xl font-semibold">{x.types[type]}</h2>
            <p className="mt-1 text-sm text-ink-soft">{x.typeHints[type]}</p>
            {list.length === 0 ? (
              <p className="mt-2 text-sm text-ink-soft">{x.none}</p>
            ) : (
              <ul className="mt-3 space-y-4">
                {list.map((template) => (
                  <TemplateEditor
                    key={`${template.id}-${template.approved}-${JSON.stringify(template.look)}`}
                    template={{ ...template, type }}
                    language={view}
                    brand={brand}
                    t={t}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}

      <LibraryClips clips={clips.map(({ id, kind, name, duration, approved }) => ({ id, kind, name, duration, approved }))} lang={lang} t={t} />
    </>
  );
}
