"use client";

import { useState } from "react";
import {
  approveTemplateAction,
  deleteTemplateAction,
  reviseTemplateAction,
  saveTemplateAction,
} from "@/app/actions";
import type { Strings } from "@/lib/i18n";
import type { Language } from "@/lib/language";
import type { SlideBrand } from "@/lib/slides";
import { cleanLook, LOOK_OPTIONS, PREVIEW_IMAGE, type TemplateLook, type TemplateType } from "@/lib/templates";
import { ActionForm, SubmitButton } from "./action-form";
import { ImageFrame } from "./post-image-editor";

type Shown = { id: string; name: string; type: TemplateType; look: TemplateLook; samples: string[]; approved: boolean };

/**
 * One template in the library: its preview at the real shape, your sample pictures beside it, the choices
 * that make the look, feedback for the designer, and approval. Nothing is used until it is approved.
 */
export function TemplateEditor({ template, language, brand, t }: { template: Shown; language: Language; brand: SlideBrand; t: Strings }) {
  const x = t.templates;
  const [look, setLook] = useState(template.look);
  const clean = cleanLook(look);
  const changed = JSON.stringify(clean) !== JSON.stringify(template.look);
  const hidden = <input type="hidden" name="templateId" value={template.id} />;
  const change = <K extends keyof TemplateLook>(key: K, value: TemplateLook[K]) => setLook((current) => ({ ...current, [key]: value }));

  return (
    <li className="rounded-xl border border-mist bg-paper p-4" data-template={template.id} data-approved={template.approved}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-lg font-semibold">{template.name}</h3>
        <span className={`label ${template.approved ? "text-cobalt" : "text-amber-deep"}`}>{template.approved ? x.approved : x.draft}</span>
      </div>
      <div className="mt-3 grid gap-4 md:grid-cols-[minmax(0,16rem)_1fr]">
        <div className="space-y-2">
          <ImageFrame image={PREVIEW_IMAGE(template.type, clean, x.sampleHeading, x.sampleText)} language={language} brand={brand} title={x.preview} />
          {template.samples.length > 0 && (
            <div>
              <p className="label">{x.yourSamples}</p>
              <div className="mt-1 flex flex-wrap gap-1">
                {template.samples.map((name) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={name} src={`/api/media/${name}`} alt="" className="h-14 w-14 rounded border border-mist object-cover" />
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-2">
            {(Object.keys(LOOK_OPTIONS) as (keyof TemplateLook)[]).map((key) => (
              <label key={key} className="block">
                <span className="label mb-1 block">{x.parts[key]}</span>
                <select
                  className="field"
                  value={look[key]}
                  onChange={(event) => change(key, event.target.value as never)}
                >
                  {LOOK_OPTIONS[key].map((option) => (
                    <option key={option} value={option}>
                      {x.options[key][option as keyof (typeof x.options)[typeof key]]}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          <ActionForm action={saveTemplateAction}>
            {hidden}
            <input type="hidden" name="look" value={JSON.stringify(clean)} />
            <SubmitButton pendingLabel={x.saving} disabled={!changed}>
              {x.saveChoices}
            </SubmitButton>
            {changed && <span className="ms-2 text-xs text-amber-deep">{x.unsaved}</span>}
          </ActionForm>

          <ActionForm action={reviseTemplateAction} resetOnSuccess>
            {hidden}
            <input type="hidden" name="language" value={language} />
            <label className="label block" htmlFor={`request-${template.id}`}>
              {x.feedback}
            </label>
            <textarea id={`request-${template.id}`} name="request" rows={2} maxLength={2000} dir="auto" className="field mt-1" placeholder={x.feedbackPlaceholder} />
            <div className="mt-2">
              <SubmitButton pendingLabel={x.working}>{x.redesign}</SubmitButton>
            </div>
          </ActionForm>

          <div className="flex flex-wrap gap-2">
            {!template.approved && (
              <ActionForm action={approveTemplateAction}>
                {hidden}
                <SubmitButton pendingLabel={x.saving} className="btn-primary" disabled={changed}>
                  {x.approve}
                </SubmitButton>
              </ActionForm>
            )}
            <ActionForm action={deleteTemplateAction}>
              {hidden}
              <SubmitButton pendingLabel={x.deleting}>{x.delete}</SubmitButton>
            </ActionForm>
          </div>
          {!template.approved && changed && <p className="text-xs text-ink-soft">{x.saveFirst}</p>}
        </div>
      </div>
    </li>
  );
}
