import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { approvePlatformDraftAction, makeDraftAction, publishDraftNowAction, scheduleDraftAction, rejectDraftAction } from "@/app/actions";
import { imageOf } from "@/lib/content";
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
                            {!entry.draft.approvedAt && <p className="mt-2 text-xs text-ink-soft">{p.draftNext}</p>}
                            <div className="mt-3 rounded-lg border border-mist bg-paper p-3" data-review>
                              <h4 className="label mb-1">{p.reviewTitle}</h4>
                              <p className="mb-2 text-xs text-ink-soft">{p.reviewIntro}</p>
                              {entry.content.title && (
                                <p className="mb-2 text-sm" dir={textDirection(view)}>
                                  <span className="font-semibold">{p.reviewTitleField}: </span>
                                  <bdi>{entry.content.title}</bdi>
                                </p>
                              )}
                              <p className="label mb-1">{p.reviewText}</p>
                              <p className="whitespace-pre-wrap text-sm" dir={textDirection(view)} data-review-text>
                                {entry.content.body}
                              </p>
                              {(entry.content.slides?.length ?? 0) > 0 && (
                                <>
                                  <p className="label mb-1 mt-3">{p.reviewSlides}</p>
                                  <div className="flex gap-2 overflow-x-auto">
                                    {entry.content.slides!.map((_, index) => (
                                      // eslint-disable-next-line @next/next/no-img-element
                                      <img key={index} src={`/api/slides/${entry.pieceId}/${index + 1}?v=${entry.version}`} alt={p.reviewSlideAlt.replace("{n}", String(index + 1))} className="h-40 w-auto rounded-md border border-mist" loading="lazy" />
                                    ))}
                                  </div>
                                </>
                              )}
                              {imageOf(entry.platform, entry.content) && (
                                <>
                                  <p className="label mb-1 mt-3">{p.reviewImage}</p>
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img src={`/api/post-image/${entry.pieceId}?v=${entry.version}`} alt={p.reviewImageAlt} className="max-h-72 w-auto rounded-md border border-mist" loading="lazy" />
                                </>
                              )}
                              {entry.draft.previewUrl && (
                                <p className="mt-3 text-sm">
                                  <a href={entry.draft.previewUrl} target="_blank" rel="noreferrer" className="text-cobalt underline underline-offset-2">
                                    {p.reviewOpenDraft.replace("{platform}", platformLabel(entry.platform, lang))}
                                  </a>
                                </p>
                              )}
                            </div>
                            {entry.draft.approvedAt ? (
                              <p role="status" data-approved className="mt-3 text-sm font-semibold text-cobalt">
                                {p.approved.replace("{time}", scheduleLabel(entry.draft.approvedAt, lang))}
                              </p>
                            ) : (
                              <ActionForm action={approvePlatformDraftAction} className="mt-3">
                                <input type="hidden" name="pieceId" value={entry.pieceId} />
                                <input type="hidden" name="version" value={entry.version} />
                                <SubmitButton pendingLabel={p.approving} className="btn-primary">
                                  {p.approve}
                                </SubmitButton>
                              </ActionForm>
                            )}
                            {entry.draft.approvedAt && entry.choice?.mode === "now" && (
                              <ActionForm action={publishDraftNowAction} className="mt-3">
                                <input type="hidden" name="pieceId" value={entry.pieceId} />
                                <input type="hidden" name="version" value={entry.version} />
                                <input type="hidden" name="ui" value={lang} />
                                <SubmitButton pendingLabel={p.publishingNow} className="btn-primary">
                                  {p.publishNow}
                                </SubmitButton>
                                <span className="ms-2 text-xs text-ink-soft">{p.publishNowHint}</span>
                              </ActionForm>
                            )}
                            {entry.draft.approvedAt && entry.choice?.mode === "schedule" && (
                              <ActionForm action={scheduleDraftAction} className="mt-3">
                                <input type="hidden" name="pieceId" value={entry.pieceId} />
                                <input type="hidden" name="version" value={entry.version} />
                                <input type="hidden" name="ui" value={lang} />
                                <SubmitButton pendingLabel={p.schedulingDraft} className="btn-primary">
                                  {p.scheduleDraft.replace("{time}", scheduleLabel(entry.choice.at!, lang))}
                                </SubmitButton>
                                <span className="ms-2 text-xs text-ink-soft">{p.scheduleDraftHint}</span>
                              </ActionForm>
                            )}
                            <ActionForm action={rejectDraftAction} className="mt-2">
                              <input type="hidden" name="pieceId" value={entry.pieceId} />
                              <input type="hidden" name="version" value={entry.version} />
                              <input type="hidden" name="ui" value={lang} />
                              <SubmitButton pendingLabel={p.rejecting} className="btn-quiet">
                                {p.reject}
                              </SubmitButton>
                              <span className="ms-2 text-xs text-ink-soft">{p.rejectHint}</span>
                            </ActionForm>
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
