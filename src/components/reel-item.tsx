import Link from "next/link";
import type { ReactNode } from "react";
import {
  answerAngleAction,
  approveReelCaptionAction,
  approveScriptAction,
  chooseBranchAction,
  chooseGoalAction,
  chooseHookAction,
  chooseReelTitleAction,
  discardItemAction,
  makeReelCoverAction,
  reelHooksAction,
  approveStoryboardAction,
  chooseReelFlashbackAction,
  makeShotPictureAction,
  chooseReelPartAction,
  findReelFlashbacksAction,
  findReelPartsAction,
  reelTitlesAction,
  saveReelBriefAction,
  reopenStepAction,
  saveReelCaptionAction,
  saveReelHashtagsAction,
  saveScriptAction,
  sendItemAction,
  sourceTextAction,
  undoScriptAction,
  writeReelCaptionAction,
  writeScriptAction,
} from "@/app/actions";
import { hashtagLine } from "@/lib/carousel";
import type { studioItems } from "@/lib/db/schema";
import { hookLimit } from "@/lib/hooks";
import type { Strings } from "@/lib/i18n";
import { textDirection, uiLocale, type UiLanguage } from "@/lib/language";
import { GOALS, REEL_STEPS, reelStep, type ReelStep } from "@/lib/pipeline-steps";
import { INSTAGRAM_HASHTAG_LIMIT } from "@/lib/platforms";
import { BRIEF_LIMIT, partSeconds, reelOf, SCRIPT_LIMITS, type ReelClip } from "@/lib/reels";
import { slideBrand } from "@/lib/slides";
import type { Template } from "@/lib/template-library";
import { formatTime, MOMENTS_MIN_CLIP } from "@/lib/video/edit";
import { ActionForm, SubmitButton } from "./action-form";
import { ImageFrame } from "./post-image-editor";
import { ReelClipUpload } from "./reel-clip";

type Item = typeof studioItems.$inferSelect;

/** The steps that can be opened again once answered. The others follow from these. */
const REOPENABLE: ReelStep[] = ["topic", "angle", "branch", "hook", "clip", "part", "flashback", "script", "caption", "hashtags", "titles", "cover", "brief", "storyboard"];
/** Empty rows at the end of the script, for parts you want to add. */
const SPARE_PARTS = 2;

