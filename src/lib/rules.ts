// Per-program rules: when a process of a given .exe appears, set its priority,
// I/O priority, memory priority or efficiency mode. Kept in their own store so
// "Reset options" doesn't wipe them. Applied by the main window on every
// snapshot (it keeps polling while hidden in the tray), once per process.
import { useSyncExternalStore } from "react";
import { setPriority, setTuning, type IoPriority, type MemPriority, type Priority } from "@/lib/tauri";
import type { ProcessSnapshot } from "@/lib/types";

export interface Rule {
  id: string;
  exe: string; // file name, lowercase, e.g. "chrome.exe"
  enabled: boolean;
  // unset: leave as Windows / the program set it
  priority?: Priority;
  io?: IoPriority;
  memory?: MemPriority;
  eco?: boolean;
}

// per rule: processes it was applied to, refused for lack of rights, failed
export interface RuleStats {
  applied: number;
  denied: number;
  failed: number;
}

const KEY = "rules";
let rules: Rule[] = load();
let stats: Record<string, RuleStats> = {};
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function load(): Rule[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function save(next: Rule[]) {
  rules = next;
  localStorage.setItem(KEY, JSON.stringify(rules));
  // a changed rule re-applies to the processes already running, and recounts
  seen.clear();
  stats = {};
  notify();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useRules(): Rule[] {
  return useSyncExternalStore(subscribe, () => rules);
}
export function useRuleStats(): Record<string, RuleStats> {
  return useSyncExternalStore(subscribe, () => stats);
}

// "Chrome" → "chrome.exe": rules match the process's file name
export function normalizeExe(name: string): string {
  const n = name.trim().toLowerCase();
  return n.endsWith(".exe") ? n : `${n}.exe`;
}

export function addRule(exe: string, init: Partial<Rule> = {}): Rule | null {
  const name = normalizeExe(exe);
  if (name === ".exe") return null;
  const existing = rules.find((r) => r.exe === name);
  if (existing) return existing;
  const rule: Rule = { id: crypto.randomUUID(), exe: name, enabled: true, ...init };
  save([...rules, rule]);
  return rule;
}

export function updateRule(id: string, patch: Partial<Rule>) {
  save(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));
}

export function removeRule(id: string) {
  save(rules.filter((r) => r.id !== id));
}

// processes already handled, by pid + start time (pids get reused)
const seen = new Set<string>();

async function applyOne(rule: Rule, pid: number): Promise<void> {
  // efficiency mode sets the priority class itself, so an explicit class goes after it
  if (rule.eco !== undefined) await setTuning(pid, "eco", rule.eco ? "on" : "off");
  if (rule.priority) await setPriority(pid, rule.priority);
  if (rule.io) await setTuning(pid, "io", rule.io);
  if (rule.memory) await setTuning(pid, "memory", rule.memory);
}

const hasEffect = (r: Rule) => r.enabled && (r.priority || r.io || r.memory || r.eco !== undefined);

// path of a running process per file name, for the rules list (icon, "not running")
let running = new Map<string, string>();
export function runningPath(exe: string): string | undefined {
  return running.get(exe);
}

export function applyRules(processes: ProcessSnapshot[]) {
  running = new Map(processes.map((p) => [p.name.toLowerCase(), p.exe]));
  const active = rules.filter(hasEffect);
  if (!active.length) return;
  const byExe = new Map(active.map((r) => [r.exe, r]));
  for (const p of processes) {
    const rule = byExe.get(p.name.toLowerCase());
    if (!rule) continue;
    const key = `${p.pid}:${p.start_time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const version = rules;
    applyOne(rule, p.pid).then(
      () => count(rule.id, version, "applied"),
      (e) => count(rule.id, version, /deneg|denied/i.test(String(e)) ? "denied" : "failed"),
    );
  }
}

function count(id: string, version: Rule[], kind: keyof RuleStats) {
  if (version !== rules) return; // the rules changed meanwhile: that count was reset
  const s = stats[id] ?? { applied: 0, denied: 0, failed: 0 };
  stats = { ...stats, [id]: { ...s, [kind]: s[kind] + 1 } };
  notify();
}
