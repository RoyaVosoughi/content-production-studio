import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import {
  answerAngleAction,
  aiItemPictureAction,
  approveImageAction,
  chooseGoalAction,
  chooseTemplateAction,
  discardItemAction,
  removeItemImageAction,
  reopenStepAction,
  reviseDraftAction,
  reviseImageAction,
  saveItemImageAction,
  sendItemAction,
  sourceTextAction,
  useTemplateAction,
  undoDraftAction,
  useStoryVideoAction,
  writeDraftAction,
} from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CarouselItem } from "@/components/carousel-item";
import { ReelItem } from "@/components/reel-item";
import { WebPhotos } from "@/components/web-photos";
import { ReelClipUpload } from "@/components/reel-clip";
import { DraftEditor } from "@/components/draft-editor";
import { Markdown } from "@/components/markdown";
import { ImageFrame, PostImageEditor } from "@/components/post-image-editor";
import { eq } from "drizzle-orm";
import { pieces, studioItems } from "@/lib/db/schema";
import { textDirection, uiLocale } from "@/lib/language";
import { itemContent } from "@/lib/pipeline";
import { currentStep, GOALS, isBuiltTab, NO_IMAGE, platformOf, POST_STEPS, stepsFor, type PostStep } from "@/lib/pipeline-steps";
import { IMAGE_KINDS, suggestImage } from "@/lib/post-image";
import { listLibraryClips } from "@/lib/library-clips";
import { clipView, reelOf } from "@/lib/reels";
import { slideBrand } from "@/lib/slides";
import { isStoryVideo } from "@/lib/story-video";
import { listTemplates } from "@/lib/template-library";
import { TEMPLATE_FOR_TAB } from "@/lib/templates";
import { readyPage } from "@/lib/view";

export const dynamic = "force-dynamic";

