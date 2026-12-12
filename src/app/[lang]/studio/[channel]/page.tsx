import Link from "next/link";
import { notFound } from "next/navigation";
import { startItemAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { StudioTabs } from "@/components/studio-tabs";
import { textDirection, uiLocale } from "@/lib/language";
import { isNewsChannel } from "@/lib/news-channels";
import { listItems, listQueue, type StudioItem } from "@/lib/pipeline";
import { carouselStep, currentStep, reelStep } from "@/lib/pipeline-steps";
import { readyPage } from "@/lib/view";

export const dynamic = "force-dynamic";

/** One tab: its queue from the Scout, your own idea, and what is being made. */
export default async function TabPage({
  params,
}: {
  params: Promise<{ lang: string; channel: string }>;
}) {
  const { lang: param, channel } = await params;
  if (!isNewsChannel(channel)) notFound();
  const { ui: lang, t, view, db } = await readyPage(param);
  const x = t.tabs;
  const built = channel;
  const [queue, items] = await Promise.all([
    listQueue(db, view, channel),
    listItems(db, view, built),
  ]);
  const open = items.filter((item) => !item.pieceId);
  const sent = items.filter((item) => item.pieceId);
  const names: Record<string, string> =
    channel === "blog"
      ? { ...x.steps, ...x.blogSteps }
      : channel === "carousel"
        ? { ...x.steps, ...x.carouselSteps }
        : channel === "reels"
          ? { ...x.steps, ...x.reelSteps }
          : channel === "story"
            ? { ...x.steps, ...x.storySteps }
            : x.steps;

  const row = (item: StudioItem) => {
    const step =
      item.channel === "reels"
        ? reelStep(item)
        : item.channel === "carousel"
          ? carouselStep(item)
          : currentStep(item);
    return (
      <li key={item.id}>
        <Link
          href={`/${lang}/studio/${channel}/${item.id}`}
          className="block rounded-xl border border-mist bg-paper p-4 hover:border-cobalt"
        >
          <span
            className="block font-medium"
            dir={textDirection(item.language)}
          >
            {item.topic}
          </span>
          <span className="mt-1 block text-sm text-ink-soft">
            {step === "done"
              ? x.sentDone
              : x.next.replace("{step}", names[step])}
          </span>
        </Link>
      </li>
    );
  };

  return (
    <>
      <h1 className="mb-4 font-display text-4xl font-semibold leading-tight">
        {t.news.channels[channel]}
      </h1>
      <StudioTabs db={db} ui={lang} t={t} view={view} here={channel} />

      <ActionForm
        action={startItemAction}
        resetOnSuccess
        className="rounded-xl border border-mist p-4"
      >
        <input type="hidden" name="ui" value={lang} />
        <input type="hidden" name="channel" value={built} />
        <input type="hidden" name="language" value={view} />
        <label className="label block" htmlFor="own">
          {x.own}
        </label>
        <textarea
          id="own"
          name="input"
          rows={2}
          maxLength={2000}
          dir="auto"
          className="field mt-1"
          placeholder={x.ownPlaceholder}
        />
        <div className="mt-3 flex justify-end">
          <SubmitButton pendingLabel={x.starting} className="btn-primary">
            {x.startOwn}
          </SubmitButton>
        </div>
      </ActionForm>

      {open.length > 0 && (
        <section className="mt-8">
          <h2 className="font-semibold">{x.inProgress}</h2>
          <ul className="mt-2 space-y-2">{open.map(row)}</ul>
        </section>
      )}

      <section className="mt-8" data-queue>
        <h2 className="font-semibold">{x.queue}</h2>
        {queue.length === 0 ? (
          <p className="mt-2 text-sm text-ink-soft">
            {x.queueEmpty}{" "}
            <Link
              href={`/${lang}/scout`}
              className="font-semibold text-cobalt underline underline-offset-2"
            >
              {x.toScout}
            </Link>
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {queue.map((news) => (
              <li key={news.id} className="rounded-xl border border-mist p-4">
                <div dir={textDirection(news.language)}>
                  <p className="font-medium">{news.title}</p>
                  <p className="mt-1 text-sm text-ink-soft">{news.summary}</p>
                </div>
                <p className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
                  <a
                    href={news.url}
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-2 hover:text-cobalt"
                  >
                    <bdi>{new URL(news.url).hostname}</bdi>
                  </a>
                  <span>
                    {t.news.importance.replace(
                      "{value}",
                      news.importance.toLocaleString(uiLocale(lang)),
                    )}
                  </span>
                </p>
                <ActionForm action={startItemAction} className="mt-2">
                  <input type="hidden" name="ui" value={lang} />
                  <input type="hidden" name="channel" value={built} />
                  <input type="hidden" name="newsId" value={news.id} />
                  <SubmitButton pendingLabel={x.starting}>
                    {x.startOwn}
                  </SubmitButton>
                </ActionForm>
              </li>
            ))}
          </ul>
        )}
      </section>

      {sent.length > 0 && (
        <section className="mt-8">
          <h2 className="font-semibold">{x.sentList}</h2>
          <ul className="mt-2 space-y-2">{sent.map(row)}</ul>
        </section>
      )}
    </>
  );
}
