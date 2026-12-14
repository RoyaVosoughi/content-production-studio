import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { makeDraftAction } from "@/app/actions";
import { PublishMode } from "@/components/publish-mode";
import { textDirection } from "@/lib/language";
import { isVideoPlatform, platformLabel } from "@/lib/platforms";
import { isGoal } from "@/lib/pipeline-steps";
import { publishQueue, TRIAL_PLATFORMS, type QueueEntry } from "@/lib/publish-queue";
import { localTimeValue } from "@/lib/schedule";
import { scheduleLabel } from "@/lib/schedule-time";
import { readyPage } from "@/lib/view";

export const dynamic = "force-dynamic";

/**
 * The Publish stage, step 1. Every post sent from a tab waits here, and you choose how it goes
 * out. Nothing is sent from this page.
 */
export default async function PublishPage({ params }: { params: Promise<{ lang: string }> }) {
  const { lang: param } = await params;
  const { ui: lang, t, db, view } = await readyPage(param);
  const p = t.publishQueue;
  const queue = await publishQueue(db, view, lang === "fa" ? 6 : 1);

  const stateNote = (entry: QueueEntry) => {
    if (entry.state === "scheduled") return p.stateScheduled.replace("{time}", scheduleLabel(entry.scheduledAt ?? entry.suggestedAt, lang));
    if (entry.state === "sending") return p.stateSending;
    if (entry.state === "failed") return p.stateFailed;
    if (entry.state === "unknown") return p.stateUnknown;
    return null;
  };

  return (
    <>
      <h1 className="font-display text-4xl font-semibold leading-tight md:text-5xl">{p.title}</h1>
      <p className="mt-3 max-w-2xl text-ink-soft">{p.intro}</p>

      {queue.length === 0 ? (
        <p className="mt-8 text-ink-soft">
          {p.empty}{" "}
          <Link href={`/${lang}`} className="text-cobalt underline underline-offset-2">
            {p.emptyLink}
          </Link>
        </p>
      ) : (
        <ul className="mt-8 space-y-4" data-publish-queue>
          {queue.map((entry) => {
            const note = stateNote(entry);
            const locked = entry.state === "sending" || entry.state === "unknown" || entry.state === "scheduled";
            const byHand = isVideoPlatform(entry.platform);
            const chosen = entry.choice;
            return (
              <li key={entry.pieceId} className="rounded-xl border border-mist p-4 md:p-5" data-piece={entry.pieceId}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold">{platformLabel(entry.platform, lang)}</span>
                      <span className="rounded-full bg-mist px-2 py-0.5 text-xs font-semibold text-ink-soft">
                        {entry.goal && isGoal(entry.goal) ? t.tabs.goals[entry.goal] : p.noGoal}
                      </span>
                    </p>
                    <Link href={`/${lang}/ideas/${entry.ideaId}/content#post-${entry.platform}`} className="mt-1 block text-lg font-medium hover:text-cobalt" dir={textDirection(view)}>
                      <bdi>{entry.title}</bdi>
                    </Link>
                  </div>
                  <Link href={`/${lang}/ideas/${entry.ideaId}/content#post-${entry.platform}`} className="btn btn-quiet">
                    {p.open}
                  </Link>
                </div>

                {note && (
                  <p role="status" className="mt-3 rounded-lg bg-canvas p-3 text-sm font-medium">
                    {note}
                    {entry.error && <span className="mt-1 block font-normal">{entry.error}</span>}
                  </p>
                )}

                {entry.state === "scheduled" && (
                  <p className="mt-3 text-sm text-ink-soft">
                    {p.scheduledElsewhere}{" "}
                    <Link href={`/${lang}/calendar`} className="text-cobalt underline underline-offset-2">
                      {t.navCalendar}
                    </Link>
                  </p>
                )}

                {!locked && (
                  <div className="mt-4">
                    {chosen && (
                      <p data-chosen className="mb-3 text-sm font-semibold text-cobalt">
                        {chosen.mode === "now" ? p.chosenNow : p.chosenAt.replace("{time}", scheduleLabel(chosen.at!, lang))}
                        {chosen.audience === "trial" && ` · ${p.trialShort}`}
                      </p>
                    )}
                    <details open={!chosen ? true : undefined}>
                      <summary className="cursor-pointer text-sm font-medium text-cobalt">{chosen ? p.change : p.notChosen}</summary>
                      <div className="mt-3">
                        <PublishMode
                          pieceId={entry.pieceId}
                          version={entry.version}
                          isReel={TRIAL_PLATFORMS.includes(entry.platform)}
                          initialMode={chosen?.mode ?? "now"}
                          initialAudience={chosen?.audience ?? "followers"}
                          timeValue={localTimeValue(chosen?.at ?? entry.suggestedAt)}
                          t={t}
                        />
                      </div>
                    </details>
                    {chosen && byHand && <p className="mt-4 text-sm text-ink-soft">{p.byHand}</p>}
                    {chosen && !byHand && (
                      <section className="mt-4 rounded-lg bg-canvas p-3" data-draft={entry.draft?.status ?? "none"}>
                        <h3 className="label mb-2">{p.draftTitle}</h3>
                        {entry.draft?.status === "ready" && (
                          <>
                            <p className="text-sm font-medium">
                              {(entry.draft.kind === "platform" ? p.draftPlatform : p.draftStudio).replace("{platform}", platformLabel(entry.platform, lang))}
                            </p>
                            {entry.draft.expiresAt && <p className="mt-1 text-xs text-ink-soft">{p.draftExpires.replace("{time}", scheduleLabel(entry.draft.expiresAt, lang))}</p>}
                            <p className="mt-2 text-xs text-ink-soft">{p.draftNext}</p>
                          </>
                        )}
                        {entry.draft?.status === "failed" && (
                          <p role="alert" className="text-sm">
                            <span className="font-semibold text-danger">{p.draftFailed}</span> {entry.draft.error}
                          </p>
                        )}
                        <ActionForm action={makeDraftAction} className="mt-2">
                          <input type="hidden" name="pieceId" value={entry.pieceId} />
                          <input type="hidden" name="version" value={entry.version} />
                          <SubmitButton pendingLabel={p.makingDraft} className={entry.draft?.status === "ready" ? "btn-quiet" : "btn-primary"}>
                            {entry.draft ? p.makeDraftAgain : p.makeDraft}
                          </SubmitButton>
                        </ActionForm>
                      </section>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
