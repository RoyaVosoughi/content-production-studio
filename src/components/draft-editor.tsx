"use client";

import { useState } from "react";
import { approveDraftAction, saveDraftAction } from "@/app/actions";
import type { ArticleMeta } from "@/lib/db/schema";
import type { Strings } from "@/lib/i18n";
import { textDirection, uiLocale, type Language, type UiLanguage } from "@/lib/language";
import { ActionForm, SubmitButton } from "./action-form";
import { Markdown } from "./markdown";

/** The post's text, with a blog article's title, summary and address: edit it, then approve it. Approval waits until your edit is saved. */
export function DraftEditor({
  itemId,
  version,
  draft,
  meta,
  language,
  ui,
  t,
}: {
  itemId: string;
  version: number;
  draft: string;
  /** Blog articles only. */
  meta: ArticleMeta | null;
  /** The language the post is written in. */
  language: Language;
  ui: UiLanguage;
  t: Strings;
}) {
  const x = t.tabs;
  const [body, setBody] = useState(draft);
  const [title, setTitle] = useState(meta?.title ?? "");
  const [excerpt, setExcerpt] = useState(meta?.excerpt ?? "");
  const [slug, setSlug] = useState(meta?.slug ?? "");
  const dir = textDirection(language);
  const dirty =
    body.trim() !== draft.trim() ||
    (meta !== null && (title.trim() !== meta.title || excerpt.trim() !== meta.excerpt || slug.trim() !== meta.slug));
  const hidden = (
    <>
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="version" value={version} />
    </>
  );
  return (
    <>
      <ActionForm action={saveDraftAction}>
        {hidden}
        {meta && (
          <div className="mb-3 space-y-3">
            <label className="block">
              <span className="label block">{t.postTitle}</span>
              <input name="title" dir={dir} maxLength={200} className="field mt-1" value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="block">
              <span className="label block">{t.postExcerpt}</span>
              <textarea name="excerpt" rows={2} dir={dir} maxLength={400} className="field mt-1" value={excerpt} onChange={(event) => setExcerpt(event.target.value)} />
            </label>
            <label className="block">
              <span className="label block">{t.postSlug}</span>
              <input name="slug" dir="ltr" maxLength={120} className="field mt-1" value={slug} onChange={(event) => setSlug(event.target.value)} />
            </label>
          </div>
        )}
        <label className="label block" htmlFor="draft">
          {meta ? t.articleBody : x.text}
        </label>
        <textarea
          id="draft"
          name="body"
          rows={meta ? 20 : 12}
          dir={dir}
          className="field mt-1"
          value={body}
          onChange={(event) => setBody(event.target.value)}
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-ink-soft">{x.characters.replace("{count}", body.length.toLocaleString(uiLocale(ui)))}</span>
          <SubmitButton pendingLabel={x.saving} disabled={!dirty}>
            {x.saveText}
          </SubmitButton>
        </div>
      </ActionForm>
      {meta && (
        <details className="mt-3">
          <summary className="cursor-pointer text-ink-soft">{x.preview}</summary>
          <article dir={dir} className="mt-3 rounded-lg border border-mist p-4">
            <h3 className="mb-3 font-display text-2xl font-semibold leading-snug">{title}</h3>
            <Markdown source={body} className="!text-base" />
          </article>
        </details>
      )}
      <ActionForm action={approveDraftAction} className="mt-3">
        {hidden}
        <SubmitButton pendingLabel={x.saving} className="btn-primary" disabled={dirty}>
          {x.approveText}
        </SubmitButton>
        {dirty && <p className="mt-1 text-xs text-ink-soft">{x.unsavedFirst}</p>}
      </ActionForm>
    </>
  );
}
