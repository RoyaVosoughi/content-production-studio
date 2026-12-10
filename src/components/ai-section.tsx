import { saveModelChoicesAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { AGENT_IDS, AGENTS } from "@/lib/agents/roster";
import { modelChoices } from "@/lib/ai/model-choices";
import { CLAUDE_MODELS, modelLists, type ModelLists } from "@/lib/ai/model-list";
import { DEFAULT_MODELS, hasKey, modelChain, parseChoice, type Step } from "@/lib/ai/routing";
import { todaysUsage } from "@/lib/ai/usage";
import type { Db } from "@/lib/db/client";
import type { Strings } from "@/lib/i18n";
import type { UiLanguage } from "@/lib/language";

/** Roughly how many free requests a day Google allows for the default models, as of late 2026. */
const FREE_PER_DAY: Record<string, number> = {
  [`gemini:${DEFAULT_MODELS.writer}`]: 20,
  [`gemini:${DEFAULT_MODELS.light}`]: 500,
};

function stepName(step: Step, t: Strings): string {
  if (step.provider === "claude") return `${CLAUDE_MODELS.find((option) => option.model === step.model)?.label ?? step.model} (${t.aiPaid})`;
  if (step.provider === "openrouter") return step.model === "free" ? `OpenRouter (${t.aiFree})` : `OpenRouter ${step.model}`;
  return step.model;
}

/** One team member's menu: Automatic, then every model grouped by where it comes from. */
function ModelSelect({ id, name, choice, lists, t }: { id: string; name: string; choice: string; lists: ModelLists; t: Strings }) {
  const picked = parseChoice(choice);
  const groups: { provider: Step["provider"]; title: string; options: { model: string; label: string }[] }[] = [
    { provider: "gemini", title: "Gemini", options: lists.gemini },
    { provider: "openrouter", title: `OpenRouter (${t.aiFree})`, options: [{ model: "free", label: t.aiOpenRouterAny }, ...lists.openrouter] },
    { provider: "claude", title: `Claude (${t.aiPaid})`, options: lists.claude },
  ];
  // A saved model that's no longer listed stays selectable, so saving again doesn't quietly change it.
  for (const group of groups) {
    if (picked?.provider === group.provider && !group.options.some((option) => option.model === picked.model)) {
      group.options = [...group.options, { model: picked.model, label: picked.model }];
    }
  }
  const value = picked ? `${picked.provider}:${picked.model}` : "auto";
  return (
    <select id={id} name={name} defaultValue={value} dir="ltr" className="field !w-auto max-w-full !py-1 text-sm">
      <option value="auto">{t.aiChoiceAuto}</option>
      {groups.map((group) => {
        const keySet = hasKey(group.provider);
        return (
          <optgroup key={group.provider} label={keySet ? group.title : `${group.title}: ${t.aiChoiceNoKey}`}>
            {group.options.map((option) => (
              <option key={option.model} value={`${group.provider}:${option.model}`} disabled={!keySet}>
                {option.label}
              </option>
            ))}
          </optgroup>
        );
      })}
    </select>
  );
}

/** The AI card on the Connections page: which keys are set, who uses which model, and today's use. */
export async function AiSection({ db, ui, t }: { db: Db; ui: UiLanguage; t: Strings }) {
  const [usage, choices, lists] = await Promise.all([todaysUsage(db), modelChoices(db), modelLists()]);
  const keys = [
    { name: "GEMINI_API_KEY", set: Boolean(process.env.GEMINI_API_KEY), note: t.aiGeminiNote },
    { name: "OPENROUTER_API_KEY", set: Boolean(process.env.OPENROUTER_API_KEY), note: t.aiOpenRouterNote },
    { name: "ANTHROPIC_API_KEY", set: Boolean(process.env.ANTHROPIC_API_KEY), note: t.aiClaudeNote },
  ];
  const ready = keys[0].set || keys[1].set;

  return (
    <section className="space-y-4 rounded-xl bg-paper p-5 md:p-6" data-connection="ai">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-display text-xl font-semibold">{t.aiTitle}</h2>
        <span className={`text-sm font-semibold ${ready ? "text-cobalt" : "text-danger"}`}>{ready ? t.connected : t.needsAttention}</span>
      </div>
      <p className="text-sm text-ink-soft">{t.aiIntro}</p>

      <ul className="space-y-1 text-sm">
        {keys.map((key) => (
          <li key={key.name}>
            <span dir="ltr" className="font-[family-name:var(--font-jetbrains)]">
              {key.name}
            </span>
            : <span className={key.set ? "text-cobalt" : "text-ink-soft"}>{key.set ? t.aiKeySet : t.aiKeyNotSet}</span>
            <span className="text-ink-soft"> · {key.note}</span>
          </li>
        ))}
      </ul>

      <ActionForm action={saveModelChoicesAction}>
        <input type="hidden" name="ui" value={ui} />
        <h3 className="font-semibold">{t.aiWhoUses}</h3>
        <p className="mt-1 text-sm text-ink-soft">{t.aiWhoUsesNote}</p>
        <ul className="mt-2 divide-y divide-mist text-sm">
          {AGENT_IDS.map((agent) => {
            const choice = choices[agent] ?? "auto";
            const chain = modelChain(agent, choice);
            return (
              <li key={agent} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                <label htmlFor={`model-${agent}`}>{AGENTS[agent].name[ui]}</label>
                <div className="flex flex-col items-end gap-1">
                  <ModelSelect id={`model-${agent}`} name={`model:${agent}`} choice={choice} lists={lists} t={t} />
                  <span dir="ltr" className="text-xs text-ink-soft">
                    {chain.length ? chain.map((step) => stepName(step, t)).join(" → ") : t.aiChainNone}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="mt-3">
          <SubmitButton pendingLabel={t.aiSavingModels}>{t.aiSaveModels}</SubmitButton>
        </div>
      </ActionForm>

      <div>
        <h3 className="font-semibold">{t.aiUsageToday}</h3>
        {usage.length === 0 ? (
          <p className="mt-1 text-sm text-ink-soft">{t.aiNoUsage}</p>
        ) : (
          <ul className="mt-1 space-y-0.5 text-sm">
            {usage.map((row) => (
              <li key={row.model} dir="ltr" className="text-start">
                {row.model.replace(/^gemini:/, "")}: {row.requests}
                {FREE_PER_DAY[row.model] ? ` / ~${FREE_PER_DAY[row.model]}` : ""}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-sm text-ink-soft">{t.aiLimitsNote}</p>
      </div>
      <p className="text-sm text-ink-soft">{t.aiPrivacyNote}</p>
    </section>
  );
}
