"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { approveLibraryClipAction, deleteLibraryClipAction } from "@/app/actions";
import type { Strings } from "@/lib/i18n";
import type { UiLanguage } from "@/lib/language";
import type { LibraryClip } from "@/lib/library-clips";
import { ActionForm, SubmitButton } from "./action-form";

type Clip = Pick<LibraryClip, "id" | "kind" | "name" | "duration" | "approved">;

/** The intro and outro clips: upload one, approve it for use, or remove it. */
export function LibraryClips({ clips, lang, t }: { clips: Clip[]; lang: UiLanguage; t: Strings }) {
  const x = t.templates.clips;
  const router = useRouter();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"intro" | "outro">("intro");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const number = (value: number) => value.toLocaleString(lang === "fa" ? "fa-IR" : "en");

  function send(file: File) {
    if (!name.trim()) return setError(x.needName);
    setError(null);
    setProgress(0);
    const request = new XMLHttpRequest();
    request.open("POST", `/api/library-clips?kind=${kind}&name=${encodeURIComponent(name.trim())}`);
    request.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    request.upload.onprogress = (event) => event.lengthComputable && setProgress(event.loaded / event.total);
    request.onload = () => {
      let message: string | null = null;
      try {
        const body = JSON.parse(request.responseText) as { ok?: boolean; error?: string };
        if (!body.ok) message = body.error ?? x.failed;
      } catch {
        message = x.failed;
      }
      setProgress(null);
      if (message) setError(message);
      else {
        setName("");
        router.refresh();
      }
    };
    request.onerror = () => {
      setProgress(null);
      setError(x.failed);
    };
    request.send(file);
  }

  return (
    <section className="mt-8" aria-label={x.title} data-library-clips>
      <h2 className="font-display text-xl font-semibold">{x.title}</h2>
      <p className="mt-1 text-sm text-ink-soft">{x.hint}</p>
      <div className="mt-3 flex flex-wrap items-end gap-3 text-sm">
        <label className="block">
          <span className="label mb-1 block">{x.name}</span>
          <input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} dir="auto" className="field" />
        </label>
        <label className="block">
          <span className="label mb-1 block">{x.kind}</span>
          <select value={kind} onChange={(event) => setKind(event.target.value as "intro" | "outro")} className="field">
            <option value="intro">{x.intro}</option>
            <option value="outro">{x.outro}</option>
          </select>
        </label>
        <label className="btn btn-primary cursor-pointer">
          {progress === null ? x.choose : x.uploading.replace("{percent}", `${Math.round(progress * 100)}%`)}
          <input
            type="file"
            accept="video/*,.mp4,.mov,.m4v,.webm,.mkv"
            className="sr-only"
            disabled={progress !== null}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) send(file);
            }}
          />
        </label>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm font-medium text-danger">
          {error}
        </p>
      )}
      {clips.length === 0 ? (
        <p className="mt-3 text-sm text-ink-soft">{x.none}</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {clips.map((clip) => (
            <li key={clip.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-mist p-3 text-sm" data-library-clip={clip.id}>
              <p>
                <span className="me-2 rounded-full bg-cobalt/20 px-2 py-0.5 text-xs font-semibold">{clip.kind === "intro" ? x.intro : x.outro}</span>
                <bdi className="font-medium">{clip.name}</bdi>
                <span className="text-ink-soft"> · {x.seconds.replace("{seconds}", number(Math.round(clip.duration * 10) / 10))}</span>
                {clip.approved && <span className="ms-2 text-xs font-semibold text-cobalt">✓ {x.approved}</span>}
              </p>
              <div className="flex gap-2">
                <ActionForm action={approveLibraryClipAction}>
                  <input type="hidden" name="clipId" value={clip.id} />
                  <input type="hidden" name="approved" value={clip.approved ? "no" : "yes"} />
                  <SubmitButton pendingLabel={x.working} className={clip.approved ? undefined : "btn-primary"}>
                    {clip.approved ? x.unapprove : x.approve}
                  </SubmitButton>
                </ActionForm>
                <ActionForm action={deleteLibraryClipAction}>
                  <input type="hidden" name="clipId" value={clip.id} />
                  <SubmitButton pendingLabel={x.working}>{x.remove}</SubmitButton>
                </ActionForm>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
