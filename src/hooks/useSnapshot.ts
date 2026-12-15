import { useEffect, useRef, useState } from "react";
import { getSnapshot } from "@/lib/tauri";
import { useSettings } from "@/lib/settings";
import { mainGpu } from "@/lib/gpu";
import { trackProcesses } from "@/lib/procChanges";
import type { History, ProcessSnapshot, Snapshot } from "@/lib/types";

const HISTORY_LEN = 120;

// Last known state of every process, for code that only has a PID (the shared
// right-click menu, opened from any table or the widget).
let byPid = new Map<number, ProcessSnapshot>();
export const lookupProcess = (pid: number) => byPid.get(pid);
// services hosted by each process (Go to service)
let svcByPid = new Map<number, string[]>();
export const lookupServices = (pid: number) => svcByPid.get(pid) ?? [];

function push(arr: number[], v: number) {
  // first sample: fill the history so the sparkline is complete
  if (arr.length === 0) {
    for (let i = 0; i < HISTORY_LEN; i++) arr.push(v);
    return;
  }
  arr.push(v);
  if (arr.length > HISTORY_LEN) arr.shift();
}

function emptyHistory(): History {
  return {
    cpu: [],
    cores: [],
    mem: [],
    rx: [],
    tx: [],
    gpu: [],
    gpus: [],
    read: [],
    write: [],
    diskActive: {},
    diskIo: {},
    batt: [],
    battMw: [],
    nonpaged: [],
  };
}

// Polls get_snapshot every settings.pollMs. History rings live in a ref (no re-render
// churn); the snapshot setState drives the re-render each tick.
export function useSnapshot() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const historyRef = useRef<History>(emptyHistory());
  const { pollMs } = useSettings();

  useEffect(() => {
    let alive = true;
    // a slow tick (the helper busy with a long request) must not stack up more
    let inFlight = false;
    const tick = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const s = await getSnapshot();
        if (!alive) return;
        byPid = new Map(s.processes.map((p) => [p.pid, p]));
        svcByPid = new Map();
        for (const v of s.services) if (v.pid) svcByPid.set(v.pid, [...(svcByPid.get(v.pid) ?? []), v.name]);
        trackProcesses(s.processes, Math.max(4000, pollMs * 2));
        const h = historyRef.current;
        push(h.cpu, s.cpu.usage);
        s.cpu.per_core.forEach((u, i) => push((h.cores[i] ??= []), u));
        push(h.mem, (s.memory.used / s.memory.total) * 100);
        push(h.rx, s.nics.reduce((a, n) => a + n.rx_bps, 0));
        push(h.tx, s.nics.reduce((a, n) => a + n.tx_bps, 0));
        push(h.gpu, mainGpu(s)?.utilization ?? 0);
        s.gpus.forEach((g, i) => push((h.gpus[i] ??= []), g.utilization));
        push(h.read, s.processes.reduce((a, p) => a + p.read_bps, 0));
        push(h.write, s.processes.reduce((a, p) => a + p.write_bps, 0));
        for (const d of s.physical_disks) {
          push((h.diskActive[d.index] ??= []), d.active_pct);
          push((h.diskIo[d.index] ??= []), d.read_bps + d.write_bps);
        }
        push(h.batt, s.battery?.percent ?? 0);
        push(h.battMw, Math.abs(s.battery?.rate_mw ?? 0));
        push(h.nonpaged, s.kernel.nonpaged_pool);
        setSnapshot(s);
      } catch (e) {
        console.error("snapshot error", e);
      } finally {
        inFlight = false;
      }
    };
    tick();
    const id = setInterval(tick, pollMs);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [pollMs]);

  return { snapshot, history: historyRef.current, HISTORY_LEN };
}

export { HISTORY_LEN };
