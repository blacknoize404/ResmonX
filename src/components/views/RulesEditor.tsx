// Options → Rules: one row per program, with what to set when it starts.
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n, type MsgKey } from "@/lib/i18n";
import { addRule, removeRule, runningPath, updateRule, useRuleStats, useRules, type Rule } from "@/lib/rules";
import { ProcIcon } from "@/components/tables/ProcIcon";

const PRIO: [string, MsgKey][] = [
  ["realtime", "prio.realtime"],
  ["high", "prio.high"],
  ["above", "prio.above"],
  ["normal", "prio.normal"],
  ["below", "prio.below"],
  ["idle", "prio.idle"],
];
const IO: [string, MsgKey][] = [
  ["normal", "prio.normal"],
  ["low", "prio.low"],
  ["verylow", "prio.veryLow"],
];
const MEM: [string, MsgKey][] = [
  ["normal", "prio.normal"],
  ["below", "prio.below"],
  ["medium", "prio.medium"],
  ["low", "prio.low"],
  ["verylow", "prio.veryLow"],
];

// "" in a select means "don't change"
function Pick({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: [string, MsgKey][];
  onChange: (v: string) => void;
}) {
  const { t } = useI18n();
  return (
    <label className="rule-field">
      <span className="opt-hint">{label}</span>
      <select className="opt-select" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t("rules.keep")}</option>
        {options.map(([id, key]) => (
          <option key={id} value={id}>
            {t(key)}
          </option>
        ))}
      </select>
    </label>
  );
}

function RuleRow({ rule }: { rule: Rule }) {
  const { t } = useI18n();
  const stats = useRuleStats()[rule.id];
  const set = (patch: Partial<Rule>) => updateRule(rule.id, patch);
  const running = runningPath(rule.exe);
  return (
    <div className={rule.enabled ? "rule-row" : "rule-row rule-off"}>
      <div className="rule-head">
        <input
          type="checkbox"
          role="switch"
          className="opt-switch"
          aria-label={t("rules.enabled", { exe: rule.exe })}
          checked={rule.enabled}
          onChange={(e) => set({ enabled: e.target.checked })}
        />
        {running !== undefined && <ProcIcon exe={running} />}
        <span className="rule-exe">{rule.exe}</span>
        <span className="opt-hint rule-stats">
          {stats
            ? [
                t("rules.applied", { n: stats.applied }),
                stats.denied ? t("rules.denied", { n: stats.denied }) : "",
                stats.failed ? t("rules.failed", { n: stats.failed }) : "",
              ]
                .filter(Boolean)
                .join(" · ")
            : running !== undefined
              ? ""
              : t("rules.notRunning")}
        </span>
        <Button variant="ghost" size="icon" aria-label={t("rules.remove", { exe: rule.exe })} onClick={() => removeRule(rule.id)}>
          <Trash2 />
        </Button>
      </div>
      <div className="rule-fields">
        <Pick
          label={t("menu.priority")}
          value={rule.priority ?? ""}
          options={PRIO}
          onChange={(v) => set({ priority: (v || undefined) as Rule["priority"] })}
        />
        <Pick
          label={t("menu.ioPriority")}
          value={rule.io ?? ""}
          options={IO}
          onChange={(v) => set({ io: (v || undefined) as Rule["io"] })}
        />
        <Pick
          label={t("menu.memPriority")}
          value={rule.memory ?? ""}
          options={MEM}
          onChange={(v) => set({ memory: (v || undefined) as Rule["memory"] })}
        />
        <label className="rule-field">
          <span className="opt-hint">{t("menu.eco")}</span>
          <select
            className="opt-select"
            value={rule.eco === undefined ? "" : rule.eco ? "on" : "off"}
            onChange={(e) => set({ eco: e.target.value === "" ? undefined : e.target.value === "on" })}
          >
            <option value="">{t("rules.keep")}</option>
            <option value="on">{t("rules.on")}</option>
            <option value="off">{t("rules.off")}</option>
          </select>
        </label>
      </div>
    </div>
  );
}

export function RulesEditor() {
  const { t } = useI18n();
  const rules = useRules();
  const [name, setName] = useState("");
  const add = () => {
    if (addRule(name)) setName("");
  };
  return (
    <div className="rules">
      <form
        className="rule-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Input
          className="max-w-xs"
          placeholder={t("rules.placeholder")}
          aria-label={t("rules.placeholder")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit" variant="outline" size="sm" disabled={!name.trim()}>
          {t("rules.add")}
        </Button>
      </form>
      {rules.length === 0 ? (
        <p className="opt-hint">{t("rules.empty")}</p>
      ) : (
        rules.map((r) => <RuleRow key={r.id} rule={r} />)
      )}
    </div>
  );
}
