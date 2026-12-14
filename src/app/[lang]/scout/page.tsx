import Link from "next/link";
import { collectNewsAction, reanalyseNewsAction, routeNewsAction, saveNewsEditAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { BrandSection } from "@/components/brand-section";
import { ScoutProgress } from "@/components/scout-progress";
import { scoutProgressText, type Strings } from "@/lib/i18n";
import { textDirection, uiLocale, type UiLanguage } from "@/lib/language";
import { latestApprovedPlan } from "@/lib/evaluation";
import { actionPlan, brandReady, listNews, type NewsFilter, type NewsItem } from "@/lib/news";
import { isNewsChannel, NEWS_CHANNELS, type NewsChannel } from "@/lib/news-channels";
import { currentScoutJob } from "@/lib/scout-job";
import { getBrandKit } from "@/lib/studio";
import { readyPage } from "@/lib/view";

export const dynamic = "force-dynamic";

const FILTERS: NewsFilter[] = ["all", "unrouted", "sent"];

function NewsCard({ item, ui, t }: { item: NewsItem; ui: UiLanguage; t: Strings }) {
  const n = t.news;
  const dir = textDirection(item.language);
  const channelName = (channel: string) => (isNewsChannel(channel) ? n.channels[channel] : channel);
  const date = item.publishedDate ? new Date(item.publishedDate) : null;
  return (
    <li className="rounded-xl border border-mist bg-paper p-4 md:p-5" data-news>
      <p className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
        <a href={item.url} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-cobalt" title={n.openSource}>
          <bdi>{new URL(item.url).hostname}</bdi>
        </a>
        <span>
          {date && !Number.isNaN(date.getTime()) && `${new Intl.DateTimeFormat(uiLocale(ui), { dateStyle: "medium" }).format(date)} · `}
          {n.importance.replace("{value}", item.importance.toLocaleString(uiLocale(ui)))}
        </span>
      </p>
      <div dir={dir}>
        <h3 className="mt-2 font-display text-xl font-semibold">{item.title}</h3>
        <p className="mt-1 text-sm">{item.summary}</p>
      </div>
      <p className="mt-2 text-sm text-ink-soft">
        <span className="label">{n.angle}</span> <bdi>{item.angle}</bdi>
      </p>
      <p className="mt-3 text-sm font-medium">{n.suggestion.replace("{channel}", channelName(item.suggested))}</p>

      <ActionForm action={routeNewsAction} className="mt-2">
        <input type="hidden" name="newsId" value={item.id} />
        <input type="hidden" name="ui" value={ui} />
        <div className="flex flex-wrap gap-2" role="group" aria-label={n.sendTo}>
          {NEWS_CHANNELS.map((channel) => {
            const queued = item.routes.includes(channel);
            return (
              <button
                key={channel}
                type="submit"
                name="channel"
                value={channel}
                aria-pressed={queued}
                className={`btn ${queued ? "btn-primary" : "btn-quiet"} ${!queued && item.suggested === channel ? "!border-cobalt" : ""}`}
              >
                {queued && <span aria-hidden>✓ </span>}
                {n.channels[channel]}
              </button>
            );
          })}
        </div>
      </ActionForm>

      {item.routes.length > 0 && (
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {item.routes.map((channel) => (
            <Link key={channel} href={`/${ui}/studio/${channel}`} className="font-semibold text-cobalt underline underline-offset-2">
              {n.openStudio.replace("{channel}", channelName(channel))}
            </Link>
          ))}
        </p>
      )}

      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-ink-soft hover:text-cobalt">{n.refine}</summary>
        <ActionForm action={reanalyseNewsAction} resetOnSuccess className="mt-3">
          <input type="hidden" name="newsId" value={item.id} />
          <label className="label block" htmlFor={`feedback-${item.id}`}>
            {n.feedbackLabel}
          </label>
          <textarea id={`feedback-${item.id}`} name="request" rows={2} maxLength={2000} dir="auto" className="field mt-1" placeholder={n.feedbackPlaceholder} />
          <div className="mt-2">
            <SubmitButton pendingLabel={n.regenerating}>{n.regenerate}</SubmitButton>
          </div>
        </ActionForm>
        {/* Keyed by the saved words, so a new analysis shows in the boxes. */}
        <ActionForm key={`${item.summary}\n${item.angle}`} action={saveNewsEditAction} className="mt-4 border-t border-mist pt-3">
          <input type="hidden" name="newsId" value={item.id} />
          <label className="label block" htmlFor={`summary-${item.id}`}>
            {n.summary}
          </label>
          <textarea id={`summary-${item.id}`} name="summary" rows={3} maxLength={2000} dir={dir} defaultValue={item.summary} className="field mt-1" />
          <label className="label mt-2 block" htmlFor={`angle-${item.id}`}>
            {n.angle}
          </label>
          <textarea id={`angle-${item.id}`} name="angle" rows={2} maxLength={1000} dir={dir} defaultValue={item.angle} className="field mt-1" />
          <div className="mt-2">
            <SubmitButton pendingLabel={n.saving}>{n.save}</SubmitButton>
          </div>
        </ActionForm>
      </details>
    </li>
  );
}

/** Step 1, before the studio: the week's news, analysed, and sent by you to each channel's queue. */
export default async function ScoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ lang: string }>;
  searchParams: Promise<{ show?: string; queue?: string; run?: string; kit?: string; saved?: string }>;
}) {
  const { lang: param } = await params;
  const { show, queue, run, kit: openKit, saved } = await searchParams;
  const { ui: lang, t, view, db, languages } = await readyPage(param);
  const n = t.news;
  const filter = FILTERS.find((value) => value === show) ?? "all";
  const channel: NewsChannel | undefined = filter === "sent" && queue && isNewsChannel(queue) ? queue : undefined;
  const [items, sent, plan, kit, approved] = await Promise.all([
    listNews(db, view, filter, channel),
    listNews(db, view, "sent"),
    actionPlan(db, view),
    getBrandKit(db, view),
    latestApprovedPlan(db, view),
  ]);
  const href = (next: NewsFilter, nextQueue?: NewsChannel) =>
    `/${lang}/scout${next === "all" ? "" : `?show=${next}${nextQueue ? `&queue=${nextQueue}` : ""}`}`;
  const tab = (active: boolean) => `rounded-full px-3 py-1 text-sm ${active ? "bg-cobalt/20 font-semibold text-ink" : "text-ink-soft hover:text-ink"}`;
  const planRows = (
    [
      [n.planStrong, plan.strong],
      [n.planWeak, plan.weak],
      [n.planFocus, plan.focus ? [plan.focus] : []],
    ] as const
  ).filter(([, values]) => values.length > 0);

  return (
    <>
      <h1 className="font-display text-4xl font-semibold leading-tight md:text-5xl">{n.title}</h1>
      <p className="mt-3 max-w-2xl text-ink-soft">{n.intro}</p>

      <div className="mt-6">
        <ScoutProgress key={run ?? "scout"} initial={currentScoutJob()} text={scoutProgressText(t)} />
      </div>

      <BrandSection db={db} ui={lang} t={t} view={view} languages={languages} open={openKit === "open"} saved={Boolean(saved)} />

      <ActionForm action={collectNewsAction} className="rounded-xl border border-mist p-4">
        <input type="hidden" name="language" value={view} />
        <input type="hidden" name="ui" value={lang} />
        <label className="label block" htmlFor="news-focus">
          {n.focusLabel}
        </label>
        <textarea id="news-focus" name="focus" rows={2} maxLength={2000} dir="auto" className="field mt-1" placeholder={n.focusPlaceholder} />
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <Link href={`/${lang}/scout?kit=open#sources`} className="text-sm text-ink-soft underline underline-offset-2 hover:text-cobalt">
            {n.sources}
          </Link>
          <SubmitButton pendingLabel={n.collecting} className="btn-primary" disabled={!brandReady(kit)}>
            {n.collect}
          </SubmitButton>
        </div>
      </ActionForm>

      <section className="mt-4 rounded-xl bg-paper p-4 text-sm" data-action-plan>
        <h2 className="font-semibold">{n.planTitle}</h2>
        {approved && (
          <div className="mt-2 rounded-lg border border-leaf/40 p-3" data-approved-plan>
            <p className="flex flex-wrap items-center justify-between gap-2 font-medium text-leaf">
              <span>
                {n.approvedPlan
                  .replace("{from}", new Intl.DateTimeFormat(uiLocale(lang), { dateStyle: "medium" }).format(approved.periodFrom))
                  .replace("{to}", new Intl.DateTimeFormat(uiLocale(lang), { dateStyle: "medium" }).format(new Date(approved.periodTo.getTime() - 1)))}
              </span>
              <Link href={`/${lang}/evaluation`} className="text-sm font-normal text-cobalt underline underline-offset-2">
                {n.approvedPlanOpen}
              </Link>
            </p>
            <dl className="mt-2 space-y-1">
              {(
                [
                  [t.evaluation.planGood, approved.content.good],
                  [t.evaluation.planWeak, approved.content.weak],
                  [t.evaluation.planFocus, approved.content.focus],
                ] as const
              )
                .filter(([, values]) => values.length > 0)
                .map(([name, values]) => (
                  <div key={name}>
                    <dt className="label">{name}</dt>
                    <dd>
                      <ul className="list-disc ps-5">
                        {values.map((value) => (
                          <li key={value}>
                            <bdi>{value}</bdi>
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                ))}
            </dl>
          </div>
        )}
        {planRows.length > 0 ? (
          <dl className="mt-2 space-y-1">
            {planRows.map(([name, values]) => (
              <div key={name} className="flex flex-wrap gap-x-2">
                <dt className="label">{name}</dt>
                <dd>
                  <bdi>{values.join(" · ")}</bdi>
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          !approved && <p className="mt-1 text-ink-soft">{n.planEmpty}</p>
        )}
      </section>

      <nav className="mt-8 flex flex-wrap gap-1 border-b border-mist pb-2">
        {FILTERS.map((value) => (
          <Link key={value} href={href(value)} aria-current={value === filter ? "page" : undefined} className={tab(value === filter)}>
            {n[value]}
          </Link>
        ))}
      </nav>
      {filter === "sent" && (
        <nav className="mt-2 flex flex-wrap gap-1">
          <Link href={href("sent")} className={tab(!channel)}>
            {n.anyQueue}
          </Link>
          {NEWS_CHANNELS.map((value) => (
            <Link key={value} href={href("sent", value)} className={tab(value === channel)}>
              {n.channels[value]} ({sent.filter((item) => item.routes.includes(value)).length.toLocaleString(uiLocale(lang))})
            </Link>
          ))}
        </nav>
      )}

      {items.length === 0 ? (
        <p className="mt-6 text-sm text-ink-soft">{n.emptyList}</p>
      ) : (
        <ul className="mt-4 space-y-4">
          {items.map((item) => (
            <NewsCard key={item.id} item={item} ui={lang} t={t} />
          ))}
        </ul>
      )}
    </>
  );
}
