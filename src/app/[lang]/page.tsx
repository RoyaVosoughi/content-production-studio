import Link from "next/link";
import { ScoutProgress } from "@/components/scout-progress";
import { WaitingWork } from "@/components/waiting-work";
import { StudioTabs } from "@/components/studio-tabs";
import { scoutProgressText } from "@/lib/i18n";
import { currentScoutJob } from "@/lib/scout-job";
import { getBrandKit } from "@/lib/studio";
import { readyPage } from "@/lib/view";

export const dynamic = "force-dynamic";

/** The studio's first page: one question. The map of the team opens on its own page once you ask. */
export default async function StudioPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang: param } = await params;
  const { ui: lang, t, view, db, profile, languages } = await readyPage(param);
  const job = currentScoutJob();
  const kit = await getBrandKit(db, view);
  const brandReady = !kit.isDraft;

  const missingKeys = [
    ...(process.env.GEMINI_API_KEY || process.env.OPENROUTER_API_KEY
      ? []
      : ["GEMINI_API_KEY"]),
    ...(process.env.TAVILY_API_KEY ? [] : ["TAVILY_API_KEY"]),
  ];

  return (
    <>
      {!brandReady && (
        <section
          className="mb-8 rounded-xl border-s-4 border-cobalt bg-paper p-5 md:p-6"
          data-welcome
        >
          <h1 className="font-display text-3xl font-semibold leading-tight">
            {t.welcomeTitle.replace("{name}", profile.name)}
          </h1>
          <p className="mt-3 max-w-2xl">{t.welcomeIntro}</p>
          <ol className="mt-4 max-w-2xl list-decimal space-y-1 ps-5 text-sm text-ink-soft">
            <li>{t.welcomeStep1}</li>
            <li>{t.welcomeStep2}</li>
            <li>{t.welcomeStep3}</li>
          </ol>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Link href={`/${lang}/scout#brand`} className="btn btn-primary">
              {t.welcomeStart}
            </Link>
            <Link
              href={`/${lang}/guide`}
              className="text-sm font-medium text-cobalt underline-offset-4 hover:underline"
            >
              {t.guideLink}
            </Link>
          </div>
        </section>
      )}
      <ScoutProgress initial={job} text={scoutProgressText(t)} />
      <Link
        href={`/${lang}/scout`}
        className="mb-6 block rounded-xl border border-mist p-4 text-sm font-medium text-cobalt hover:border-cobalt hover:bg-paper"
        data-news-link
      >
        {t.newsLink}
      </Link>
      <StudioTabs db={db} ui={lang} t={t} view={view} />
      <h1 className="mt-2 font-display text-4xl font-semibold leading-tight md:text-5xl">
        {t.askTitle}
      </h1>
      <p className="mt-3 text-sm">
        <Link
          href={`/${lang}/map`}
          className="text-ink-soft underline underline-offset-2 hover:text-cobalt"
        >
          {t.askOpenMap}
        </Link>
      </p>

      <Link
        href={`/${lang}/video`}
        className="mt-4 block rounded-xl border border-mist p-4 text-sm font-medium text-cobalt hover:border-cobalt hover:bg-paper"
        data-video-link
      >
        {t.videoStudio.homeLink}
      </Link>

      <WaitingWork db={db} languages={languages} view={view} ui={lang} t={t} />

      {missingKeys.length > 0 && (
        <div
          role="status"
          className="mt-6 rounded-lg border-s-4 border-amber bg-paper p-4 text-sm"
        >
          <p className="font-semibold">{t.setupTitle}</p>
          <p
            dir="ltr"
            className="mt-1 text-start font-[family-name:var(--font-jetbrains)]"
          >
            {missingKeys.join(", ")}
          </p>
        </div>
      )}
    </>
  );
}
