import Link from "next/link";
import type { Db } from "@/lib/db/client";
import type { Strings } from "@/lib/i18n";
import {
  textDirection,
  uiLocale,
  type Language,
  type UiLanguage,
} from "@/lib/language";
import { loadMap } from "@/lib/map";
import { platformLabel } from "@/lib/platforms";

/**
 * Posts written but not live yet, on the first page, each a link straight to where you pick it up.
 */
export async function WaitingWork({
  db,
  languages,
  view,
  ui,
  t,
}: {
  db: Db;
  languages: readonly Language[];
  view: Language;
  ui: UiLanguage;
  t: Strings;
}) {
  const map = await loadMap(db, languages, view);
  const posts = map.pieces.filter(
    (piece) => piece.idea.language === view && piece.state !== "posted",
  );
  const byIdea = new Map<
    string,
    { idea: (typeof posts)[number]["idea"]; posts: typeof posts }
  >();
  for (const piece of posts) {
    const entry = byIdea.get(piece.idea.id) ?? { idea: piece.idea, posts: [] };
    entry.posts.push(piece);
    byIdea.set(piece.idea.id, entry);
  }
  if (byIdea.size === 0) return null;
  const number = (value: number) => value.toLocaleString(uiLocale(ui));

  return (
    <section
      className="mt-10"
      aria-labelledby="waiting-title"
      data-waiting-work
    >
      <h2 id="waiting-title" className="font-display text-2xl font-semibold">
        {t.waitingWork.title}
      </h2>
      <p className="mt-1 text-sm text-ink-soft">{t.waitingWork.hint}</p>
      <div className="mt-4 space-y-3">
        {byIdea.size > 0 && (
          <div className="rounded-xl bg-paper p-4 md:p-5">
            <h3 className="label">
              {t.waitingWork.posts.replace("{count}", number(posts.length))}
            </h3>
            <ul className="mt-2 divide-y divide-mist">
              {[...byIdea.values()].map(({ idea, posts: own }) => (
                <li key={idea.id} className="py-3">
                  <Link
                    href={`/${ui}/ideas/${idea.id}/content`}
                    className="font-medium hover:text-cobalt"
                  >
                    <bdi dir={textDirection(idea.language)}>{idea.title}</bdi>
                  </Link>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {own.map((piece) => (
                      <Link
                        key={piece.id}
                        href={`/${ui}/ideas/${idea.id}/content#post-${piece.platform}`}
                        className={`rounded-full px-3 py-1 text-xs font-semibold ${piece.state === "scheduled" ? "bg-amber/20 text-amber-deep" : "bg-cobalt/20 text-periwinkle"} hover:underline`}
                      >
                        {platformLabel(piece.platform, ui)}
                        {piece.state === "scheduled" && ` · ${t.mapScheduled}`}
                      </Link>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
