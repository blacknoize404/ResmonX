import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { toast } from "sonner";
import { CopyIcon } from "lucide-react";
import { DataTable } from "@/components/tables/DataTable";
import { Button } from "@/components/ui/button";
import { fmtBytes } from "@/lib/format";
import { useI18n, type TFn } from "@/lib/i18n";
import { getHardwareInfo, writeText } from "@/lib/tauri";
import type { HardwareInfo, HwDisk, HwMemoryModule, HwNet } from "@/lib/types";

// The inventory doesn't change while the app runs: read it once and reuse it
// across tab switches. A failed read is dropped so the next visit retries.
let cache: Promise<HardwareInfo> | null = null;
function loadHardware(): Promise<HardwareInfo> {
  cache ??= getHardwareInfo().catch((e) => {
    cache = null;
    throw e;
  });
  return cache;
}

const cpuVendor = (v: string) =>
  v === "AuthenticAMD" ? "AMD" : v === "GenuineIntel" ? "Intel" : v;

const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" ");

function fmtUptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}

// configured speed first; the rated one only when the module runs slower
function fmtSpeed(m: HwMemoryModule): string {
  const run = m.configured_mts || m.speed_mts;
  if (!run) return "";
  return m.speed_mts && m.speed_mts > run ? `${run} / ${m.speed_mts} MT/s` : `${run} MT/s`;
}

