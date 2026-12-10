import Link from "next/link";
import type { Db } from "@/lib/db/client";
import type { Strings } from "@/lib/i18n";
import { uiLocale, type Language, type UiLanguage } from "@/lib/language";
import { NEWS_CHANNELS, type NewsChannel } from "@/lib/news-channels";
import { listQueue } from "@/lib/pipeline";

/** The Studio's tabs, one per channel, each with how many Scout items wait in its queue. */
export async function StudioTabs({ db, ui, t, view, here }: { db: Db; ui: UiLanguage; t: Strings; view: Language; here?: NewsChannel }) {
  const counts = await Promise.all(NEWS_CHANNELS.map(async (channel) => (await listQueue(db, view, channel)).length));
  return (
    <nav aria-label={t.tabs.choose} className="mb-8" data-studio-tabs>
      {!here && (
        <>
          <h2 className="font-display text-2xl font-semibold">{t.tabs.choose}</h2>
          <p className="mb-3 mt-1 text-sm text-ink-soft">{t.tabs.chooseHint}</p>
        </>
      )}
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {NEWS_CHANNELS.map((channel, index) => (
          <li key={channel}>
            <Link
              href={`/${ui}/studio/${channel}`}
              aria-current={channel === here ? "page" : undefined}
              className={`block rounded-xl border p-3 hover:border-cobalt hover:bg-paper ${channel === here ? "border-cobalt bg-paper" : "border-mist"}`}
            >
              <span className="block font-semibold">{t.news.channels[channel]}</span>
              <span className="block text-xs text-ink-soft">
                {t.tabs.waiting.replace("{count}", counts[index].toLocaleString(uiLocale(ui)))}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
