import Link from "next/link";
import type { ReactNode } from "react";
import {
  answerAngleAction,
  approveCaptionAction,
  approvePreviewAction,
  chooseCoverTitleAction,
  chooseFormatAction,
  chooseGoalAction,
  chooseStyleAction,
  coverTitlesAction,
  discardItemAction,
  finishImagesAction,
  aiSlidePictureAction,
  removeSlidePhotoAction,
  reopenStepAction,
  reviseSlidesAction,
  saveCaptionAction,
  saveHashtagsAction,
  sendItemAction,
  slidePhotoAction,
  sourceTextAction,
  undoSlidesAction,
  writeCaptionAction,
  writeDraftAction,
} from "@/app/actions";
import { carouselContent, carouselOf, hashtagLine } from "@/lib/carousel";
import type { studioItems } from "@/lib/db/schema";
import type { Strings } from "@/lib/i18n";
import { textDirection, uiLocale, type UiLanguage } from "@/lib/language";
import { CAROUSEL_STEPS, carouselStep, GOALS, type CarouselStep } from "@/lib/pipeline-steps";
import { INSTAGRAM_HASHTAG_LIMIT } from "@/lib/platforms";
import { SLIDE_SIZE, slideBrand, slideHtml, slidePhoto, type SlideBrand } from "@/lib/slides";
import type { Template } from "@/lib/template-library";
import { ActionForm, SubmitButton } from "./action-form";
import { SlidesEditor } from "./slides-editor";

type Item = typeof studioItems.$inferSelect;

/** The steps that can be opened again once answered. The others follow from these. */
const REOPENABLE: CarouselStep[] = ["topic", "angle", "slides", "images", "format", "caption", "hashtags", "cover"];
const SCALE = 0.25;

/** The slides as they will be posted: each is the exact page that becomes the picture, at a quarter of its size. */
function SlideStrip({ item, brand, ui }: { item: Item; brand: SlideBrand; ui: UiLanguage }) {
  const content = carouselContent(item);
  const slides = content.slides ?? [];
  const language = item.language as "en" | "fa";
  return (
    <div className="flex snap-x gap-2 overflow-x-auto pb-2" dir="ltr" data-slides>
      {slides.map((slide, index) => {
        const photo = slidePhoto(content, index);
        return (
          <div key={index} className="shrink-0 snap-start overflow-hidden rounded-md bg-mist" style={{ width: SLIDE_SIZE.width * SCALE, height: SLIDE_SIZE.height * SCALE }}>
            <iframe
              title={`${(index + 1).toLocaleString(uiLocale(ui))} / ${slides.length.toLocaleString(uiLocale(ui))}`}
              sandbox=""
              srcDoc={slideHtml(slide, { index, total: slides.length, language, photoSrc: photo ? `/api/media/${photo}` : null, brand, look: content.look })}
              width={SLIDE_SIZE.width}
              height={SLIDE_SIZE.height}
              className="pointer-events-none origin-top-left border-0"
              style={{ transform: `scale(${SCALE})` }}
            />
          </div>
        );
      })}
    </div>
  );
}

