import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { IdeaMap } from "@/components/idea-map";
import { ImageFrame } from "@/components/post-image-editor";
import { ManagerNote } from "@/components/manager-note";
import { PieceEditor } from "@/components/piece-editor";
import { PostTabs, type PostTab } from "@/components/post-tabs";
import { RemovePiece } from "@/components/remove-piece";
import { latestVerdicts } from "@/lib/agents/team";
import { VideoEditor, type EditorVideo } from "@/components/video-editor";
import { recentPosts } from "@/lib/duplicate";
import { approvedLanguages, canDeleteLive, getPieces, ideaForContentPage, publishState, videoState } from "@/lib/content";
import { localize } from "@/lib/i18n";
import { textDirection, type Language } from "@/lib/language";
import { articleUrl, displayName, headline, instagramLabel } from "@/lib/profile";
import { slideBrand } from "@/lib/slides";
import { readyPage } from "@/lib/view";
import { isPlatform, isVideoPlatform, platformLabel, PLATFORMS, type Platform } from "@/lib/platforms";
import { PUBLISHERS } from "@/lib/publishers";
import { getScenario, getSibling } from "@/lib/studio";
import { localTimeValue, schedulesFor, type Schedule } from "@/lib/schedule";
import { scheduleLabel } from "@/lib/schedule-time";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ContentPage({ params }: { params: Promise<{ lang: string; id: string }> }) {
  const { lang: param, id } = await params;
  const { ui: lang, db, view, languages: contentLanguages, profile } = await readyPage(param);
  if (!UUID.test(id)) notFound();

  const idea = await ideaForContentPage(db, id);
  if (!idea) notFound();
  const sibling = await getSibling(db, idea);
  // The language switches keep the same id in the address, so send it to the version on screen.
  if (idea.language !== view && sibling?.language === view) redirect(`/${lang}/ideas/${sibling.id}/content`);

  // lang is the interface language; language is the one this idea is written in.
  const language: Language = idea.language;
  const t = localize(lang, contentLanguages, language);
  const brandFor = (slug?: string) => ({
    name: displayName(profile, language),
    headline: headline(profile, language),
    instagram: instagramLabel(profile).replace(/^@/, ""),
    slides: slideBrand(profile),
    websiteUrl: profile.websiteUrl,
    articleUrl: slug ? articleUrl(profile, language, slug) : null,
  });
  const approved = await approvedLanguages(db, idea);
  const ready = approved.length > 0;
  const pieces = await getPieces(db, id);
  const otherPieces = sibling ? await getPieces(db, sibling.id) : [];
  const schedules = await schedulesFor(db, pieces.map((piece) => piece.id));
  const scheduleView = (row: Schedule | undefined) =>
    row ? { status: row.status, version: row.version, value: localTimeValue(row.at), label: scheduleLabel(row.at, lang), error: row.error } : null;
  const scenario = await getScenario(db, id);
  const verdicts = await latestVerdicts(db, pieces.map((piece) => piece.id));
  const origins = { ai: t.originAi, edit: t.originEdit, "ai-change": t.originAiChange, restore: t.originRestore };
  // Posts first, then videos, each in the order of the platform list.
  const editors = await Promise.all(
    pieces
      .filter((piece) => isPlatform(piece.platform))
      .sort((a, b) => PLATFORMS.indexOf(a.platform as Platform) - PLATFORMS.indexOf(b.platform as Platform))
      .map(async (piece) => {
        const platform = piece.platform as Platform;
        const other = otherPieces.find((candidate) => candidate.platform === piece.platform);
        let video: EditorVideo | null = null;
        if (isVideoPlatform(platform)) {
          const state = await videoState(db, piece.id, platform, language, piece.current.content);
          video = {
            clip: state.clip && {
              id: state.clip.id,
              status: state.clip.status,
              stage: state.clip.stage,
              progress: state.clip.progress,
              error: state.clip.error,
              stopped: state.clip.stopped,
              duration: state.clip.duration,
              originalName: state.clip.originalName,
              phrases: state.clip.phrases,
              silences: state.clip.silences ?? [],
            },
            otherClips: state.otherClips.map(({ id, originalName, duration }) => ({ id, originalName, duration })),
            render: state.render && {
              status: state.render.status,
              progress: state.render.progress,
              error: state.render.error,
              stopped: state.render.stopped,
            },
            problem: state.problem,
          };
        }
        // Your latest live posts on this network, so the ready check notices a repeat.
        const recent = await recentPosts(db, platform, language, idea.id);
        return { piece, platform, other, video, recent };
      }),
  );

  return (
    <>
      <Link href={`/${lang}`} className="text-sm font-medium text-cobalt underline-offset-4 hover:underline">
        {t.backToIdeas}
      </Link>
      {/* The map stays in view on every step, as on the scenario page, so you always see where this idea is. */}
      <IdeaMap db={db} ui={lang} t={t} languages={contentLanguages} view={view} idea={idea} sibling={sibling} here="content" />

      <h1 className="mt-6 font-display text-3xl font-semibold">{t.contentTitle}</h1>
      <p className="mt-1 font-medium text-ink-soft" lang={language} dir={textDirection(language)}>
        {idea.title}
      </p>
      <p className="mt-3 max-w-xl text-ink-soft">{t.contentIntro}</p>

      {!ready && pieces.length === 0 && (
        <p role="status" className="mt-6 rounded-lg border-s-4 border-amber bg-paper p-4 text-sm">
          {t.contentNotReady}
        </p>
      )}

      {editors.length > 0 && (
        <PostTabs
          label={t.contentTitle}
          tabs={[
            ...editors.map(({ piece, platform }) => {
              const state = publishState(piece.publication);
              const tone: PostTab["tone"] =
                state === "posted" ? "posted" : schedules.get(piece.id)?.status === "waiting" ? "scheduled" : "draft";
              return { key: platform, label: platformLabel(platform, lang), tone };
            }),
          ]}
          panels={[
            ...editors.map(({ piece, platform, other, video, recent }) => {
          const editorPiece = {
            id: piece.id,
            platform,
            version: piece.currentVersion,
            content: piece.current.content,
            state: publishState(piece.publication),
            postedVersion: piece.publication?.version ?? null,
            postUrl: piece.publication?.url ?? null,
            error: piece.publication?.error ?? null,
            scenarioMoved: scenario !== null && scenario.currentVersion !== piece.current.scenarioVersion,
            connected: PUBLISHERS[platform].missingSettings().length === 0,
            otherPosted: other ? publishState(other.publication) === "posted" : null,
            schedule: scheduleView(schedules.get(piece.id)),
            history: piece.versions.map((version) => ({
                    version: version.version,
                    originLabel: origins[version.origin],
            })),
          };
          // The manager's note is about the draft it checked, so it shows only while that version is on screen.
          const verdict = verdicts.get(piece.id);
          const note = verdict && verdict.version === piece.currentVersion && (
            <ManagerNote verdict={verdict} language={lang} t={t} />
          );
          return (
            <div key={`${piece.id}-${piece.currentVersion}`} className="space-y-2">
              {note}
              {video && piece.current.content.image && (
                // The cover made in the Reels tab, shown as it will look.
                <div className="max-w-[12rem]">
                  <p className="label">{t.tabs.reelSteps.cover}</p>
                  <ImageFrame image={piece.current.content.image} language={language} brand={slideBrand(profile)} title={t.tabs.reelSteps.cover} />
                </div>
              )}
              {video ? (
                <VideoEditor
                  piece={editorPiece}
                  video={video}
                  sources={idea.sources}
                  recent={recent}
                  taken={Object.fromEntries(
                    editors.filter((other) => isVideoPlatform(other.platform)).map((other) => [other.platform, publishState(other.piece.publication) !== "draft" && publishState(other.piece.publication) !== "failed"]),
                  )}
                  language={lang}
                  contentLanguage={language}
                  t={t}
                />
              ) : (
                <PieceEditor
                  language={lang}
                  contentLanguage={language}
                  brand={brandFor(piece.current.content.slug)}
                  sources={idea.sources}
                  recent={recent}
                  t={t}
                  piece={editorPiece}
                />
              )}
              <RemovePiece
                pieceId={piece.id}
                platform={platform}
                state={editorPiece.state}
                canDeleteLive={canDeleteLive(PUBLISHERS[platform], piece.publication)}
                language={lang}
                t={t}
              />
            </div>
          );
            }),
          ]}
        />
      )}
    </>
  );
}
