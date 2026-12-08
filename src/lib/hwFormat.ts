// Formatting of the hardware inventory, shared by the System section and its
// exported spec sheet (PDF / image).
import { fmtBytes } from "@/lib/format";
import type { TFn } from "@/lib/i18n";
import type { HardwareInfo, HwMemoryModule } from "@/lib/types";

export const cpuVendor = (v: string) =>
  v === "AuthenticAMD" ? "AMD" : v === "GenuineIntel" ? "Intel" : v;

export const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" ");

export function fmtUptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}

// configured speed first; the rated one only when the module runs slower
export function fmtSpeed(m: HwMemoryModule): string {
  const run = m.configured_mts || m.speed_mts;
  if (!run) return "";
  return m.speed_mts && m.speed_mts > run ? `${run} / ${m.speed_mts} MT/s` : `${run} MT/s`;
}

export function fmtCache(c: { l1_kb: number; l2_kb: number; l3_kb: number }): string {
  const kb = (v: number) => (v >= 1024 ? `${+(v / 1024).toFixed(1)} MB` : `${v} KB`);
  return [
    c.l1_kb && `L1 ${kb(c.l1_kb)}`,
    c.l2_kb && `L2 ${kb(c.l2_kb)}`,
    c.l3_kb && `L3 ${kb(c.l3_kb)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export const moduleKind = (m: HwMemoryModule, t: TFn) =>
  join(m.kind, m.form_factor === "soldered" ? t("hw.soldered") : m.form_factor);

// [label, value, mono?] rows; empty values are dropped instead of shown as "n/d"
export type Row = [string, string, boolean?];

export function specRows(hw: HardwareInfo, t: TFn) {
  const { os, board, cpu, memory } = hw;
  const first = memory.modules[0];
  const uptime = os.boot_time ? fmtUptime(Date.now() / 1000 - os.boot_time) : "";
  return {
    system: [
      [t("hw.model"), join(board.system_vendor, board.system_model)],
      [t("hw.board"), join(board.board_vendor, board.board_model)],
      [t("hw.bios"), join(board.bios_vendor, board.bios_version, board.bios_date && `(${board.bios_date})`)],
      [t("hw.os"), join(os.name, os.version)],
      [t("hw.build"), os.build, true],
      [t("hw.hostname"), os.hostname],
      [t("hw.uptime"), uptime, true],
    ] as Row[],
    cpu: [
      [t("hw.model"), cpu.name],
      [t("hw.vendor"), cpuVendor(cpu.vendor)],
      [t("hw.socket"), cpu.socket],
      [
        t("hw.cores"),
        cpu.physical_cores
          ? t("hw.coresValue", { p: cpu.physical_cores, l: cpu.logical_cores })
          : String(cpu.logical_cores),
      ],
      [t("hw.baseClock"), cpu.base_mhz ? `${cpu.base_mhz} MHz` : "", true],
      [t("hw.cache"), fmtCache(cpu), true],
    ] as Row[],
    memory: [
      [t("hw.total"), fmtBytes(memory.total), true],
      [
        t("hw.slots"),
        memory.slots_total ? t("hw.slotsValue", { u: memory.slots_used, n: memory.slots_total }) : "",
      ],
      [t("hw.memType"), first ? moduleKind(first, t) : ""],
      [t("hw.speed"), first ? fmtSpeed(first) : "", true],
    ] as Row[],
  };
}