/** One reel's steps, in order: what is answered, the step waiting for you, and what comes after. */
export function ReelItem({
  item,
  lang,
  t,
  library,
  profile,
  ideaId,
  clip,
  openers,
}: {
  /** Approved library clips to open or close with. */
  openers: { id: string; kind: "intro" | "outro"; name: string }[];
  /** The clip uploaded for an existing video, and how reading it is going. */
  clip: ReelClip | null;
  item: Item;
  lang: UiLanguage;
  t: Strings;
  /** Approved templates of the Reels cover kind. */
  library: Template[];
  profile: Parameters<typeof slideBrand>[0];
  ideaId: string | null;
}) {
  const x = t.tabs;
  const r = x.reel;
  const names = { ...x.steps, ...x.reelSteps };
  const data = reelOf(item);
  const step = reelStep(item);
  const at = step === "done" ? REEL_STEPS.length : REEL_STEPS.indexOf(step);
  const dir = textDirection(item.language);
  const language = item.language as "en" | "fa";
  const number = (value: number) => value.toLocaleString(uiLocale(lang));
  const hidden = <input type="hidden" name="itemId" value={item.id} />;
  const script = data.script ?? [];
  // Where a part starts and ends in the clip, as minutes and seconds.
  const timeAt = (phrase: number) => formatTime(clip?.starts[phrase] ?? 0);
  const timeEnd = (phrase: number) => formatTime(clip?.starts[phrase + 1] ?? clip?.duration ?? 0);
  // The brand's colours for the cover picture.
  const brand = slideBrand(profile);
  const cover = data.cover && (
    <div className="max-w-[14rem]">
      <ImageFrame image={data.cover} language={language} brand={brand} title={data.cover.heading} />
    </div>
  );

  /** A feedback box that asks the writer for a change. */
  const feedback = (action: typeof writeScriptAction, label: string, required = true) => (
    <ActionForm action={action} resetOnSuccess className="mt-4 border-t border-mist pt-3">
      {hidden}
      <label className="label block" htmlFor={`request-${label}`}>
        {label}
      </label>
      <textarea id={`request-${label}`} name="request" rows={2} maxLength={2000} dir="auto" required={required} className="field mt-1" placeholder={x.feedbackPlaceholder} />
      <div className="mt-2">
        <SubmitButton pendingLabel={x.writing}>{x.rewrite}</SubmitButton>
      </div>
    </ActionForm>
  );

  const answered: Record<ReelStep, ReactNode> = {
    topic: (
      <p>
        <span className="rounded-full bg-cobalt/20 px-2 py-0.5 text-xs font-semibold">{item.goal && x.goals[item.goal as keyof typeof x.goals]}</span>
      </p>
    ),
    fetch: <p className="text-ink-soft">{item.article ? x.readDone.replace("{count}", number(item.article.length)) : x.noLink}</p>,
    angle: item.angle ? <p dir={dir}>{item.angle}</p> : <p className="text-ink-soft">{x.noViewGiven}</p>,
    branch: <p className="text-ink-soft">{data.branch === "new" ? r.branchNewDone : r.branchExistingDone}</p>,
    hook: <p dir={dir}>{data.hook}</p>,
    clip: <p className="text-ink-soft">{r.clipDone.replace("{name}", clip?.originalName ?? "")}</p>,
    part: <p className="text-ink-soft">{data.part ? r.partNow.replace("{from}", timeAt(data.part.from)).replace("{to}", timeEnd(data.part.to)) : r.partNowAll}</p>,
    flashback: <p className="text-ink-soft">{data.flashback ? r.flashbackNow.replace("{from}", timeAt(data.flashback.from)).replace("{to}", timeEnd(data.flashback.to)) : r.flashbackNone}</p>,
    script: <p className="text-ink-soft">{r.partsCount.replace("{count}", number(script.length))}</p>,
    caption: (
      <p dir={dir} className="whitespace-pre-wrap break-words">
        {data.caption}
      </p>
    ),
    hashtags: (
      <p dir="auto" className="break-words">
        {hashtagLine(data.hashtags)}
      </p>
    ),
    titles: <p dir={dir}>{data.coverTitle}</p>,
    cover: (
      <>
        <p className="mb-2 text-ink-soft">{data.styleName ? r.coverStyleNow.replace("{name}", data.styleName) : r.coverBrandNow}</p>
        {cover}
      </>
    ),
    brief: (
      <>
        {data.editBrief ? <p dir="auto" className="whitespace-pre-line">{data.editBrief}</p> : <p className="text-ink-soft">{r.briefNone}</p>}
        <p className="mt-1 text-ink-soft">{[data.intro && r.briefIntro, data.outro && r.briefOutro, data.introClip && r.briefIntroClipDone, data.outroClip && r.briefOutroClipDone].filter(Boolean).join(" · ") || r.briefNoCards}</p>
      </>
    ),
    storyboard: <p className="text-ink-soft">{r.storyboardDone.replace("{count}", number(data.script?.length ?? 0))}</p>,
    publish: (
      <p>
        {x.sentDone}{" "}
        {ideaId && (
          <Link href={`/${lang}/ideas/${ideaId}/content#post-reel`} className="font-semibold text-cobalt underline underline-offset-2">
            {x.openPost}
          </Link>
        )}
      </p>
    ),
  };

  const waiting = (id: ReelStep): ReactNode => {
    switch (id) {
      case "topic":
        return (
          <ActionForm action={chooseGoalAction}>
            {hidden}
            <p className="mb-2">{x.goalAsk}</p>
            <div className="flex flex-wrap gap-2">
              {GOALS.map((goal) => (
                <SubmitButton key={goal} name="goal" value={goal} pendingLabel={x.working}>
                  {x.goals[goal]}
                </SubmitButton>
              ))}
            </div>
          </ActionForm>
        );
      case "fetch":
        return (
          <ActionForm action={sourceTextAction}>
            {hidden}
            <p className="mb-2">{x.readFailed}</p>
            <label className="label block" htmlFor="source">
              {x.sourceText}
            </label>
            <textarea id="source" name="source" rows={6} maxLength={6000} dir="auto" className="field mt-1" />
            <div className="mt-2 flex flex-wrap gap-2">
              <SubmitButton name="mode" value="use" pendingLabel={x.saving} className="btn-primary">
                {x.useText}
              </SubmitButton>
              <SubmitButton name="mode" value="skip" pendingLabel={x.saving}>
                {x.skipText}
              </SubmitButton>
            </div>
          </ActionForm>
        );
      case "angle":
        return (
          <ActionForm action={answerAngleAction}>
            {hidden}
            <label className="block" htmlFor="angle">
              {x.angleAsk}
            </label>
            <textarea id="angle" name="angle" rows={3} maxLength={2000} dir="auto" className="field mt-2" placeholder={x.anglePlaceholder} />
            <div className="mt-2 flex flex-wrap gap-2">
              <SubmitButton name="mode" value="mine" pendingLabel={x.working} className="btn-primary">
                {x.useAngle}
              </SubmitButton>
              <SubmitButton name="mode" value="skip" pendingLabel={x.working}>
                {x.noAngle}
              </SubmitButton>
            </div>
          </ActionForm>
        );
      case "branch":
        return (
          <ActionForm action={chooseBranchAction}>
            {hidden}
            <p className="mb-2">{r.branchAsk}</p>
            <div className="flex flex-wrap gap-2">
              <SubmitButton name="branch" value="new" pendingLabel={x.writing} className="btn-primary">
                {r.branchNew}
              </SubmitButton>
              <SubmitButton name="branch" value="existing" pendingLabel={x.writing}>
                {r.branchExisting}
              </SubmitButton>
            </div>
          </ActionForm>
        );
      case "hook":
        if (data.hooks.length === 0) {
          return (
            <ActionForm action={reelHooksAction}>
              {hidden}
              <SubmitButton pendingLabel={x.writing} className="btn-primary">
                {r.retryHooks}
              </SubmitButton>
            </ActionForm>
          );
        }
        return (
          <>
            <ActionForm action={chooseHookAction}>
              {hidden}
              <p className="mb-2">{r.hookAsk}</p>
              <ul className="space-y-1" dir={dir}>
                {data.hooks.map((option, index) => (
                  <li key={option.text}>
                    <label className="flex items-start gap-2">
                      <input type="radio" name="hook" value={option.text} defaultChecked={index === 0} className="mt-1" />
                      <span>
                        <span className="me-2 rounded-full bg-cobalt/20 px-2 py-0.5 text-xs font-semibold">{r.hookKinds[option.kind]}</span>
                        {option.text}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <label className="label mt-3 block" htmlFor="own-hook">
                {r.hookOwn}
              </label>
              <input id="own-hook" name="own" dir={dir} maxLength={hookLimit("reel")} className="field mt-1" />
              <div className="mt-2">
                <SubmitButton pendingLabel={x.saving} className="btn-primary">
                  {r.hookUse}
                </SubmitButton>
              </div>
            </ActionForm>
            <ActionForm action={reelHooksAction} className="mt-2">
              {hidden}
              <SubmitButton pendingLabel={x.writing}>{r.hooksNew}</SubmitButton>
            </ActionForm>
          </>
        );
      case "clip":
        return (
          <>
            <p className="mb-2">{r.clipAsk}</p>
            <ReelClipUpload itemId={item.id} clip={clip} language={lang} t={t} />
          </>
        );
      case "part": {
        // The clip is still being read, or could not be: show how it is going until it is ready.
        if (!clip || clip.status !== "ready") {
          return (
            <>
              <p className="mb-2 text-ink-soft">{r.clipWaiting}</p>
              <ReelClipUpload itemId={item.id} clip={clip} language={lang} t={t} />
            </>
          );
        }
        const short = (clip.duration ?? 0) < MOMENTS_MIN_CLIP;
        return (
          <>
          <ActionForm action={chooseReelPartAction}>
            {hidden}
            <p className="mb-2">{short ? r.partShort : r.partAsk}</p>
            {data.moments.length > 0 && (
              <ol className="space-y-2" data-parts>
                {data.moments.map((moment, index) => (
                  <li key={index} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-mist p-3" data-part={index}>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium" dir={dir}>{moment.title}</p>
                      <p className="label" dir="ltr">{r.partRange.replace("{from}", timeAt(moment.from)).replace("{to}", timeEnd(moment.to))}</p>
                      {moment.why && <p className="mt-1 text-ink-soft" dir={dir}>{moment.why}</p>}
                    </div>
                    <SubmitButton name="part" value={String(index)} pendingLabel={x.saving}>
                      {r.partUse}
                    </SubmitButton>
                  </li>
                ))}
              </ol>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <SubmitButton name="part" value="all" pendingLabel={x.saving} className={data.moments.length === 0 ? "btn-primary" : undefined}>
                {r.partAll}
              </SubmitButton>
            </div>
          </ActionForm>
          {!short && (
            <ActionForm action={findReelPartsAction} className="mt-2 border-t border-mist pt-2">
              {hidden}
              <SubmitButton pendingLabel={x.working}>{data.moments.length > 0 ? r.partFindAgain : r.partFind}</SubmitButton>
            </ActionForm>
          )}
          </>
        );
      }
      case "flashback": {
        if (!clip || clip.status !== "ready") return <p className="text-ink-soft">{r.clipWaiting}</p>;
        return (
          <>
            <ActionForm action={chooseReelFlashbackAction}>
              {hidden}
              <p className="mb-2">{r.flashbackAsk}</p>
              {data.flashbacks.length > 0 && (
                <ol className="space-y-2" data-flashbacks>
                  {data.flashbacks.map((line, index) => (
                    <li key={index} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-mist p-3" data-flashback={index}>
                      <div className="min-w-0 flex-1">
                        <p className="font-medium" dir={dir}>{line.title}</p>
                        <p className="label" dir="ltr">{r.partRange.replace("{from}", timeAt(line.from)).replace("{to}", timeEnd(line.to))}</p>
                        {line.why && <p className="mt-1 text-ink-soft" dir={dir}>{line.why}</p>}
                      </div>
                      <SubmitButton name="line" value={String(index)} pendingLabel={x.saving}>
                        {r.flashbackUse}
                      </SubmitButton>
                    </li>
                  ))}
                </ol>
              )}
              <div className="mt-3">
                <SubmitButton name="line" value="none" pendingLabel={x.saving} className={data.flashbacks.length === 0 ? "btn-primary" : undefined}>
                  {r.flashbackSkip}
                </SubmitButton>
              </div>
            </ActionForm>
            <ActionForm action={findReelFlashbacksAction} className="mt-2 border-t border-mist pt-2">
              {hidden}
              <SubmitButton pendingLabel={x.working}>{data.flashbacks.length > 0 ? r.partFindAgain : r.flashbackFind}</SubmitButton>
            </ActionForm>
          </>
        );
      }
      case "script":
        if (!data.script) {
          return (
            <ActionForm action={writeScriptAction}>
              {hidden}
              <SubmitButton pendingLabel={x.writing} className="btn-primary">
                {r.retryScript}
              </SubmitButton>
            </ActionForm>
          );
        }
        return (
          <>
            <p className="mb-2 text-ink-soft">{r.scriptHint}</p>
            {/* Keyed by the version, so a new script shows in the boxes. */}
            <ActionForm action={saveScriptAction} key={item.version}>
              {hidden}
              <input type="hidden" name="version" value={item.version} />
              <ol className="space-y-3">
                {[...script, ...Array.from({ length: Math.max(0, Math.min(SPARE_PARTS, SCRIPT_LIMITS.parts - script.length)) }, () => ({ say: "", show: "" }))].map((part, index) => (
                  <li key={index} className="rounded-lg border border-mist p-3">
                    <p className="label">{r.part.replace("{n}", number(index + 1))}</p>
                    <label className="mt-1 block text-xs text-ink-soft" htmlFor={`say-${index}`}>
                      {r.say}
                    </label>
                    <textarea id={`say-${index}`} name="say" rows={2} maxLength={SCRIPT_LIMITS.say} dir={dir} className="field mt-1" defaultValue={part.say} />
                    <label className="mt-2 block text-xs text-ink-soft" htmlFor={`show-${index}`}>
                      {r.show}
                    </label>
                    <textarea id={`show-${index}`} name="show" rows={1} maxLength={SCRIPT_LIMITS.show} dir={dir} className="field mt-1" defaultValue={part.show} />
                  </li>
                ))}
              </ol>
              <div className="mt-2">
                <SubmitButton pendingLabel={x.saving}>{r.saveScript}</SubmitButton>
              </div>
            </ActionForm>
            <ActionForm action={approveScriptAction} className="mt-3">
              {hidden}
              <input type="hidden" name="version" value={item.version} />
              <SubmitButton pendingLabel={x.saving} className="btn-primary">
                {r.approveScript}
              </SubmitButton>
              <p className="mt-1 text-xs text-ink-soft">{x.unsavedFirst}</p>
            </ActionForm>
            {feedback(writeScriptAction, x.feedback)}
            {data.previousScript && (
              <ActionForm action={undoScriptAction} className="mt-2">
                {hidden}
                <input type="hidden" name="version" value={item.version} />
                <SubmitButton pendingLabel={x.saving}>{x.undo}</SubmitButton>
              </ActionForm>
            )}
          </>
        );
      case "caption":
        if (data.caption === null) {
          return (
            <ActionForm action={writeReelCaptionAction}>
              {hidden}
              <SubmitButton pendingLabel={x.writing} className="btn-primary">
                {r.retryCaption}
              </SubmitButton>
            </ActionForm>
          );
        }
        return (
          <>
            <ActionForm action={saveReelCaptionAction} key={data.caption}>
              {hidden}
              <label className="label block" htmlFor="caption">
                {r.caption}
              </label>
              <textarea id="caption" name="caption" rows={8} dir={dir} className="field mt-1" defaultValue={data.caption} />
              <div className="mt-2">
                <SubmitButton pendingLabel={x.saving}>{r.saveCaption}</SubmitButton>
              </div>
            </ActionForm>
            <ActionForm action={approveReelCaptionAction} className="mt-3">
              {hidden}
              <SubmitButton pendingLabel={x.saving} className="btn-primary">
                {r.approveCaption}
              </SubmitButton>
              <p className="mt-1 text-xs text-ink-soft">{x.unsavedFirst}</p>
            </ActionForm>
            {feedback(writeReelCaptionAction, x.feedback)}
          </>
        );
      case "hashtags":
        return (
          <ActionForm action={saveReelHashtagsAction}>
            {hidden}
            <p className="mb-2">{r.hashtagsAsk.replace("{max}", number(INSTAGRAM_HASHTAG_LIMIT))}</p>
            <label className="label block" htmlFor="hashtags">
              {r.hashtagsLabel}
            </label>
            <textarea id="hashtags" name="hashtags" rows={3} dir="auto" className="field mt-1" defaultValue={hashtagLine(data.hashtags)} />
            <p className="mt-1 text-xs text-ink-soft">
              {r.hashtagsCount.replace("{count}", number(data.hashtags.length)).replace("{max}", number(INSTAGRAM_HASHTAG_LIMIT))}
            </p>
            <div className="mt-2">
              <SubmitButton pendingLabel={x.saving} className="btn-primary">
                {r.useHashtags}
              </SubmitButton>
            </div>
          </ActionForm>
        );
      case "titles":
        return (
          <>
            <p className="mb-2">{r.titleAsk}</p>
            {data.coverTitles.length === 0 ? (
              <ActionForm action={reelTitlesAction}>
                {hidden}
                <SubmitButton pendingLabel={x.writing}>{r.titleSuggest}</SubmitButton>
              </ActionForm>
            ) : (
              <>
                <ActionForm action={chooseReelTitleAction}>
                  {hidden}
                  <ul className="space-y-1" dir={dir}>
                    {data.coverTitles.map((title, index) => (
                      <li key={title}>
                        <label className="flex items-start gap-2">
                          <input type="radio" name="title" value={title} defaultChecked={index === 0} className="mt-1" />
                          <span>{title}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  <label className="label mt-3 block" htmlFor="own-title">
                    {r.titleOwn}
                  </label>
                  <input id="own-title" name="own" dir={dir} maxLength={90} className="field mt-1" />
                  <div className="mt-2">
                    <SubmitButton pendingLabel={x.saving} className="btn-primary">
                      {r.titleUse}
                    </SubmitButton>
                  </div>
                </ActionForm>
                {feedback(reelTitlesAction, r.titleChangeAsk)}
              </>
            )}
          </>
        );
      case "cover":
        return (
          <ActionForm action={makeReelCoverAction}>
            {hidden}
            <p className="mb-2">{r.coverAsk}</p>
            <p className="label">{r.coverStyle}</p>
            {library.length === 0 && (
              <p className="mt-1 text-ink-soft">
                {r.coverNone}{" "}
                <Link href={`/${lang}/templates`} className="underline underline-offset-2 hover:text-cobalt">
                  {r.coverOpen}
                </Link>
              </p>
            )}
            <select name="templateId" className="field mt-1 w-auto" aria-label={r.coverStyle} defaultValue="">
              <option value="">{r.coverBrand}</option>
              {library.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name}
                </option>
              ))}
            </select>
            <label className="label mt-3 block" htmlFor="photo">
              {r.coverPhoto}
            </label>
            <input id="photo" type="file" name="photo" accept="image/jpeg,image/png,image/webp" className="mt-1 max-w-full text-sm" />
            <div className="mt-3">
              <SubmitButton pendingLabel={x.working} className="btn-primary">
                {r.coverMake}
              </SubmitButton>
              <SubmitButton name="ai" value="1" pendingLabel={x.working} className="btn-quiet ms-2">
                {x.aiPicture}
              </SubmitButton>
              <p className="mt-1 text-xs text-ink-soft">{x.aiPictureNote}</p>
            </div>
          </ActionForm>
        );
      case "brief":
        return (
          <ActionForm action={saveReelBriefAction}>
            {hidden}
            <label className="label block" htmlFor="brief">
              {r.briefAsk}
            </label>
            <textarea id="brief" name="brief" rows={4} maxLength={BRIEF_LIMIT} dir="auto" defaultValue={data.editBrief} className="field mt-1" placeholder={r.briefPlaceholder} />
            <label className="mt-3 flex items-center gap-2">
              <input type="checkbox" name="intro" defaultChecked={data.intro} />
              {r.briefIntro}
            </label>
            <label className="mt-1 flex items-center gap-2">
              <input type="checkbox" name="outro" defaultChecked={data.outro} />
              {r.briefOutro}
            </label>
            {(["intro", "outro"] as const).map((kind) => (
              <label key={kind} className="mt-3 block">
                <span className="label mb-1 block">{kind === "intro" ? r.briefIntroClip : r.briefOutroClip}</span>
                <select name={kind === "intro" ? "introClip" : "outroClip"} className="field w-auto" defaultValue={(kind === "intro" ? data.introClip : data.outroClip) ?? ""}>
                  <option value="">{r.briefNoClip}</option>
                  {openers.filter((opener) => opener.kind === kind).map((opener) => (
                    <option key={opener.id} value={opener.id}>
                      {opener.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {openers.length === 0 && (
              <p className="mt-1 text-xs text-ink-soft">
                {r.briefNoClipsYet}{" "}
                <Link href={`/${lang}/templates`} className="underline underline-offset-2 hover:text-cobalt">
                  {r.coverOpen}
                </Link>
              </p>
            )}
            <div className="mt-3">
              <SubmitButton pendingLabel={x.working} className="btn-primary">
                {r.briefSave}
              </SubmitButton>
            </div>
          </ActionForm>
        );
      case "storyboard": {
        const shots = data.script ?? [];
        const total = shots.reduce((sum, part) => sum + partSeconds(part.say), 0);
        return (
          <>
            <p className="mb-2 text-ink-soft">{r.storyboardAsk.replace("{seconds}", number(total))}</p>
            <ol className="grid gap-3 sm:grid-cols-2" data-storyboard>
              {shots.map((part, index) => {
                const picture = data.shotPictures[index];
                return (
                  <li key={index} className="rounded-lg border border-mist p-3" data-shot={index + 1}>
                    <p className="label">
                      {r.storyboardShot.replace("{n}", number(index + 1))} · {r.storyboardSeconds.replace("{seconds}", number(partSeconds(part.say)))}
                    </p>
                    <p className="mt-1 font-medium" dir={dir}>{part.say}</p>
                    <p className="mt-1 text-ink-soft" dir={dir}>{part.show || r.storyboardNoShow}</p>
                    {picture && (
                      <div className="mt-2 max-w-[9rem]" data-shot-picture>
                        <ImageFrame image={picture} language={language} brand={brand} title={part.show || part.say} />
                      </div>
                    )}
                    <ActionForm action={makeShotPictureAction} className="mt-2 space-y-2">
                      {hidden}
                      <input type="hidden" name="shot" value={index} />
                      <div className="flex flex-wrap gap-2">
                        <SubmitButton name="mode" value="card" pendingLabel={x.working}>
                          {r.shotCard}
                        </SubmitButton>
                        <SubmitButton name="mode" value="ai" pendingLabel={x.working}>
                          {r.shotAi}
                        </SubmitButton>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input type="file" name="photo" accept="image/jpeg,image/png,image/webp" aria-label={r.shotPhoto} className="max-w-full text-xs" />
                        <SubmitButton name="mode" value="photo" pendingLabel={x.working}>
                          {r.shotPhoto}
                        </SubmitButton>
                      </div>
                    </ActionForm>
                  </li>
                );
              })}
            </ol>
            <ActionForm action={approveStoryboardAction} className="mt-3">
              {hidden}
              <SubmitButton pendingLabel={x.working} className="btn-primary">
                {r.storyboardApprove}
              </SubmitButton>
            </ActionForm>
          </>
        );
      }
      case "publish":
        return (
          <>
            {cover}
            <ActionForm action={sendItemAction} className="mt-3">
              {hidden}
              <p className="mb-2 text-ink-soft">{r.publishHint}</p>
              <SubmitButton pendingLabel={x.sending} className="btn-primary">
                {x.send}
              </SubmitButton>
            </ActionForm>
            <p className="mt-3 text-xs text-ink-soft">{r.notYet}</p>
          </>
        );
    }
  };

  return (
    <>
      <Link href={`/${lang}/studio/reels`} className="text-sm text-ink-soft underline underline-offset-2 hover:text-cobalt">
        {x.back} · {t.news.channels.reels}
      </Link>
      <h1 className="mt-3 font-display text-3xl font-semibold leading-tight" dir={dir}>
        {item.topic}
      </h1>
      {item.sourceUrl && (
        <p className="mt-1 break-all text-sm" dir="ltr">
          <a href={item.sourceUrl} target="_blank" rel="noreferrer" className="text-ink-soft underline underline-offset-2 hover:text-cobalt">
            {item.sourceUrl}
          </a>
        </p>
      )}

      <ol className="mt-6 space-y-3">
        {REEL_STEPS.map((id, index) => {
          // An existing video has no script to write.
          if ((id === "script" || id === "storyboard") && data.branch === "existing") return null;
          // A new video has no clip yet.
          if ((id === "clip" || id === "part" || id === "flashback") && data.branch !== "existing") return null;
          const here = step === id;
          const done = index < at;
          return (
            <li
              key={id}
              aria-current={here ? "step" : undefined}
              className={`rounded-xl border p-4 text-sm ${here ? "border-cobalt bg-paper" : "border-mist"} ${!here && !done ? "opacity-50" : ""}`}
              data-step={id}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">
                  {done && <span aria-hidden>✓ </span>}
                  {names[id]}
                </h2>
                {done && !item.pieceId && REOPENABLE.includes(id) && (
                  <ActionForm action={reopenStepAction}>
                    {hidden}
                    <input type="hidden" name="step" value={id} />
                    <SubmitButton pendingLabel={x.working}>{x.change}</SubmitButton>
                  </ActionForm>
                )}
              </div>
              {(here || done) && <div className="mt-2">{here ? waiting(id) : answered[id]}</div>}
            </li>
          );
        })}
      </ol>

      {!item.pieceId && (
        <ActionForm action={discardItemAction} className="mt-6">
          {hidden}
          <input type="hidden" name="ui" value={lang} />
          <SubmitButton pendingLabel={x.discarding}>{x.discard}</SubmitButton>
        </ActionForm>
      )}
    </>
  );
}
