import { saveBrandKitAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { BrandOnboarding } from "@/components/brand-onboarding";
import { InstructionsForm } from "@/components/instructions-form";
import { GENERAL, getInstructions } from "@/lib/agents/team";
import type { Db } from "@/lib/db/client";
import type { Strings } from "@/lib/i18n";
import { languageName, textDirection, uiLocale, type Language, type UiLanguage } from "@/lib/language";
import { brandReady } from "@/lib/news";
import { getBrandKit } from "@/lib/studio";

function Field({
  name,
  label,
  hint,
  defaultValue,
  rows,
  dir,
}: {
  name: string;
  label: string;
  hint?: string;
  defaultValue: string;
  rows: number;
  dir: "ltr" | "rtl";
}) {
  return (
    <label className="block">
      <span className="font-semibold">{label}</span>
      {hint && <span className="block text-sm text-ink-soft">{hint}</span>}
      <textarea name={name} defaultValue={defaultValue} rows={rows} dir={dir} className="field mt-1" />
    </label>
  );
}

/**
 * Your brand, at the top of the Scout page, since everything starts from it. The first time, it asks
 * one question: do you have a brand guide? Upload it, or answer a short interview, and check the kit
 * the AI proposes. After that it's a short summary that opens into the whole kit and the rules for
 * the whole team.
 */
export async function BrandSection({
  db,
  ui,
  t,
  view,
  languages,
  open,
  saved,
}: {
  db: Db;
  ui: UiLanguage;
  t: Strings;
  view: Language;
  languages: readonly Language[];
  /** Opened by a link that points at something inside the kit. */
  open: boolean;
  /** Just saved, so say so. */
  saved: boolean;
}) {
  const [kits, general] = await Promise.all([
    Promise.all(languages.map(async (code) => ({ code, kit: await getBrandKit(db, code) }))),
    getInstructions(db, GENERAL),
  ]);
  // Each content language has its own kit; the one in the form follows the content language switch.
  const kit = kits.find((entry) => entry.code === view)?.kit ?? (await getBrandKit(db, view));
  const started = kits.some((entry) => !entry.kit.isDraft);
  const ready = brandReady(kit);
  const n = t.news;
  const dir = textDirection(view);
  const kitViews = kits.map(({ code, kit }) => ({ code, label: languageName(code, ui), dir: textDirection(code), kit, isDraft: kit.isDraft }));

  const form = (
    <ActionForm key={kit.updatedAt.toISOString()} action={saveBrandKitAction} className="mt-4 space-y-6">
      <input type="hidden" name="language" value={view} />
      <input type="hidden" name="ui" value={ui} />
      <Field name="positioning" label={t.positioning} hint={t.positioningHint} defaultValue={kit.positioning} rows={4} dir={dir} />
      <Field name="audience" label={t.audience} hint={t.audienceHint} defaultValue={kit.audience} rows={3} dir={dir} />
      <Field name="pillars" label={t.pillars} hint={t.pillarsHint} defaultValue={kit.pillars.join("\n")} rows={6} dir={dir} />
      <Field name="voiceGuide" label={t.voiceGuide} hint={t.voiceGuideHint} defaultValue={kit.voiceGuide} rows={6} dir={dir} />
      <Field name="avoid" label={t.avoid} hint={t.avoidHint} defaultValue={kit.avoid} rows={3} dir={dir} />
      <Field name="samples" label={t.samples} hint={t.samplesHint} defaultValue={kit.samples} rows={10} dir={dir} />
      <Field name="searchTopics" label={t.searchTopics} hint={t.searchTopicsHint} defaultValue={kit.searchTopics.join("\n")} rows={5} dir={dir} />
      <div id="sources" className="scroll-mt-24">
        <Field name="sources" label={t.mySources} hint={t.sourcesHint} defaultValue={kit.sources.join("\n")} rows={5} dir="ltr" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel={t.saving} className="btn-primary">
          {t.saveKit}
        </SubmitButton>
        {!kit.isDraft && (
          <span className="label">
            {t.savedAt}: {kit.updatedAt.toLocaleString(uiLocale(ui))}
          </span>
        )}
      </div>
    </ActionForm>
  );

  const onboarding = <BrandOnboarding kits={kitViews} aboutEmpty={!general.both.trim()} ui={ui} t={t} />;
  const summary = [
    [t.positioning, kit.positioning],
    [t.audience, kit.audience],
    [t.pillars, kit.pillars.join(" · ")],
    [t.searchTopics, kit.searchTopics.join(" · ")],
  ];

  const teamRules = (
    <section id="team-rules" className="mt-8 scroll-mt-24 border-t border-mist pt-5">
      <h3 className="font-display text-xl font-semibold">{t.generalTitle}</h3>
      <p className="mt-2 mb-5 max-w-2xl text-sm text-ink-soft">{t.generalIntro}</p>
      <InstructionsForm instructions={general} languages={[...languages]} ui={ui} t={t} placeholder={t.generalPlaceholder} rows={6} />
    </section>
  );

  const redo = (
    <details className="mt-6 rounded-xl border border-mist p-4">
      <summary className="cursor-pointer font-semibold">{t.brandRedo}</summary>
      <p className="mt-1 mb-5 text-sm text-ink-soft">{t.brandRedoHint}</p>
      {onboarding}
    </details>
  );

  return (
    <section id="brand" className={`mb-4 scroll-mt-24 rounded-xl bg-paper p-4 md:p-5 ${ready ? "" : "border-s-4 border-cobalt"}`} data-scout-brand>
      <h2 className="font-semibold">{ready ? n.brandTitle : n.brandNeeded}</h2>
      {saved && !kit.isDraft && (
        <p role="status" className="mt-2 text-sm font-medium text-cobalt">
          {t.kitSaved}
        </p>
      )}

      {ready ? (
        <>
          <dl className="mt-2 space-y-1 text-sm">
            {summary.map(([label, value]) => (
              <div key={label} className="flex flex-wrap gap-x-2">
                <dt className="label">{label}</dt>
                <dd>
                  <bdi>{value || "—"}</bdi>
                </dd>
              </div>
            ))}
          </dl>
          <details className="mt-3" open={open}>
            <summary className="cursor-pointer text-sm text-ink-soft hover:text-cobalt">{n.brandEdit}</summary>
            {form}
            {redo}
            {teamRules}
          </details>
        </>
      ) : (
        <>
          <p className="mt-1 text-sm text-ink-soft">{n.brandHint}</p>
          {!started ? (
            <>
              <p className="mt-3 text-sm text-ink-soft">{t.brandStartIntro}</p>
              <div className="mt-5">{onboarding}</div>
              <details className="mt-6 rounded-xl border border-mist p-4" open={open}>
                <summary className="cursor-pointer font-semibold">{t.brandByHand}</summary>
                <p className="mt-1 text-sm text-ink-soft">{t.brandIntro}</p>
                {form}
              </details>
            </>
          ) : (
            <>
              {kit.isDraft && <p className="mt-3 text-sm">{t.draftKit}</p>}
              {form}
              {redo}
              {teamRules}
            </>
          )}
        </>
      )}
    </section>
  );
}