function fmtCache(c: { l1_kb: number; l2_kb: number; l3_kb: number }): string {
  const kb = (v: number) => (v >= 1024 ? `${+(v / 1024).toFixed(1)} MB` : `${v} KB`);
  return [
    c.l1_kb && `L1 ${kb(c.l1_kb)}`,
    c.l2_kb && `L2 ${kb(c.l2_kb)}`,
    c.l3_kb && `L3 ${kb(c.l3_kb)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

const moduleKind = (m: HwMemoryModule, t: TFn) =>
  join(m.kind, m.form_factor === "soldered" ? t("hw.soldered") : m.form_factor);

// [label, value, mono?] rows; empty values are dropped instead of shown as "n/d"
type Row = [string, string, boolean?];

function SpecList({ rows }: { rows: Row[] }) {
  return (
    <dl className="hw-list">
      {rows
        .filter(([, v]) => v)
        .map(([k, v, mono]) => (
          <div key={k} className="contents">
            <dt>{k}</dt>
            <dd className={mono ? "mono" : undefined}>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card hw-block">
      <h2 className="hw-title">{title}</h2>
      {children}
    </section>
  );
}

function specRows(hw: HardwareInfo, t: TFn) {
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

// plain-text spec sheet for the clipboard (support tickets, forums)
function asText(hw: HardwareInfo, t: TFn): string {
  const rows = specRows(hw, t);
  const section = (title: string, list: Row[]) =>
    [title, ...list.filter(([, v]) => v).map(([k, v]) => `  ${k}: ${v}`)].join("\n");
  const out = [
    section(t("hw.system"), rows.system),
    section(t("hw.cpu"), rows.cpu),
    section(t("hw.memory"), rows.memory),
  ];
  if (hw.memory.modules.length)
    out.push(
      [t("hw.modules"), ...hw.memory.modules.map((m) =>
        `  ${join(m.slot + ":", fmtBytes(m.size), moduleKind(m, t), fmtSpeed(m), m.manufacturer, m.part_number)}`,
      )].join("\n"),
    );
  if (hw.gpus.length)
    out.push(
      [t("hw.graphics"), ...hw.gpus.map((g) =>
        `  ${join(g.name, g.dedicated ? `(${fmtBytes(g.dedicated)})` : "", g.driver && `${t("hw.driver")} ${g.driver}`)}`,
      )].join("\n"),
    );
  if (hw.disks.length)
    out.push(
      [t("hw.storage"), ...hw.disks.map((d) =>
        `  ${join(d.model, fmtBytes(d.size), d.kind, d.bus && `(${d.bus})`, d.volumes.join(" "))}`,
      )].join("\n"),
    );
  return out.join("\n\n");
}

export function Hardware() {
  const { t } = useI18n();
  const [hw, setHw] = useState<HardwareInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    loadHardware().then(
      (h) => live && setHw(h),
      (e) => live && setError(String(e)),
    );
    return () => {
      live = false;
    };
  }, []);

  const moduleCols = useMemo<ColumnDef<HwMemoryModule>[]>(
    () => [
      { accessorKey: "slot", header: t("hw.slot") },
      {
        accessorKey: "size",
        header: t("hw.capacity"),
        sortDescFirst: true,
        meta: { num: true },
        cell: ({ row }) => fmtBytes(row.original.size),
      },
      { id: "kind", header: t("hw.memType"), accessorFn: (m) => moduleKind(m, t) },
      {
        id: "speed",
        header: t("hw.speed"),
        sortDescFirst: true,
        meta: { num: true },
        accessorFn: (m) => m.configured_mts || m.speed_mts,
        cell: ({ row }) => fmtSpeed(row.original),
      },
      { accessorKey: "manufacturer", header: t("hw.vendor") },
      {
        accessorKey: "part_number",
        header: t("hw.partNumber"),
        cell: ({ row }) => <span className="mono">{row.original.part_number}</span>,
      },
    ],
    [t],
  );

  const diskCols = useMemo<ColumnDef<HwDisk>[]>(
    () => [
      { accessorKey: "index", header: "#", meta: { num: true } },
      { accessorKey: "model", header: t("hw.model") },
      { accessorKey: "kind", header: t("hw.diskType") },
      { accessorKey: "bus", header: t("hw.bus") },
      {
        accessorKey: "size",
        header: t("hw.capacity"),
        sortDescFirst: true,
        meta: { num: true },
        cell: ({ row }) => fmtBytes(row.original.size),
      },
      { id: "volumes", header: t("hw.volumes"), accessorFn: (d) => d.volumes.join(" ") },
    ],
    [t],
  );

  const netCols = useMemo<ColumnDef<HwNet>[]>(
    () => [
      { accessorKey: "name", header: t("hw.adapter") },
      {
        accessorKey: "mac",
        header: "MAC",
        cell: ({ row }) => <span className="mono">{row.original.mac}</span>,
      },
      {
        id: "ips",
        header: t("hw.ips"),
        accessorFn: (n) => n.ips.join(", "),
        cell: ({ row }) => <span className="mono">{row.original.ips.join(", ")}</span>,
      },
    ],
    [t],
  );

  if (error) return <p className="hw-status">{t("hw.error", { e: error })}</p>;
  if (!hw) return <p className="hw-status">{t("hw.loading")}</p>;

  const rows = specRows(hw, t);
  const headline =
    join(hw.board.system_vendor, hw.board.system_model) || hw.os.hostname || t("tab.hardware");

  const copy = async () => {
    try {
      await writeText(asText(hw, t));
      toast.success(t("hw.copied"));
    } catch (e) {
      toast.error(`Error: ${e}`);
    }
  };

  return (
    <div className="hardware">
      <header className="hw-head">
        <div>
          <h1 className="hw-headline">{headline}</h1>
          <p className="hw-subline">
            {join(hw.os.name, hw.os.version)}
            {hw.os.hostname && headline !== hw.os.hostname && ` · ${hw.os.hostname}`}
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={copy}>
          <CopyIcon />
          {t("hw.copy")}
        </Button>
      </header>

      <div className="hw-grid">
        <Block title={t("hw.system")}>
          <SpecList rows={rows.system} />
        </Block>
        <Block title={t("hw.cpu")}>
          <SpecList rows={rows.cpu} />
        </Block>
        <Block title={t("hw.memory")}>
          <SpecList rows={rows.memory} />
        </Block>
        <Block title={t("hw.graphics")}>
          {hw.gpus.length === 0 && <p className="hw-status">{t("na")}</p>}
          {hw.gpus.map((g, i) => (
            <div key={i} className="hw-gpu">
              <h3 className="hw-sub">{g.name}</h3>
              <SpecList
                rows={[
                  [t("hw.vendor"), g.vendor],
                  [t("hw.dedicated"), g.dedicated ? fmtBytes(g.dedicated) : "", true],
                  [t("hw.shared"), g.shared ? fmtBytes(g.shared) : "", true],
                  [t("hw.driver"), g.driver, true],
                ]}
              />
            </div>
          ))}
        </Block>
      </div>

      {hw.memory.modules.length > 0 && (
        <section>
          <h2 className="hw-title">{t("hw.modules")}</h2>
          <DataTable data={hw.memory.modules} columns={moduleCols} getRowId={(m) => m.slot} />
        </section>
      )}
      {hw.disks.length > 0 && (
        <section>
          <h2 className="hw-title">{t("hw.storage")}</h2>
          <DataTable data={hw.disks} columns={diskCols} getRowId={(d) => String(d.index)} />
        </section>
      )}
      {hw.network.length > 0 && (
        <section>
          <h2 className="hw-title">{t("hw.network")}</h2>
          <DataTable data={hw.network} columns={netCols} getRowId={(n) => n.name} />
        </section>
      )}
    </div>
  );
}
