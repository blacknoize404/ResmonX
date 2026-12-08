// Processes that just started or ended, for a short highlight in the process
// tables. useSnapshot feeds every snapshot to trackProcesses; views call
// withChanges on the same list to tag new rows and append the ended ones.
import type { ProcessSnapshot } from "./types";

export type TrackedProcess = ProcessSnapshot & { change?: "new" | "gone" };

// a pid can be reused, so a process is its pid plus its start time
const key = (p: ProcessSnapshot) => `${p.pid}:${p.start_time}`;

let prev: Map<string, ProcessSnapshot> | null = null;
const born = new Map<string, number>();
const gone = new Map<string, { p: ProcessSnapshot; at: number }>();

// keepMs: how long a change stays marked (at least two ticks)
export function trackProcesses(list: ProcessSnapshot[], keepMs: number, now = Date.now()) {
  const cur = new Map(list.map((p) => [key(p), p]));
  // the first snapshot has nothing to compare against: nothing is "new"
  if (prev) {
    for (const k of cur.keys()) if (!prev.has(k)) born.set(k, now);
    for (const [k, p] of prev) if (!cur.has(k)) gone.set(k, { p, at: now });
  }
  for (const [k, at] of born) if (now - at > keepMs || !cur.has(k)) born.delete(k);
  for (const [k, g] of gone) if (now - g.at > keepMs || cur.has(k)) gone.delete(k);
  prev = cur;
}

export function withChanges(list: ProcessSnapshot[]): TrackedProcess[] {
  if (!born.size && !gone.size) return list;
  const out: TrackedProcess[] = list.map((p) => (born.has(key(p)) ? { ...p, change: "new" } : p));
  const live = new Set(list.map((p) => p.pid));
  for (const { p } of gone.values()) {
    // skip when the pid already belongs to a new process (ids must stay unique)
    if (live.has(p.pid)) continue;
    out.push({ ...p, change: "gone", cpu: 0, read_bps: 0, write_bps: 0 });
  }
  return out;
}

export function changeClass(p: TrackedProcess): string | undefined {
  if (p.change === "gone") return "row-gone";
  if (p.change === "new") return "row-new";
  return p.suspended ? "row-suspended" : undefined;
}
