"use client";

import type { VideoCover } from "@/lib/db/schema";
import type { Strings } from "@/lib/i18n";
import { redrawCoverAction, saveCoverLogoAction, writeFromVideoAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "./action-form";

/**
 * After the edit: the cover, the caption and the hashtags written from what was said in the video,
 * and the cover drawn on your photo or the video's best frame. Shown on vertical videos only.
 */
export function VideoCoverPanel({
  cover,
  hidden,
  locked,
  dir,
  t,
}: {
  cover: VideoCover | undefined;
  hidden: React.ReactNode;
  /** Why it can't be used yet (no edit, or unsaved changes), or null. */
  locked: string | null;
  dir: "ltr" | "rtl";
  t: Strings;
}) {
  const c = t.videoCover;
  if (locked) {
    return (
      <section className="rounded-xl border border-mist p-4" data-video-cover>
        <h3 className="font-semibold">{c.title}</h3>
        <p className="mt-1 text-sm text-ink-soft">{locked}</p>
      </section>
    );
  }
  if (!cover) {
    return (
      <section className="rounded-xl border border-mist p-4" data-video-cover>
        <h3 className="font-semibold">{c.title}</h3>
        <p className="mt-1 text-sm text-ink-soft">{c.hint}</p>
        <ActionForm action={writeFromVideoAction} className="mt-3 space-y-3">
          {hidden}
          <label className="block text-sm">
            <span className="label mb-1 block">{c.photo}</span>
            <input type="file" name="photo" accept="image/jpeg,image/png,image/webp" className="max-w-full text-sm" />
            <span className="mt-1 block text-xs text-ink-soft">{c.photoHint}</span>
          </label>
          <OfficeBox on t={t} />
          <SubmitButton pendingLabel={c.writing} className="btn-primary">
            {c.write}
          </SubmitButton>
        </ActionForm>
        <LogoForm hidden={hidden} t={t} />
      </section>
    );
  }
  const current = cover.title.lines.join("\n");
  return (
    <section className="space-y-4 rounded-xl border border-mist p-4" data-video-cover>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold">{c.title}</h3>
        <a href={`/api/media/${cover.file}`} download className="btn btn-quiet text-sm">
          {c.download}
        </a>
      </div>
      <div className="grid gap-4 sm:grid-cols-[180px_minmax(0,1fr)]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/api/media/${cover.file}`} alt={c.title} className="w-[180px] rounded-lg border border-mist" data-cover-image />
        <div className="min-w-0 space-y-3">
          <p className="text-xs text-ink-soft">
            {cover.photo ? c.onPhoto : c.onFrame}
            {cover.office ? ` ${c.inOffice}` : ""}
          </p>
          <ActionForm action={redrawCoverAction} className="space-y-2">
            {hidden}
            <span className="label block">{c.choose}</span>
            {cover.titles.map((title, index) => {
              const used = title.lines.join("\n") === current;
              return (
                <div key={index} className={`rounded-lg p-2 text-sm ${used ? "bg-paper" : "bg-canvas"}`}>
                  <p dir={dir} className="whitespace-pre-line font-semibold">
                    {title.lines.join("\n")}
                  </p>
                  {title.highlight && (
                    <p dir={dir} className="text-xs text-ink-soft">
                      {c.highlight}: {title.highlight}
                    </p>
                  )}
                  {title.why && (
                    <p dir={dir} className="text-xs text-ink-soft">
                      {title.why}
                    </p>
                  )}
                  {used ? (
                    <span className="label">{c.inUse}</span>
                  ) : (
                    <SubmitButton name="mode" value={`title-${index}`} pendingLabel={c.drawing}>
                      {c.useTitle}
                    </SubmitButton>
                  )}
                </div>
              );
            })}
          </ActionForm>
        </div>
      </div>

      <details className="rounded-lg bg-canvas p-3 text-sm">
        <summary className="cursor-pointer font-semibold">{c.own}</summary>
        <ActionForm action={redrawCoverAction} className="mt-2 space-y-2">
          {hidden}
          <textarea name="lines" rows={4} dir={dir} className="field" defaultValue={current} aria-label={c.lines} />
          <span className="block text-xs text-ink-soft">{c.linesHint}</span>
          <input name="highlight" dir={dir} className="field" defaultValue={cover.title.highlight} aria-label={c.highlight} placeholder={c.highlight} />
          <SubmitButton name="mode" value="own" pendingLabel={c.drawing}>
            {c.drawOwn}
          </SubmitButton>
        </ActionForm>
      </details>

      <ActionForm action={redrawCoverAction} className="flex flex-wrap items-end gap-2 text-sm">
        {hidden}
        <label className="block">
          <span className="label mb-1 block">{c.photo}</span>
          <input type="file" name="photo" accept="image/jpeg,image/png,image/webp" className="max-w-full text-sm" />
        </label>
        <SubmitButton name="mode" value="photo" pendingLabel={c.drawing}>
          {c.usePhoto}
        </SubmitButton>
        {cover.photo && (
          <SubmitButton name="mode" value="frame" pendingLabel={c.drawing}>
            {c.useFrame}
          </SubmitButton>
        )}
        <SubmitButton name="mode" value={cover.office ? "office-off" : "office-on"} pendingLabel={c.drawing}>
          {cover.office ? c.officeOff : c.officeOn}
        </SubmitButton>
      </ActionForm>
      <p className="text-xs text-ink-soft">{c.officeHint}</p>

      <LogoForm hidden={hidden} t={t} />

      <ActionForm action={writeFromVideoAction} className="space-y-2 text-sm">
        {hidden}
        <label className="block">
          <span className="label mb-1 block">{c.again}</span>
          <input name="request" dir="auto" className="field" placeholder={c.againHint} />
        </label>
        <OfficeBox on={cover.office ?? false} t={t} />
        <SubmitButton pendingLabel={c.writing}>{c.writeAgain}</SubmitButton>
        <p className="text-xs text-ink-soft">{c.replaces}</p>
      </ActionForm>
    </section>
  );
}

/** Whether the picture model puts you in your office before the title is drawn. */
function OfficeBox({ on, t }: { on: boolean; t: Strings }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" name="office" defaultChecked={on} className="mt-1" />
      <span>
        {t.videoCover.office}
        <span className="block text-xs text-ink-soft">{t.videoCover.officeHint}</span>
      </span>
    </label>
  );
}

/** Your logo, drawn at the top left of every cover. */
function LogoForm({ hidden, t }: { hidden: React.ReactNode; t: Strings }) {
  const c = t.videoCover;
  return (
    <ActionForm action={saveCoverLogoAction} className="flex flex-wrap items-end gap-2 text-sm">
      {hidden}
      <label className="block">
        <span className="label mb-1 block">{c.logo}</span>
        <input type="file" name="logo" accept="image/png,image/webp,image/jpeg" className="max-w-full text-sm" />
        <span className="mt-1 block text-xs text-ink-soft">{c.logoHint}</span>
      </label>
      <SubmitButton pendingLabel={c.drawing}>{c.saveLogo}</SubmitButton>
    </ActionForm>
  );
}
