"use client";

import { useState } from "react";
import { approveDraftAction, saveDraftAction } from "@/app/actions";
import type { Strings } from "@/lib/i18n";
import { textDirection, uiLocale, type Language, type UiLanguage } from "@/lib/language";
import { ActionForm, SubmitButton } from "./action-form";

/** The post's text: edit it, then approve it. Approval waits until your edit is saved. */
export function DraftEditor({
  itemId,
  version,
  draft,
  language,
  ui,
  x,
}: {
  itemId: string;
  version: number;
  draft: string;
  /** The language the post is written in. */
  language: Language;
  ui: UiLanguage;
  x: Strings["tabs"];
}) {
  const [body, setBody] = useState(draft);
  const dirty = body.trim() !== draft.trim();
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
        <label className="label block" htmlFor="draft">
          {x.text}
        </label>
        <textarea
          id="draft"
          name="body"
          rows={12}
          dir={textDirection(language)}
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
