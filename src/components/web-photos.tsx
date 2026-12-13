"use client";

import { useState, useTransition } from "react";
import { searchWebPhotosAction, webPhotoAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "./action-form";

/** Search the web for photos on the item's topic, then pick one to put behind the words. */
export function WebPhotos({
  itemId,
  ui,
  labels,
}: {
  itemId: string;
  ui: string;
  labels: { search: string; searching: string; note: string; use: string; working: string };
}) {
  const [urls, setUrls] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  function search() {
    setError("");
    start(async () => {
      const result = await searchWebPhotosAction(itemId);
      if ("error" in result) setError(result.error);
      else setUrls(result.urls);
    });
  }

  return (
    <div className="mt-3">
      <button type="button" className="btn btn-quiet" onClick={search} disabled={pending}>
        <span className={pending ? "pending-pulse" : undefined}>{pending ? labels.searching : labels.search}</span>
      </button>
      <p className="mt-1 text-xs text-ink-soft">{labels.note}</p>
      {error && (
        <p role="alert" className="mt-2 text-sm font-medium text-danger">
          {error}
        </p>
      )}
      {urls.length > 0 && (
        <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4">
          {urls.map((url) => (
            <ActionForm key={url} action={webPhotoAction}>
              <input type="hidden" name="itemId" value={itemId} />
              <input type="hidden" name="ui" value={ui} />
              <input type="hidden" name="url" value={url} />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" className="aspect-[9/16] w-full rounded object-cover" />
              <SubmitButton pendingLabel={labels.working} className="mt-1 w-full">
                {labels.use}
              </SubmitButton>
            </ActionForm>
          ))}
        </div>
      )}
    </div>
  );
}
