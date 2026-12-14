import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { approveEvaluationAction, evaluatePeriodAction, reopenEvaluationAction, saveEvaluationEditAction, saveEvaluationRunAction } from "@/app/actions";
import { currentEvaluation } from "@/lib/evaluation";
import { EVERY, getEvaluationRun, waitingPlans } from "@/lib/evaluation-run";
import { StandingBadge } from "@/components/results-parts";
import { formatNumber } from "@/components/team-parts";
import { collectStats, customPeriod, dayKey, periodFor, ACCOUNT_NAMES, type Period } from "@/lib/evaluation-stats";
import { textDirection, uiLocale } from "@/lib/language";
import { platformLabel } from "@/lib/platforms";
import { readyPage } from "@/lib/view";

export const dynamic = "force-dynamic";

type Search = { period?: string; from?: string; to?: string };

/**
 * The Evaluation stage, step 2: the dashboard. Period tabs, three number cards, the mix of goals,
 * and how each post did. Plain code over the collected stats; nothing here calls the AI.
 */
export default async function EvaluationPage({ params, searchParams }: { params: Promise<{ lang: string }>; searchParams: Promise<Search> }) {
  const { lang: param } = await params;
  const { ui: lang, t, db, view } = await readyPage(param);
  const e = t.evaluation;
  const query = await searchParams;
  const number = formatNumber(lang);
  const today = dayKey(new Date());

  const tab = query.period === "month" || query.period === "custom" ? query.period : "week";
  const custom = tab === "custom" && query.from && query.to ? customPeriod(query.from, query.to) : null;
  const badRange = tab === "custom" && !!query.from && !!query.to && !custom;
  const period: Period = custom ?? periodFor(tab === "month" ? "month" : "week");
  const stats = await collectStats(db, period);
  const plan = await currentEvaluation(db, lang, period);
  const [run, waiting] = await Promise.all([getEvaluationRun(db), waitingPlans(db, lang)]);
  const everyLabel = { off: e.runOff, daily: e.runDaily, weekly: e.runWeekly, biweekly: e.runBiweekly, monthly: e.runMonthly, date: e.runDate } as const;

  // Farsi uses the Gregorian calendar here, as the calendar does.
  const locale = lang === "fa" ? `${uiLocale(lang)}-u-ca-gregory` : uiLocale(lang);
  const short = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
  const when = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const range = `${short.format(period.from)} – ${short.format(new Date(period.to.getTime() - 1))}`;

  const tabs = [
    { id: "week", label: e.tabWeek, href: `/${lang}/evaluation` },
    { id: "month", label: e.tabMonth, href: `/${lang}/evaluation?period=month` },
    { id: "custom", label: e.tabCustom, href: `/${lang}/evaluation?period=custom` },
  ];
  const mixMax = Math.max(1, ...stats.mix.map((entry) => entry.posts));
  const goalColour = { attract: "bg-sky", trust: "bg-leaf", product: "bg-cobalt" } as const;
  const metric = (value: number | undefined) => (value === undefined ? "–" : number(value));

  return (
    <>
      <h1 className="font-display text-4xl font-semibold leading-tight md:text-5xl">{e.title}</h1>
      <p className="mt-3 max-w-2xl text-ink-soft">{e.intro}</p>

      <section className="mt-8 rounded-xl border border-mist p-5" data-run>
        <h2 className="font-semibold">{e.runTitle}</h2>
        <p className="mt-1 text-sm text-ink-soft">{e.runIntro}</p>
        <ActionForm action={saveEvaluationRunAction} className="mt-3 flex flex-wrap items-end gap-3">
          <input type="hidden" name="language" value={lang} />
          <label className="text-sm">
            {e.runEvery}
            <select name="every" defaultValue={run.every} className="field mt-1 block">
              {EVERY.map((id) => (
                <option key={id} value={id}>
                  {everyLabel[id]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            {e.runDay}
            <input type="date" name="date" defaultValue={run.date ?? ""} min={today} className="field mt-1 block" />
          </label>
          <SubmitButton pendingLabel={e.runSaving}>{e.runSave}</SubmitButton>
        </ActionForm>
        <p className="mt-3 text-sm text-ink-soft" data-run-last>
          {e.runLast}: {run.lastTriedDay ? `${run.lastTriedDay}${run.lastOutcome === "made" ? ` – ${e.runMade}` : run.lastMessage ? ` – ${run.lastMessage}` : ""}` : e.runNever}
        </p>
      </section>

      {waiting.length > 0 && (
        <section className="mt-6 rounded-xl border border-mist p-5" data-waiting>
          <h2 className="font-semibold">{e.waitingTitle}</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {waiting.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-3">
                <span dir="ltr">
                  {dayKey(row.periodFrom)} – {dayKey(new Date(row.periodTo.getTime() - 1))}
                </span>
                <Link className="btn btn-quiet" href={`/${lang}/evaluation?period=custom&from=${dayKey(row.periodFrom)}&to=${dayKey(new Date(row.periodTo.getTime() - 1))}`}>
                  {e.waitingOpen}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <nav aria-label={e.title} className="mt-8 flex flex-wrap items-center gap-2 border-b border-mist pb-3" data-period-tabs>
        {tabs.map((entry) => (
          <Link key={entry.id} href={entry.href} aria-current={entry.id === tab ? "page" : undefined} className={entry.id === tab ? "btn" : "btn btn-quiet"}>
            {entry.label}
          </Link>
        ))}
        <span className="ms-auto text-sm text-ink-soft" data-range>
          {range}
        </span>
      </nav>

      {tab === "custom" && (
        <form method="get" className="mt-4 flex flex-wrap items-end gap-3" data-custom-range>
          <input type="hidden" name="period" value="custom" />
          <label className="text-sm">
            {e.from}
            <input type="date" name="from" defaultValue={query.from ?? ""} max={today} required className="field mt-1 block" />
          </label>
          <label className="text-sm">
            {e.to}
            <input type="date" name="to" defaultValue={query.to ?? ""} max={today} required className="field mt-1 block" />
          </label>
          <button className="btn">{e.show}</button>
          {badRange && (
            <p role="alert" className="w-full text-sm font-medium text-danger">
              {e.badRange}
            </p>
          )}
        </form>
      )}

      <div className="mt-6 grid gap-4 md:grid-cols-3" data-cards>
        <div className="rounded-xl border border-mist p-5" data-card="followers">
          <p className="text-sm text-ink-soft">{e.cardFollowers}</p>
          {stats.newFollowers === null ? (
            <>
              <p className="mt-1 text-2xl font-semibold text-ink-soft">{e.unknown}</p>
              <p className="mt-1 text-xs text-ink-soft">{e.unknownWhy}</p>
            </>
          ) : (
            <p className="mt-1 text-4xl font-semibold" dir="ltr">
              {stats.newFollowers > 0 ? "+" : ""}
              {number(stats.newFollowers)}
            </p>
          )}
        </div>
        <div className="rounded-xl border border-mist p-5" data-card="views">
          <p className="text-sm text-ink-soft">{e.cardViews}</p>
          <p className="mt-1 text-4xl font-semibold">{number(stats.views)}</p>
          <p className="mt-1 text-xs text-ink-soft">{e.viewsOf.replace("{measured}", number(stats.measured)).replace("{published}", number(stats.published))}</p>
        </div>
        <div className="rounded-xl border border-mist p-5" data-card="published">
          <p className="text-sm text-ink-soft">{e.cardPublished}</p>
          <p className="mt-1 text-4xl font-semibold">{number(stats.published)}</p>
        </div>
      </div>

      <div className="mt-6 grid gap-4 md:grid-cols-2">
        <section className="rounded-xl border border-mist p-5" data-mix>
          <h2 className="font-semibold">{e.mixTitle}</h2>
          <ul className="mt-4 space-y-3">
            {stats.mix.map((entry) => (
              <li key={entry.goal ?? "none"} data-goal={entry.goal ?? "none"}>
                <div className="flex justify-between text-sm">
                  <span>{entry.goal ? t.tabs.goals[entry.goal] : e.mixUntagged}</span>
                  <span className="text-ink-soft">{e.posts.replace("{n}", number(entry.posts))}</span>
                </div>
                <div className="mt-1 h-2.5 rounded-full bg-mist">
                  <div className={`h-2.5 rounded-full ${entry.goal ? goalColour[entry.goal] : "bg-ink-soft"}`} style={{ width: `${(entry.posts / mixMax) * 100}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-xl border border-mist p-5" data-followers>
          <h2 className="font-semibold">{e.followersByNetwork}</h2>
          {stats.followers.length === 0 ? (
            <p className="mt-3 text-sm text-ink-soft">{e.followersNone}</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {stats.followers.map((entry) => (
                <li key={entry.platform} className="flex items-baseline justify-between gap-3" data-network={entry.platform}>
                  <span>{ACCOUNT_NAMES[entry.platform]}</span>
                  <span className="text-sm text-ink-soft" dir="ltr">
                    {e.followersLine.replace("{start}", number(entry.start)).replace("{end}", number(entry.end))}
                    {entry.known && (
                      <b className="ms-2 text-ink">
                        {entry.change > 0 ? "+" : ""}
                        {number(entry.change)}
                      </b>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="mt-6" data-per-post>
        <h2 className="font-semibold">{e.perPost}</h2>
        {stats.posts.length === 0 ? (
          <p className="mt-3 text-ink-soft">{e.perPostNone}</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-xl border border-mist">
            <table className="w-full text-xs md:text-sm">
              <thead className="bg-canvas text-start text-ink-soft">
                <tr>
                  {[e.colPost, e.colWhen, e.colViews, e.colLikes, e.colComments, e.colShares, e.colSaves, e.colFollows, e.colStanding].map((label) => (
                    <th key={label} className="px-2 py-2 text-start font-medium">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {stats.posts.map((row) => (
                  <tr key={row.pieceId} className="border-t border-mist align-top" data-post={row.pieceId}>
                    <td className="w-56 max-w-56 px-2 py-2" dir={textDirection(row.language)}>
                      <span className="block text-xs text-ink-soft">{platformLabel(row.platform, lang)}</span>
                      {row.url ? (
                        <a href={row.url} target="_blank" rel="noreferrer" className="line-clamp-2 hover:text-cobalt">
                          <bdi>{row.opening}</bdi>
                        </a>
                      ) : (
                        <span className="line-clamp-2">
                          <bdi>{row.opening}</bdi>
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2">{row.postedAt ? when.format(row.postedAt) : "–"}</td>
                    {row.numbers ? (
                      <>
                        <td className="px-2 py-2">{metric(row.numbers.views)}</td>
                        <td className="px-2 py-2">{metric(row.numbers.likes)}</td>
                        <td className="px-2 py-2">{metric(row.numbers.comments)}</td>
                        <td className="px-2 py-2">{metric(row.numbers.shares)}</td>
                        <td className="px-2 py-2">{metric(row.numbers.saves)}</td>
                        <td className="px-2 py-2">{metric(row.numbers.follows)}</td>
                      </>
                    ) : (
                      <td colSpan={6} className="px-2 py-2 text-ink-soft">
                        {e.noNumbers}
                      </td>
                    )}
                    <td className="whitespace-nowrap px-2 py-2">{row.standing && <StandingBadge standing={row.standing} score={row.score} language={lang} t={t} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs text-ink-soft">{e.followsNote}</p>
      </section>

      <section className="mt-8 rounded-xl border border-mist p-5" data-plan>
        <h2 className="font-display text-2xl font-semibold">{e.planTitle}</h2>
        <p className="mt-1 text-sm text-ink-soft">{e.planIntro}</p>

        {plan && (
          <div className="mt-5" data-plan-status={plan.status}>
            <p className={`mb-3 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${plan.status === "approved" ? "bg-leaf/20 text-leaf" : "bg-mist text-ink-soft"}`}>{plan.status === "approved" ? e.planApproved : e.planDraft}</p>
            <div className="grid gap-4 md:grid-cols-3">
              {(
                [
                  ["good", e.planGood, "text-leaf", plan.content.good],
                  ["weak", e.planWeak, "text-danger", plan.content.weak],
                  ["focus", e.planFocus, "text-cobalt", plan.content.focus],
                ] as const
              ).map(([id, label, colour, points]) => (
                <div key={id} data-plan-part={id}>
                  <h3 className={`font-semibold ${colour}`}>{label}</h3>
                  {points.length === 0 ? (
                    <p className="mt-2 text-sm text-ink-soft">{e.planNoPoints}</p>
                  ) : (
                    <ul className="mt-2 list-disc space-y-2 ps-5 text-sm">
                      {points.map((point) => (
                        <li key={point}>{point}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
            {plan.content.why && (
              <p className="mt-4 text-sm text-ink-soft" data-plan-why>
                <b className="text-ink">{e.planWhy}: </b>
                {plan.content.why}
              </p>
            )}
            {plan.status === "approved" ? (
              <ActionForm action={reopenEvaluationAction} className="mt-4 flex flex-wrap items-center gap-3">
                <input type="hidden" name="id" value={plan.id} />
                <p className="text-sm text-leaf">{e.planApprovedNote}</p>
                <SubmitButton pendingLabel={e.planReopening}>{e.planReopen}</SubmitButton>
              </ActionForm>
            ) : (
              <div className="mt-4 space-y-3">
                <ActionForm action={approveEvaluationAction} className="inline-block">
                  <input type="hidden" name="id" value={plan.id} />
                  <input type="hidden" name="version" value={plan.version} />
                  <SubmitButton pendingLabel={e.planApproving} className="btn-primary">
                    {e.planApprove}
                  </SubmitButton>
                </ActionForm>
                <details className="rounded-lg border border-mist p-3" data-plan-edit>
                  <summary className="cursor-pointer text-sm font-medium">{e.planEdit}</summary>
                  <ActionForm action={saveEvaluationEditAction} className="mt-3 space-y-3">
                    <input type="hidden" name="id" value={plan.id} />
                    <input type="hidden" name="version" value={plan.version} />
                    <p className="text-xs text-ink-soft">{e.planEditHint}</p>
                    {(
                      [
                        ["good", e.planGood, plan.content.good.join("\n")],
                        ["weak", e.planWeak, plan.content.weak.join("\n")],
                        ["focus", e.planFocus, plan.content.focus.join("\n")],
                      ] as const
                    ).map(([name, label, value]) => (
                      <label key={name} className="block text-sm font-medium">
                        {label}
                        <textarea name={name} rows={4} defaultValue={value} className="field mt-1 block w-full" />
                      </label>
                    ))}
                    <label className="block text-sm font-medium">
                      {e.planWhy}
                      <textarea name="why" rows={3} defaultValue={plan.content.why} className="field mt-1 block w-full" />
                    </label>
                    <SubmitButton pendingLabel={e.planSaving}>{e.planSave}</SubmitButton>
                  </ActionForm>
                </details>
              </div>
            )}
          </div>
        )}

        {plan?.status === "approved" ? null : stats.published === 0 ? (
          <p className="mt-4 text-sm text-ink-soft">{e.planEmptyPeriod}</p>
        ) : (
          <ActionForm action={evaluatePeriodAction} className="mt-5 space-y-3">
            <input type="hidden" name="language" value={lang} />
            <input type="hidden" name="period" value={tab === "custom" && custom ? "custom" : tab === "month" ? "month" : "week"} />
            {custom && <input type="hidden" name="from" value={dayKey(custom.from)} />}
            {custom && <input type="hidden" name="to" value={dayKey(new Date(custom.to.getTime() - 1))} />}
            {plan ? (
              <>
                <label className="block text-sm font-medium">
                  {e.planFeedbackLabel}
                  <textarea name="request" rows={2} maxLength={1000} placeholder={e.planFeedbackHint} className="field mt-1 block w-full" />
                </label>
                <SubmitButton pendingLabel={e.planMaking}>{e.planRedo}</SubmitButton>
              </>
            ) : (
              <SubmitButton pendingLabel={e.planMaking} className="btn-primary">
                {e.planMake}
              </SubmitButton>
            )}
          </ActionForm>
        )}
      </section>
    </>
  );
}
