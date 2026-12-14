import Link from "next/link";
import { cancelScheduleAction, chooseTimeAction, saveWeekPlanAction, scheduleWeekAction, schedulePostAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { loadWeek } from "@/lib/calendar";
import type { Strings } from "@/lib/i18n";
import { textDirection, uiLocale, type UiLanguage } from "@/lib/language";
import { isPlatform, platformLabel, TEXT_PLATFORMS } from "@/lib/platforms";
import type { ReadyPost, Slot } from "@/lib/plan-week";
import { localTimeValue } from "@/lib/schedule";
import { scheduleLabel } from "@/lib/schedule-time";
import { readyPage } from "@/lib/view";
import { ideasToWrite } from "@/lib/weekly";

export const dynamic = "force-dynamic";

const MAX_WEEKS_AHEAD = 12;

function dateLabel(date: Date, ui: UiLanguage) {
  const locale = ui === "fa" ? `${uiLocale(ui)}-u-ca-gregory` : uiLocale(ui);
  return new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "short" }).format(date);
}

/** A date-and-time box with one button, to schedule or move a post. */
function TimeForm({ pieceId, version, at, label, t, choose = false, ui }: { pieceId: string; version: number; at: Date; label: string; t: Strings; choose?: boolean; ui?: UiLanguage }) {
  return (
    <ActionForm action={choose ? chooseTimeAction : schedulePostAction} className="flex flex-wrap items-center gap-2">
      {choose && <input type="hidden" name="ui" value={ui} />}
      <input type="hidden" name="pieceId" value={pieceId} />
      <input type="hidden" name="version" value={version} />
      <input type="datetime-local" name="at" defaultValue={localTimeValue(at)} aria-label={t.calendar.time} className="field w-auto py-1 text-sm" dir="ltr" />
      <SubmitButton pendingLabel={t.saving} className="btn-quiet">
        {label}
      </SubmitButton>
    </ActionForm>
  );
}

function SlotCard({ slot, ui, t }: { slot: Slot; ui: UiLanguage; t: Strings }) {
  const c = t.calendar;
  const head = (badge: string, tone: string) => (
    <p className="flex flex-wrap items-center gap-2 text-sm">
      <span className="font-semibold">{platformLabel(slot.platform, ui)}</span>
      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>{badge}</span>
    </p>
  );
  if (slot.kind === "empty") {
    return (
      <div className="rounded-lg border border-dashed border-mist p-3" data-slot="empty">
        {head(scheduleLabel(slot.at, ui), "bg-mist text-ink-soft")}
        <p className="mt-1 text-sm text-ink-soft">
          {c.empty}{" "}
          <a href="#ideas" className="text-cobalt underline underline-offset-2">
            {c.writeMore}
          </a>
        </p>
      </div>
    );
  }
  const post = slot.post;
  const title = (
    <Link href={`/${ui}/ideas/${post.ideaId}/content#post-${post.platform}`} className="mt-1 block font-medium hover:text-cobalt">
      <bdi>{post.title}</bdi>
    </Link>
  );
  if (slot.kind === "suggested") {
    return (
      <div className="rounded-lg border border-cobalt p-3" data-slot="suggested">
        {head(c.suggested, "bg-cobalt/20 text-periwinkle")}
        {title}
        <div className="mt-2">
          <TimeForm pieceId={post.pieceId} version={slot.post.version} at={slot.at} label={c.chooseTime} t={t} choose ui={ui} />
        </div>
      </div>
    );
  }
  const fixed = slot.post;
  return (
    <div className={`rounded-lg border-s-4 bg-canvas p-3 ${fixed.state === "posted" ? "border-leaf" : "border-sky"}`} data-slot={fixed.state}>
      {head(fixed.state === "posted" ? `${c.live} · ${scheduleLabel(fixed.at, ui)}` : `${c.scheduled} · ${scheduleLabel(fixed.at, ui)}`, fixed.state === "posted" ? "bg-leaf/20 text-leaf" : "bg-sky/20 text-sky")}
      {title}
      {fixed.state === "posted" && (
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {fixed.url ? (
            <a href={fixed.url} target="_blank" rel="noreferrer" className="text-cobalt underline underline-offset-2" data-post-link>
              {c.viewPost}
            </a>
          ) : (
            <span className="text-ink-soft">{c.noLink}</span>
          )}
          <Link href={`/${ui}/results`} className="text-cobalt underline underline-offset-2">
            {c.seeNumbers}
          </Link>
        </p>
      )}
      {fixed.state === "scheduled" && fixed.version && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <TimeForm pieceId={fixed.pieceId} version={fixed.version} at={fixed.at} label={c.move} t={t} />
          <ActionForm action={cancelScheduleAction}>
            <input type="hidden" name="pieceId" value={fixed.pieceId} />
            <SubmitButton pendingLabel={t.saving} className="btn-quiet">
              {c.cancel}
            </SubmitButton>
          </ActionForm>
        </div>
      )}
    </div>
  );
}