/** The steps that can be opened again once answered. The others follow from these. */
const REOPENABLE: PostStep[] = ["topic", "angle", "review", "template"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One item's steps, in order: what is answered, the step waiting for you, and what comes after. */
export default async function ItemPage({ params }: { params: Promise<{ lang: string; channel: string; id: string }> }) {
  const { lang: param, channel, id } = await params;
  if (!isBuiltTab(channel) || !UUID.test(id)) notFound();
  const { ui: lang, t, db, profile } = await readyPage(param);
  const [item] = await db.select().from(studioItems).where(eq(studioItems.id, id));
  if (!item || item.channel !== channel) notFound();
  const [piece] = item.pieceId ? await db.select({ ideaId: pieces.ideaId }).from(pieces).where(eq(pieces.id, item.pieceId)) : [];

  if (channel === "carousel") {
    const library = await listTemplates(db, { type: "carousel", approvedOnly: true });
    return <CarouselItem item={item} lang={lang} t={t} library={library} profile={profile} ideaId={piece?.ideaId ?? null} />;
  }

  if (channel === "reels") {
    const library = await listTemplates(db, { type: "reels_cover", approvedOnly: true });
    const clip = await clipView(db, reelOf(item));
    const openers = (await listLibraryClips(db, { approvedOnly: true })).map(({ id, kind, name }) => ({ id, kind, name }));
    return <ReelItem item={item} lang={lang} t={t} library={library} profile={profile} ideaId={piece?.ideaId ?? null} clip={clip} openers={openers} />;
  }

  const x = t.tabs;
  const libraryType = TEMPLATE_FOR_TAB[channel as keyof typeof TEMPLATE_FOR_TAB];
  const library = libraryType ? await listTemplates(db, { type: libraryType, approvedOnly: true }) : [];
  // A story can be made from your own video: it is uploaded here, like the clip of an existing Reel.
  const storyClip = channel === "story" ? await clipView(db, reelOf(item)) : null;
  const step = currentStep(item);
  const at = step === "done" ? POST_STEPS.length : POST_STEPS.indexOf(step);
  const platform = platformOf(channel);
  const names = channel === "blog" ? { ...x.steps, ...x.blogSteps } : channel === "story" ? { ...x.steps, ...x.storySteps } : x.steps;
  const language = item.language;
  const dir = textDirection(language);
  const brand = slideBrand(profile);
  const number = (value: number) => value.toLocaleString(uiLocale(lang));
  const hidden = <input type="hidden" name="itemId" value={item.id} />;
  const versioned = (
    <>
      {hidden}
      <input type="hidden" name="version" value={item.version} />
    </>
  );
  const image = item.image && <ImageFrame image={item.image} language={language} brand={brand} title={t.postImage.preview} />;

  /** What an answered step shows. */
  const answered: Record<PostStep, ReactNode> = {
    topic: (
      <p>
        <span className="rounded-full bg-cobalt/20 px-2 py-0.5 text-xs font-semibold">{item.goal && x.goals[item.goal as keyof typeof x.goals]}</span>
      </p>
    ),
    fetch: <p className="text-ink-soft">{item.article ? x.readDone.replace("{count}", number(item.article.length)) : x.noLink}</p>,
    angle: item.angle ? <p dir={dir}>{item.angle}</p> : <p className="text-ink-soft">{x.noViewGiven}</p>,
    draft: null,
    review: item.meta ? (
      <div dir={dir}>
        <p className="font-semibold">{item.meta.title}</p>
        <p className="mt-1 text-ink-soft">{item.meta.excerpt}</p>
        <details className="mt-2">
          <summary className="cursor-pointer">{t.articleBody}</summary>
          <Markdown source={item.draft ?? ""} className="mt-3 !text-base" />
        </details>
      </div>
    ) : (
      <p dir={dir} className="whitespace-pre-wrap break-words">
        {item.draft}
      </p>
    ),
    template: (
      <p className="text-ink-soft">
        {channel === "story"
          ? isStoryVideo(item)
            ? x.storyVideoDone
            : item.image?.photo
            ? x.storyPhotoDone
            : x.storyColoursDone
          : item.template === NO_IMAGE
            ? x.noImageChosen
            : item.image && t.postImage.kinds[item.image.kind]}
      </p>
    ),
    image: image ? <div className="max-w-sm">{image}</div> : <p className="text-ink-soft">{isStoryVideo(item) ? x.storyVideoDone : x.noImageChosen}</p>,
    publish: (
      <p>
        {x.sentDone}{" "}
        {piece && (
          <Link href={`/${lang}/ideas/${piece.ideaId}/content#post-${platform}`} className="font-semibold text-cobalt underline underline-offset-2">
            {x.openPost}
          </Link>
        )}
      </p>
    ),
  };

  /** The form of the step waiting for you. */
  const waiting = (id: PostStep): ReactNode => {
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
      case "draft":
        return (
          <ActionForm action={writeDraftAction}>
            {hidden}
            <SubmitButton pendingLabel={x.writing} className="btn-primary">
              {x.retryDraft}
            </SubmitButton>
          </ActionForm>
        );
      case "review":
        return (
          <>
            {/* Keyed by the version, so a new text shows in the box. */}
            <DraftEditor key={item.version} itemId={item.id} version={item.version} draft={item.draft!} meta={item.meta} language={language} ui={lang} t={t} />
            <ActionForm action={reviseDraftAction} resetOnSuccess className="mt-4 border-t border-mist pt-3">
              {versioned}
              <label className="label block" htmlFor="request">
                {x.feedback}
              </label>
              <textarea id="request" name="request" rows={2} maxLength={2000} dir="auto" className="field mt-1" placeholder={x.feedbackPlaceholder} />
              <div className="mt-2">
                <SubmitButton pendingLabel={x.writing}>{x.rewrite}</SubmitButton>
              </div>
            </ActionForm>
            {item.previousDraft !== null && (
              <ActionForm action={undoDraftAction} className="mt-2">
                {versioned}
                <SubmitButton pendingLabel={x.saving}>{x.undo}</SubmitButton>
              </ActionForm>
            )}
          </>
        );
      case "template":
        if (channel === "story") {
          return (
            <>
              <ActionForm action={chooseTemplateAction}>
                {hidden}
                <input type="hidden" name="template" value="cover" />
                <p className="mb-2">{x.storyAsk}</p>
                <label className="label block" htmlFor="photo">
                  {x.storyReference}
                </label>
                <input id="photo" type="file" name="photo" accept="image/jpeg,image/png,image/webp" className="mt-1 max-w-full text-sm" />
                <div className="mt-3">
                  <SubmitButton pendingLabel={x.working} className="btn-primary">
                    {x.storyMake}
                  </SubmitButton>
                  <SubmitButton name="ai" value="1" pendingLabel={x.working} className="btn-quiet ms-2">
                    {x.aiPicture}
                  </SubmitButton>
                  <p className="mt-1 text-xs text-ink-soft">{x.aiPictureNote}</p>
                </div>
              </ActionForm>
              <WebPhotos
                itemId={item.id}
                ui={lang}
                labels={{ search: x.webPhoto, searching: x.working, note: x.webPhotoNote, use: x.webPhotoUse, working: x.working }}
              />
              <div className="mt-5 border-t border-mist pt-4">
                <p className="mb-2">{x.storyVideo}</p>
                <ReelClipUpload itemId={item.id} clip={storyClip} language={lang} t={t} />
                {storyClip?.status === "ready" && (
                  <ActionForm action={useStoryVideoAction} className="mt-3">
                    {hidden}
                    <SubmitButton pendingLabel={x.working} className="btn-primary">
                      {x.storyUseVideo}
                    </SubmitButton>
                  </ActionForm>
                )}
              </div>
            </>
          );
        }
        return (
          <>
            <ActionForm action={chooseTemplateAction}>
              {hidden}
              <p className="mb-2">{x.templateAsk}</p>
              <label className="label block" htmlFor="photo">
                {x.reference}
              </label>
              <input id="photo" type="file" name="photo" accept="image/jpeg,image/png,image/webp" className="mt-1 max-w-full text-sm" />
              <div className="mt-3 flex flex-wrap gap-2">
                {IMAGE_KINDS.map((kind) => (
                  <SubmitButton
                    key={kind}
                    name="template"
                    value={kind}
                    pendingLabel={x.working}
                    className={kind === suggestImage(platform as "linkedin" | "telegram" | "website" | "story", itemContent(item)).kind ? "btn-primary" : "btn-quiet"}
                  >
                    {t.postImage.kinds[kind]}
                  </SubmitButton>
                ))}
                <SubmitButton name="ai" value="1" pendingLabel={x.working} className="btn-quiet">
                  {x.aiPicture}
                </SubmitButton>
              </div>
              <p className="mt-1 text-xs text-ink-soft">{x.aiPictureNote}</p>
            </ActionForm>
            <ActionForm action={chooseTemplateAction} className="mt-2">
              {hidden}
              <input type="hidden" name="template" value={NO_IMAGE} />
              <SubmitButton pendingLabel={x.working}>{x.noImage}</SubmitButton>
            </ActionForm>
          </>
        );
      case "image":
        return (
          <>
            <div className="max-w-sm">{image}</div>
            <PostImageEditor
              key={JSON.stringify(item.image)}
              platform={platform as "linkedin" | "telegram" | "website" | "story"}
              content={{ ...itemContent(item), image: item.image! }}
              hidden={hidden}
              dirty={false}
              language={language}
              brand={brand}
              t={t}
              saveAction={saveItemImageAction}
              removeAction={removeItemImageAction}
            />
            {item.channel !== "story" || item.image?.kind === "cover" ? (
              <ActionForm action={aiItemPictureAction} className="mt-3">
                {hidden}
                <SubmitButton pendingLabel={x.working}>{x.aiPicture}</SubmitButton>
                <span className="ms-2 text-xs text-ink-soft">{x.aiPictureNote}</span>
              </ActionForm>
            ) : null}
            {libraryType && (
              <div className="mt-3">
                <p className="label">{t.templates.use}</p>
                {library.length === 0 ? (
                  <p className="mt-1 text-ink-soft">
                    {t.templates.useNone}{" "}
                    <Link href={`/${lang}/templates`} className="underline underline-offset-2 hover:text-cobalt">
                      {t.templates.useOpen}
                    </Link>
                  </p>
                ) : (
                  <ActionForm action={useTemplateAction} className="mt-1 flex flex-wrap items-center gap-2">
                    {hidden}
                    <select name="templateId" className="field w-auto" aria-label={t.templates.use}>
                      {library.map((template) => (
                        <option key={template.id} value={template.id}>
                          {template.name}
                        </option>
                      ))}
                    </select>
                    <SubmitButton pendingLabel={x.working}>{t.templates.useButton}</SubmitButton>
                  </ActionForm>
                )}
              </div>
            )}
            <ActionForm action={reviseImageAction} resetOnSuccess className="mt-3">
              {hidden}
              <label className="label block" htmlFor="request">
                {x.imageFeedback}
              </label>
              <textarea id="request" name="request" rows={2} maxLength={2000} dir="auto" className="field mt-1" placeholder={x.feedbackPlaceholder} />
              <div className="mt-2">
                <SubmitButton pendingLabel={x.working}>{x.rewrite}</SubmitButton>
              </div>
            </ActionForm>
            <ActionForm action={approveImageAction} className="mt-3">
              {hidden}
              <SubmitButton pendingLabel={x.saving} className="btn-primary">
                {x.useImage}
              </SubmitButton>
            </ActionForm>
          </>
        );
      case "publish":
        return (
          <ActionForm action={sendItemAction}>
            {hidden}
            <p className="mb-2 text-ink-soft">{x.publishHint}</p>
            <SubmitButton pendingLabel={x.sending} className="btn-primary">
              {x.send}
            </SubmitButton>
          </ActionForm>
        );
    }
  };

  return (
    <>
      <Link href={`/${lang}/studio/${channel}`} className="text-sm text-ink-soft underline underline-offset-2 hover:text-cobalt">
        {x.back} · {t.news.channels[channel]}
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
        {stepsFor(channel as Exclude<typeof channel, "carousel" | "reels">).map((id) => {
          const index = POST_STEPS.indexOf(id);
          // Writing the post has no form of its own once there is a text: reviewing it is the next step.
          if (id === "draft" && index < at) return null;
          // With no image chosen there is no image step to show.
          if (id === "image" && item.template === NO_IMAGE) return null;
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
