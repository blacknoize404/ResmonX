import { MetricCard } from "./MetricCard";
import { Sparkline } from "./Sparkline";
import { fmtBytes } from "@/lib/format";
import { useI18n, type MsgKey } from "@/lib/i18n";
import type { BatterySnapshot, History, Snapshot } from "@/lib/types";

// Canonical cards, identical in Overview and each section.

export function CpuCard({ s, history }: { s: Snapshot; history: History }) {
  const { t } = useI18n();
  return (
    <MetricCard
      title={t("tab.cpu")}
      value={`${s.cpu.usage.toFixed(1)}%`}
      detail={t("card.cpu.detail", {
        name: s.cpu.name,
        ghz: (s.cpu.freq_mhz / 1000).toFixed(2),
        cores: s.cpu.cores,
      })}
    >
      <Sparkline values={history.cpu} max={100} />
    </MetricCard>
  );
}

export function MemCard({ s, history }: { s: Snapshot; history: History }) {
  const { t } = useI18n();
  return (
    <MetricCard
      title={t("tab.memory")}
      value={`${fmtBytes(s.memory.used)} / ${fmtBytes(s.memory.total)}`}
      detail={t("card.mem.detail", {
        pct: ((s.memory.used / s.memory.total) * 100).toFixed(1),
        swap: fmtBytes(s.memory.swap_used),
      })}
    >
      <Sparkline values={history.mem} max={100} />
    </MetricCard>
  );
}

export function NetCard({ s, history }: { s: Snapshot; history: History }) {
  const { t } = useI18n();
  const rx = s.nics.reduce((a, n) => a + n.rx_bps, 0);
  const tx = s.nics.reduce((a, n) => a + n.tx_bps, 0);
  // the value shows both directions, so the trace plots both too
  const total = history.rx.map((v, i) => v + (history.tx[i] ?? 0));
  return (
    <MetricCard
      title={t("tab.network")}
      value={`↓ ${fmtBytes(rx, "/s")} · ↑ ${fmtBytes(tx, "/s")}`}
      detail={t("card.net.detail", { n: s.connections.length })}
    >
      <Sparkline values={total} max={Math.max(...total, 1024 * 128)} />
    </MetricCard>
  );
}

export function DiskCard({ s, history }: { s: Snapshot; history: History }) {
  const { t } = useI18n();
  const read = s.processes.reduce((a, p) => a + p.read_bps, 0);
  const write = s.processes.reduce((a, p) => a + p.write_bps, 0);
  const total = history.read.map((v, i) => v + (history.write[i] ?? 0));
  return (
    <MetricCard
      title={t("tab.disk")}
      value={`R ${fmtBytes(read, "/s")} · W ${fmtBytes(write, "/s")}`}
      detail={t("card.disk.detail")}
    >
      <Sparkline values={total} max={Math.max(...total, 1024 * 512)} />
    </MetricCard>
  );
}

// i18n key of the current battery state
export function battState(b: BatterySnapshot): MsgKey {
  if (b.charging) return "batt.charging";
  if (b.discharging) return "batt.discharging";
  if (!b.ac_online) return "batt.idle";
  return b.percent >= 95 ? "batt.full" : "batt.limited";
}

export function BatteryCard({ s, history }: { s: Snapshot; history: History }) {
  const { t } = useI18n();
  if (!s.battery) return null;
  const b = s.battery;
  const state = t(battState(b));
  return (
    <MetricCard
      title={t("tab.battery")}
      value={`${b.percent.toFixed(0)}%`}
      detail={b.rate_mw !== 0 ? `${state} · ${(Math.abs(b.rate_mw) / 1000).toFixed(1)} W` : state}
    >
      <Sparkline values={history.batt} max={100} />
    </MetricCard>
  );
}

export function GpuCard({ s, history }: { s: Snapshot; history: History }) {
  const { t } = useI18n();
  if (!s.gpu) return null;
  const g = s.gpu;
  return (
    <MetricCard
      title={t("tab.gpu")}
      value={`${g.utilization}% · ${g.clock_core} MHz`}
      detail={`${g.name} · ${fmtBytes(g.mem_used)} VRAM · ${g.temp}°C · ${g.power_w.toFixed(1)} W · ${g.pstate}`}
    >
      <Sparkline values={history.gpu} max={100} />
    </MetricCard>
  );
}