/**
 * The weekly calendar: your pattern, the posts that fit it this week, and what's already scheduled
 * or live. Planning is plain code; nothing goes out until you schedule it.
 */
export default async function CalendarPage({
  params,
  searchParams,
}: {
  params: Promise<{ lang: string }>;
  searchParams: Promise<{ week?: string }>;
}) {
  const { lang: param } = await params;
  const { week: weekParam } = await searchParams;
  const { ui: lang, t, db, view } = await readyPage(param);
  const c = t.calendar;
  const week = Math.max(0, Math.min(MAX_WEEKS_AHEAD, Math.round(Number(weekParam)) || 0));
  const firstDay = lang === "fa" ? 6 : 1;
  const [{ plan, days, unplaced }, waitingIdeas] = await Promise.all([loadWeek(db, view, firstDay, week), ideasToWrite(db, view, 3)]);
  const slots = days.flatMap((day) => day.slots);
  const suggestions = slots.filter((slot) => slot.kind === "suggested").length;
  const emptySlots = slots.filter((slot) => slot.kind === "empty").length;
  const booked = slots.filter((slot) => slot.kind === "fixed").length;
  const today = new Date();
  const list = (items: string[]) => items.join(lang === "fa" ? "، " : ", ");
  /** Channels the pattern wanted on a day whose slot time has gone by with nothing posted on them. */
  const passedChannels = (date: Date, onDay: Slot[]) => {
    const [hour, minute] = plan.time.split(":").map(Number);
    if (new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute) > today) return [];
    return plan.days[date.getDay()].filter(isPlatform).filter((platform) => !onDay.some((slot) => slot.platform === platform));
  };
  const weekdays = Array.from({ length: 7 }, (_, offset) => (firstDay + offset) % 7);
  const weekdayName = (day: number) =>
    new Intl.DateTimeFormat(uiLocale(lang), { weekday: "long" }).format(new Date(2024, 0, 7 + day));
  const nextUnplaced = (post: ReadyPost) => {
    const [hour, minute] = plan.time.split(":").map(Number);
    const at = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, hour, minute);
    return <TimeForm pieceId={post.pieceId} version={post.version} at={at} label={c.chooseTime} t={t} choose ui={lang} />;
  };

  return (
    <>
      <h1 className="font-display text-4xl font-semibold leading-tight md:text-5xl">{c.title}</h1>
      <p className="mt-3 max-w-2xl text-ink-soft">{c.intro}</p>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        <Link
          href={`/${lang}/calendar?week=${week - 1}`}
          aria-disabled={week === 0}
          className={`btn btn-quiet ${week === 0 ? "pointer-events-none opacity-40" : ""}`}
        >
          {c.previous}
        </Link>
        <Link href={`/${lang}/calendar`} className="btn btn-quiet" aria-current={week === 0 ? "page" : undefined}>
          {c.thisWeek}
        </Link>
        <Link
          href={`/${lang}/calendar?week=${week + 1}`}
          aria-disabled={week === MAX_WEEKS_AHEAD}
          className={`btn btn-quiet ${week === MAX_WEEKS_AHEAD ? "pointer-events-none opacity-40" : ""}`}
        >
          {c.next}
        </Link>
      </div>

      <div className="mt-6 rounded-xl bg-paper p-4 md:p-5">
        {suggestions > 0 ? (
          <ActionForm action={scheduleWeekAction} className="flex flex-wrap items-center gap-3">
            <input type="hidden" name="language" value={view} />
            <input type="hidden" name="firstDay" value={firstDay} />
            <input type="hidden" name="week" value={week} />
            <SubmitButton pendingLabel={c.schedulingAll} className="btn-primary">
              {c.scheduleAll} ({suggestions.toLocaleString(uiLocale(lang))})
            </SubmitButton>
            <p className="min-w-0 flex-1 text-sm text-ink-soft">{c.scheduleAllHint}</p>
          </ActionForm>
        ) : (
          <p className="text-sm text-ink-soft">{emptySlots > 0 ? c.noSuggestionsEmpty : booked > 0 ? c.allBooked : c.noSuggestions}</p>
        )}
        <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-soft">
          {(
            [
              ["bg-sky/20 text-sky", c.legendScheduled, c.legendScheduledMeaning],
              ["bg-leaf/20 text-leaf", c.legendLive, c.legendLiveMeaning],
              ["bg-cobalt/20 text-periwinkle", c.legendSuggested, c.legendSuggestedMeaning],
              ["border border-dashed border-mist text-ink-soft", c.legendEmpty, c.legendEmptyMeaning],
            ] as const
          ).map(([tone, name, meaning]) => (
            <li key={name} className="flex items-center gap-1.5">
              <span className={`rounded-full px-2 py-0.5 font-semibold ${tone}`}>{name}</span>
              {meaning}
            </li>
          ))}
        </ul>
      </div>

      <ol className="mt-6 grid gap-3 md:grid-cols-2 xl:grid-cols-3" data-calendar>
        {days.map((day) => {
          const isToday = day.date.toDateString() === today.toDateString();
          const passed = passedChannels(day.date, day.slots);
          return (
            <li key={day.date.toISOString()} className={`rounded-xl border p-4 ${isToday ? "border-cobalt" : "border-mist"} ${day.past ? "opacity-60" : ""}`}>
              <h2 className="flex items-baseline justify-between gap-2 font-display text-lg font-semibold">
                <span>{dateLabel(day.date, lang)}</span>
                {isToday && <span className="label">{c.today}</span>}
              </h2>
              <div className="mt-3 space-y-2">
                {day.slots.map((slot, index) => (
                  <SlotCard key={`${slot.platform}-${index}`} slot={slot} ui={lang} t={t} />
                ))}
                {passed.length > 0 && (
                  <p className="text-sm text-ink-soft" data-slot="passed">
                    {c.slotPassed.replace("{time}", plan.time).replace("{channels}", list(passed.map((platform) => platformLabel(platform, lang))))}
                  </p>
                )}
                {day.slots.length === 0 && passed.length === 0 && <p className="text-sm text-ink-soft">{c.restDay}</p>}
              </div>
            </li>
          );
        })}
      </ol>

      {emptySlots > 0 && (
        <section className="mt-10" id="ideas">
          <h2 className="font-display text-2xl font-semibold">{c.ideasTitle}</h2>
          {waitingIdeas.length > 0 ? (
            <>
              <p className="mt-1 max-w-2xl text-sm text-ink-soft">{c.ideasHint}</p>
              <ul className="mt-4 space-y-2">
                {waitingIdeas.map((idea) => (
                  <li key={idea.id} className="rounded-lg bg-paper p-3">
                    <span className="label block">
                      <bdi>{idea.pillar}</bdi>
                    </span>
                    <Link href={`/${lang}/ideas/${idea.id}`} className="font-medium hover:text-cobalt" dir={textDirection(idea.language)}>
                      {idea.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="mt-1 max-w-2xl text-sm text-ink-soft">
              {c.noIdeas}{" "}
              <Link href={`/${lang}`} className="text-cobalt underline underline-offset-2">
                {c.findIdeas}
              </Link>
            </p>
          )}
        </section>
      )}

      {unplaced.length > 0 && (
        <section className="mt-10">
          <h2 className="font-display text-2xl font-semibold">{c.unplacedTitle}</h2>
          <p className="mt-1 max-w-2xl text-sm text-ink-soft">{c.unplacedHint}</p>
          <ul className="mt-4 space-y-2">
            {unplaced.map((post) => (
              <li key={post.pieceId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-paper p-3">
                <span className="min-w-0">
                  <span className="label block">{platformLabel(post.platform, lang)}</span>
                  <Link href={`/${lang}/ideas/${post.ideaId}/content#post-${post.platform}`} className="font-medium hover:text-cobalt">
                    <bdi>{post.title}</bdi>
                  </Link>
                </span>
                {nextUnplaced(post)}
              </li>
            ))}
          </ul>
        </section>
      )}

      <details className="mt-10 rounded-xl border border-mist p-4 md:p-5">
        <summary className="cursor-pointer font-semibold">{c.patternTitle}</summary>
        <p className="mt-1 text-sm text-ink-soft">{c.patternHint}</p>
        <ActionForm key={JSON.stringify(plan)} action={saveWeekPlanAction} className="mt-4 space-y-4">
          <div className="space-y-2">
            {weekdays.map((day) => (
              <fieldset key={day} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-mist pb-2">
                <legend className="sr-only">{weekdayName(day)}</legend>
                <span aria-hidden className="w-28 font-medium">
                  {weekdayName(day)}
                </span>
                {TEXT_PLATFORMS.map((platform) => (
                  <label key={platform} className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      name={`day:${day}`}
                      value={platform}
                      defaultChecked={plan.days[day].includes(platform)}
                      className="size-4 accent-cobalt"
                    />
                    {platformLabel(platform, lang)}
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
          <div className="flex flex-wrap gap-6">
            <label className="block text-sm">
              <span className="mb-1 block font-medium">{c.time}</span>
              <input type="time" name="time" defaultValue={plan.time} className="field w-auto" dir="ltr" />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">{c.gap}</span>
              <input type="number" name="gapDays" min={0} max={14} defaultValue={plan.gapDays} className="field w-24" dir="ltr" />
            </label>
          </div>
          <SubmitButton pendingLabel={t.saving} className="btn-primary">
            {c.savePattern}
          </SubmitButton>
        </ActionForm>
      </details>
    </>
  );
}