/** One carousel's steps, in order: what is answered, the step waiting for you, and what comes after. */
export function CarouselItem({
  item,
  lang,
  t,
  library,
  profile,
  ideaId,
}: {
  item: Item;
  lang: UiLanguage;
  t: Strings;
  /** Approved templates of the carousel kind. */
  library: Template[];
  profile: Parameters<typeof slideBrand>[0];
  ideaId: string | null;
}) {
  const x = t.tabs;
  const c = x.carousel;
  const names = { ...x.steps, ...x.carouselSteps };
  const data = carouselOf(item);
  const slides = data.slides ?? [];
  const step = carouselStep(item);
  const at = step === "done" ? CAROUSEL_STEPS.length : CAROUSEL_STEPS.indexOf(step);
  const dir = textDirection(item.language);
  const brand = slideBrand(profile);
  const number = (value: number) => value.toLocaleString(uiLocale(lang));
  const hidden = <input type="hidden" name="itemId" value={item.id} />;
  const photos = slides.filter((slide) => slide.photo).length;
  const strip = slides.length > 0 && <SlideStrip item={item} brand={brand} ui={lang} />;

  /** A feedback box that asks the writer for a change. */
  const feedback = (action: typeof reviseSlidesAction, label: string, required = true) => (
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

  const answered: Record<CarouselStep, ReactNode> = {
    topic: (
      <p>
        <span className="rounded-full bg-cobalt/20 px-2 py-0.5 text-xs font-semibold">{item.goal && x.goals[item.goal as keyof typeof x.goals]}</span>
      </p>
    ),
    fetch: <p className="text-ink-soft">{item.article ? x.readDone.replace("{count}", number(item.article.length)) : x.noLink}</p>,
    angle: item.angle ? <p dir={dir}>{item.angle}</p> : <p className="text-ink-soft">{x.noViewGiven}</p>,
    slides: <p className="text-ink-soft">{c.slidesCount.replace("{count}", number(slides.length))}</p>,
    images: (
      <p className="text-ink-soft">
        {data.look ? c.styleNow.replace("{name}", data.styleName) : c.styleBrandNow} · {c.withPhotos.replace("{count}", number(photos))}
      </p>
    ),
    preview: strip || null,
    format: <p className="text-ink-soft">{data.format === "video" ? (data.audio ? c.formatVideoSound : c.formatVideoSilent) : c.formatSlidesDone}</p>,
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
    cover: <p dir={dir}>{c.coverDone.replace("{title}", slides[0]?.title ?? "")}</p>,
    publish: (
      <p>
        {x.sentDone}{" "}
        {ideaId && (
          <Link href={`/${lang}/ideas/${ideaId}/content#post-instagram`} className="font-semibold text-cobalt underline underline-offset-2">
            {x.openPost}
          </Link>
        )}
      </p>
    ),
  };

  const waiting = (id: CarouselStep): ReactNode => {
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
              <SubmitButton name="mode" value="mine" pendingLabel={x.writing} className="btn-primary">
                {x.useAngle}
              </SubmitButton>
              <SubmitButton name="mode" value="skip" pendingLabel={x.writing}>
                {x.noAngle}
              </SubmitButton>
            </div>
          </ActionForm>
        );
      case "slides":
        if (!data.slides) {
          return (
            <ActionForm action={writeDraftAction}>
              {hidden}
              <SubmitButton pendingLabel={x.writing} className="btn-primary">
                {c.retrySlides}
              </SubmitButton>
            </ActionForm>
          );
        }
        return (
          <>
            {/* Keyed by the version, so new texts show in the boxes. */}
            <SlidesEditor key={item.version} itemId={item.id} version={item.version} slides={data.slides} language={item.language as "en" | "fa"} ui={lang} t={t} />
            {feedback(reviseSlidesAction, x.feedback)}
            {data.previousSlides && (
              <ActionForm action={undoSlidesAction} className="mt-2">
                {hidden}
                <input type="hidden" name="version" value={item.version} />
                <SubmitButton pendingLabel={x.saving}>{x.undo}</SubmitButton>
              </ActionForm>
            )}
          </>
        );
      case "images":
        return (
          <>
            <p className="mb-3 text-ink-soft">{c.imagesHint}</p>
            {strip}
            <ul className="mt-3 space-y-2">
              {slides.map((slide, index) => (
                <li key={index} className="rounded-lg border border-mist p-3" dir={dir}>
                  <p className="font-medium">
                    {number(index + 1)}. {slide.title}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2" dir="auto">
                    {slide.photo && (
                      // A small preview of your own upload, served by the studio itself.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/api/media/${slide.photo}`} alt="" className="h-16 w-12 rounded object-cover" />
                    )}
                    <ActionForm action={slidePhotoAction} resetOnSuccess className="flex flex-wrap items-center gap-2">
                      {hidden}
                      <input type="hidden" name="slide" value={index} />
                      <input type="file" name="photo" accept="image/jpeg,image/png,image/webp" required className="max-w-full text-sm" aria-label={c.addPhoto} />
                      <SubmitButton pendingLabel={c.uploading}>{slide.photo ? c.changePhoto : c.addPhoto}</SubmitButton>
                    </ActionForm>
                    <ActionForm action={aiSlidePictureAction}>
                      {hidden}
                      <input type="hidden" name="slide" value={index} />
                      <SubmitButton pendingLabel={x.working}>{x.aiPicture}</SubmitButton>
                    </ActionForm>
                    {slide.photo && (
                      <ActionForm action={removeSlidePhotoAction}>
                        {hidden}
                        <input type="hidden" name="slide" value={index} />
                        <SubmitButton pendingLabel={x.working}>{c.removePhoto}</SubmitButton>
                      </ActionForm>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-4">
              <p className="label">{c.style}</p>
              {library.length === 0 ? (
                <p className="mt-1 text-ink-soft">
                  {c.styleNone}{" "}
                  <Link href={`/${lang}/templates`} className="underline underline-offset-2 hover:text-cobalt">
                    {c.styleOpen}
                  </Link>
                </p>
              ) : (
                <ActionForm action={chooseStyleAction} className="mt-1 flex flex-wrap items-center gap-2">
                  {hidden}
                  <select name="templateId" className="field w-auto" aria-label={c.style} defaultValue={library.find((template) => template.name === data.styleName)?.id ?? ""}>
                    <option value="">{c.styleBrand}</option>
                    {library.map((template) => (
                      <option key={template.id} value={template.id}>
                        {template.name}
                      </option>
                    ))}
                  </select>
                  <SubmitButton pendingLabel={x.working}>{c.styleUse}</SubmitButton>
                </ActionForm>
              )}
            </div>
            <ActionForm action={finishImagesAction} className="mt-4">
              {hidden}
              <SubmitButton pendingLabel={x.saving} className="btn-primary">
                {c.imagesDone}
              </SubmitButton>
            </ActionForm>
          </>
        );
      case "preview":
        return (
          <>
            <p className="mb-2 text-ink-soft">{c.previewHint}</p>
            {strip}
            <ActionForm action={approvePreviewAction} className="mt-3">
              {hidden}
              <SubmitButton pendingLabel={x.saving} className="btn-primary">
                {c.approvePreview}
              </SubmitButton>
            </ActionForm>
          </>
        );
      case "format":
        return (
          <>
            <p className="mb-2">{c.formatAsk}</p>
            <ActionForm action={chooseFormatAction} className="flex flex-wrap gap-2">
              {hidden}
              <SubmitButton name="format" value="slides" pendingLabel={x.working} className="btn-primary">
                {c.formatSlides}
              </SubmitButton>
              <SubmitButton name="format" value="video" pendingLabel={x.working}>
                {c.formatVideo}
              </SubmitButton>
              <div className="basis-full">
                <label htmlFor="slide-audio" className="label">
                  {c.videoAudio}
                </label>
                <input id="slide-audio" type="file" name="audio" accept="audio/mpeg,audio/mp4,audio/wav,audio/aac,audio/ogg,.mp3,.m4a,.wav,.aac,.ogg" className="mt-1 block max-w-full text-sm" />
              </div>
            </ActionForm>
            <p className="mt-2 text-xs text-ink-soft">{c.videoHint}</p>
          </>
        );
      case "caption":
        if (data.caption === null) {
          return (
            <ActionForm action={writeCaptionAction}>
              {hidden}
              <SubmitButton pendingLabel={x.writing} className="btn-primary">
                {c.retryCaption}
              </SubmitButton>
            </ActionForm>
          );
        }
        return (
          <>
            <ActionForm action={saveCaptionAction} key={data.caption}>
              {hidden}
              <label className="label block" htmlFor="caption">
                {c.caption}
              </label>
              <textarea id="caption" name="caption" rows={10} dir={dir} className="field mt-1" defaultValue={data.caption} />
              <div className="mt-2">
                <SubmitButton pendingLabel={x.saving}>{c.saveCaption}</SubmitButton>
              </div>
            </ActionForm>
            <ActionForm action={approveCaptionAction} className="mt-3">
              {hidden}
              <SubmitButton pendingLabel={x.saving} className="btn-primary">
                {c.approveCaption}
              </SubmitButton>
              <p className="mt-1 text-xs text-ink-soft">{x.unsavedFirst}</p>
            </ActionForm>
            {feedback(writeCaptionAction, x.feedback)}
          </>
        );
      case "hashtags":
        return (
          <ActionForm action={saveHashtagsAction}>
            {hidden}
            <p className="mb-2">{c.hashtagsAsk.replace("{max}", number(INSTAGRAM_HASHTAG_LIMIT))}</p>
            <label className="label block" htmlFor="hashtags">
              {c.hashtagsLabel}
            </label>
            <textarea id="hashtags" name="hashtags" rows={3} dir="auto" className="field mt-1" defaultValue={hashtagLine(data.hashtags)} />
            <p className="mt-1 text-xs text-ink-soft">
              {c.hashtagsCount.replace("{count}", number(data.hashtags.length)).replace("{max}", number(INSTAGRAM_HASHTAG_LIMIT))}
            </p>
            <div className="mt-2">
              <SubmitButton pendingLabel={x.saving} className="btn-primary">
                {c.useHashtags}
              </SubmitButton>
            </div>
          </ActionForm>
        );
      case "cover":
        return (
          <>
            <p className="mb-2">{c.coverAsk}</p>
            {data.coverTitles.length === 0 ? (
              <ActionForm action={coverTitlesAction}>
                {hidden}
                <SubmitButton pendingLabel={x.writing}>{c.coverSuggest}</SubmitButton>
              </ActionForm>
            ) : (
              <>
                <ActionForm action={chooseCoverTitleAction}>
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
                  <label className="label mt-3 block" htmlFor="own">
                    {c.coverOwn}
                  </label>
                  <input id="own" name="own" dir={dir} maxLength={90} className="field mt-1" />
                  <div className="mt-2">
                    <SubmitButton pendingLabel={x.saving} className="btn-primary">
                      {c.coverUse}
                    </SubmitButton>
                  </div>
                </ActionForm>
                {feedback(coverTitlesAction, c.coverChangeAsk)}
              </>
            )}
          </>
        );
      case "publish":
        return (
          <>
            {strip}
            <ActionForm action={sendItemAction} className="mt-3">
              {hidden}
              <p className="mb-2 text-ink-soft">{c.publishHint}</p>
              <SubmitButton pendingLabel={x.sending} className="btn-primary">
                {x.send}
              </SubmitButton>
            </ActionForm>
          </>
        );
    }
  };

  return (
    <>
      <Link href={`/${lang}/studio/carousel`} className="text-sm text-ink-soft underline underline-offset-2 hover:text-cobalt">
        {x.back} · {t.news.channels.carousel}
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
        {CAROUSEL_STEPS.map((id, index) => {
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
