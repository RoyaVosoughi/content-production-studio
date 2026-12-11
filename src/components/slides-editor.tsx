"use client";

import { useState } from "react";
import { approveSlidesAction, saveSlidesAction } from "@/app/actions";
import type { Slide } from "@/lib/db/schema";
import type { Strings } from "@/lib/i18n";
import { textDirection, uiLocale, type Language, type UiLanguage } from "@/lib/language";
import { SLIDE_LIMITS } from "@/lib/platforms";
import { ActionForm, SubmitButton } from "./action-form";

/** The carousel's slide texts: edit, add or remove slides, then approve. Approval waits until your edit is saved. */
export function SlidesEditor({
  itemId,
  version,
  slides,
  language,
  ui,
  t,
}: {
  itemId: string;
  version: number;
  slides: Slide[];
  /** The language the carousel is written in. */
  language: Language;
  ui: UiLanguage;
  t: Strings;
}) {
  const x = t.tabs;
  const c = x.carousel;
  const [rows, setRows] = useState(slides);
  const dir = textDirection(language);
  const dirty = JSON.stringify(rows) !== JSON.stringify(slides);
  const change = (index: number, field: "title" | "text", value: string) =>
    setRows((all) => all.map((slide, at) => (at === index ? { ...slide, [field]: value } : slide)));
  const hidden = (
    <>
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="version" value={version} />
    </>
  );
  return (
    <>
      <ActionForm action={saveSlidesAction}>
        {hidden}
        <p className="mb-3 text-ink-soft">{c.slidesHint}</p>
        <ol className="space-y-3">
          {rows.map((slide, index) => (
            <li key={index} className="rounded-lg border border-mist p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="label">{c.slide.replace("{n}", (index + 1).toLocaleString(uiLocale(ui)))}</span>
                {rows.length > SLIDE_LIMITS.min && (
                  <button type="button" className="text-xs text-ink-soft underline underline-offset-2 hover:text-cobalt" onClick={() => setRows((all) => all.filter((_, at) => at !== index))}>
                    {c.removeSlide}
                  </button>
                )}
              </div>
              <input type="hidden" name="photo" value={slide.photo ?? ""} />
              <label className="mt-2 block">
                <span className="sr-only">{c.slideTitle}</span>
                <input
                  name="title"
                  dir={dir}
                  maxLength={SLIDE_LIMITS.title}
                  className="field"
                  placeholder={c.slideTitle}
                  value={slide.title}
                  onChange={(event) => change(index, "title", event.target.value)}
                />
              </label>
              <label className="mt-2 block">
                <span className="sr-only">{c.slideText}</span>
                <textarea
                  name="text"
                  rows={3}
                  dir={dir}
                  maxLength={SLIDE_LIMITS.text}
                  className="field"
                  placeholder={c.slideText}
                  value={slide.text}
                  onChange={(event) => change(index, "text", event.target.value)}
                />
              </label>
            </li>
          ))}
        </ol>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-ink-soft">{c.slidesCount.replace("{count}", rows.length.toLocaleString(uiLocale(ui)))}</span>
          <div className="flex flex-wrap gap-2">
            {rows.length < SLIDE_LIMITS.max && (
              <button type="button" className="btn-quiet" onClick={() => setRows((all) => [...all, { title: "", text: "" }])}>
                {c.addSlide}
              </button>
            )}
            <SubmitButton pendingLabel={x.saving} disabled={!dirty}>
              {x.saveText}
            </SubmitButton>
          </div>
        </div>
      </ActionForm>
      <ActionForm action={approveSlidesAction} className="mt-3">
        {hidden}
        <SubmitButton pendingLabel={x.saving} className="btn-primary" disabled={dirty}>
          {c.approveSlides}
        </SubmitButton>
        {dirty && <p className="mt-1 text-xs text-ink-soft">{x.unsavedFirst}</p>}
      </ActionForm>
    </>
  );
}
