"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { retryFootageAction } from "@/app/actions";
import type { Strings } from "@/lib/i18n";
import type { UiLanguage } from "@/lib/language";
import type { ReelClip } from "@/lib/reels";
import { formatTime } from "@/lib/video/edit";
import { ActionForm, SubmitButton } from "./action-form";

const percent = (value: number | null, language: UiLanguage) => {
  const amount = Math.round((value ?? 0) * 100);
  return language === "fa" ? `${amount.toLocaleString("fa-IR")}٪` : `${amount}%`;
};

/**
 * The clip step of an existing video: upload it here, and watch it being read while you go on.
 * It is the same upload the post's video editor uses, kept on the Reels item until the post is made.
 */
export function ReelClipUpload({ itemId, clip, language, t }: { itemId: string; clip: ReelClip | null; language: UiLanguage; t: Strings }) {
  const router = useRouter();
  const [upload, setUpload] = useState<{ progress: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = clip?.status === "processing" && !clip.stopped;

  // The page is reloaded every two seconds while the clip is read, so the next button shows when it is ready.
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(timer);
  }, [busy, router]);

  function send(file: File) {
    setError(null);
    setUpload({ progress: 0 });
    const request = new XMLHttpRequest();
    request.open("POST", `/api/footage?itemId=${itemId}`);
    request.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    request.upload.onprogress = (event) => event.lengthComputable && setUpload({ progress: event.loaded / event.total });
    request.onload = () => {
      let message: string | null = null;
      try {
        const body = JSON.parse(request.responseText) as { ok?: boolean; error?: string };
        if (!body.ok) message = body.error ?? t.uploadFailed;
      } catch {
        message = t.uploadFailed;
      }
      setUpload(null);
      if (message) setError(message);
      else router.refresh();
    };
    request.onerror = () => {
      setUpload(null);
      setError(t.uploadFailed);
    };
    request.send(file);
  }

  const stage = busy
    ? ({
        reading: t.clipReading,
        audio: t.clipAudio,
        model: t.clipModel.replace("{percent}", percent(clip.progress, language)),
        transcribing: t.clipTranscribing.replace("{percent}", percent(clip.progress, language)),
      }[clip.stage ?? "reading"] ?? t.clipReading)
    : null;

  const picker = (
    <input
      type="file"
      accept="video/*,.mp4,.mov,.m4v,.webm,.mkv"
      className="sr-only"
      name="clip"
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) send(file);
      }}
    />
  );

  return (
    <div className="space-y-3" data-clip>
      {upload ? (
        <div role="status" className="space-y-1 text-sm font-medium">
          <p>{t.uploadingClip.replace("{percent}", percent(upload.progress, language))}</p>
          <div className="h-2 overflow-hidden rounded bg-mist">
            <div className="h-full bg-cobalt" style={{ width: `${Math.round(upload.progress * 100)}%` }} />
          </div>
        </div>
      ) : clip ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-canvas p-3">
          <p>
            <bdi className="font-medium">{clip.originalName}</bdi>
            {clip.duration ? <span className="text-ink-soft" dir="ltr"> · {formatTime(clip.duration)}</span> : null}
          </p>
          <label className="cursor-pointer text-sm font-medium text-cobalt hover:underline">
            {t.replaceClip}
            {picker}
          </label>
        </div>
      ) : (
        <label className="flex cursor-pointer flex-col items-center gap-1 rounded-xl border-2 border-dashed border-cobalt/60 p-6 text-center hover:bg-cobalt/10">
          <span className="btn btn-primary pointer-events-none">{t.chooseClip}</span>
          <span className="mt-2 text-sm text-ink-soft">{t.videoSteps.uploadHint}</span>
          {picker}
        </label>
      )}
      {stage && (
        <p role="status" className="pending-pulse text-sm font-medium text-cobalt">
          {stage}
        </p>
      )}
      {clip && (clip.status === "failed" || clip.stopped) && (
        <div role="alert" className="space-y-2 rounded-lg border-s-4 border-danger bg-canvas p-3">
          <p className="font-semibold text-danger">{clip.stopped ? t.clipStopped : t.clipFailed}</p>
          {clip.error && !clip.stopped && <p>{clip.error}</p>}
          <ActionForm action={retryFootageAction}>
            <input type="hidden" name="footageId" value={clip.id} />
            <SubmitButton pendingLabel={t.tryingAgain}>{t.tryAgain}</SubmitButton>
          </ActionForm>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
