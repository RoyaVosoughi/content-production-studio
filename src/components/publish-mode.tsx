"use client";

import { useState } from "react";
import { chooseModeAction } from "@/app/actions";
import type { Strings } from "@/lib/i18n";
import { ActionForm, SubmitButton } from "./action-form";

/** Publish step 1 for one post: now or at a time, and for a Reel, followers or Trial. */
export function PublishMode({
  pieceId,
  version,
  isReel,
  initialMode,
  initialAudience,
  timeValue,
  t,
}: {
  pieceId: string;
  version: number;
  isReel: boolean;
  initialMode: "now" | "schedule";
  initialAudience: "followers" | "trial";
  /** The date-and-time box's starting value, in this computer's local time. */
  timeValue: string;
  t: Strings;
}) {
  const p = t.publishQueue;
  const [mode, setMode] = useState(initialMode);
  const [audience, setAudience] = useState(initialAudience);
  return (
    <ActionForm action={chooseModeAction} className="space-y-3">
      <input type="hidden" name="pieceId" value={pieceId} />
      <input type="hidden" name="version" value={version} />
      <fieldset className="space-y-2">
        <legend className="label mb-1">{p.modeTitle}</legend>
        {(
          [
            ["now", p.now, p.nowHint],
            ["schedule", p.later, p.laterHint],
          ] as const
        ).map(([value, label, hint]) => (
          <label key={value} className="flex items-start gap-2">
            <input type="radio" name="mode" value={value} checked={mode === value} onChange={() => setMode(value)} className="mt-1" />
            <span>
              <span className="font-medium">{label}</span> <span className="text-sm text-ink-soft">{hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {mode === "schedule" && (
        <label className="block">
          <span className="label mb-1 block">{p.time}</span>
          <input type="datetime-local" name="at" required dir="ltr" defaultValue={timeValue} className="field w-auto" />
          <span className="mt-1 block text-xs text-ink-soft">{p.suggested}</span>
        </label>
      )}
      {isReel && (
        <fieldset className="space-y-2">
          <legend className="label mb-1">{p.audience}</legend>
          {(
            [
              ["followers", p.followers],
              ["trial", p.trial],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="flex items-start gap-2">
              <input type="radio" name="audience" value={value} checked={audience === value} onChange={() => setAudience(value)} className="mt-1" />
              <span>{label}</span>
            </label>
          ))}
          {audience === "trial" && <p className="text-xs text-ink-soft">{p.trialHint}</p>}
        </fieldset>
      )}
      <SubmitButton pendingLabel={p.saving} className="btn-primary">
        {p.save}
      </SubmitButton>
    </ActionForm>
  );
}
