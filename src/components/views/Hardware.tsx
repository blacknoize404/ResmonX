import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { toast } from "sonner";
import { CopyIcon, FileDownIcon, ImageDownIcon } from "lucide-react";
import { save } from "@tauri-apps/plugin-dialog";
import { toPng } from "html-to-image";
import { getVersion } from "@tauri-apps/api/app";
import { TableSkeleton } from "@/components/ui/skeleton";
import { HardwareReport } from "@/components/hardware/HardwareReport";
import { DataTable } from "@/components/tables/DataTable";
import { Button } from "@/components/ui/button";
import { fmtBytes } from "@/lib/format";
import { useI18n, type TFn } from "@/lib/i18n";
import { exportPdf, getHardwareInfo, revealItemInDir, saveBytes, writeText } from "@/lib/tauri";
import type { HardwareInfo, HwDisk, HwMemoryModule, HwNet } from "@/lib/types";
import { fmtSpeed, join, moduleKind, specRows, type Row } from "@/lib/hwFormat";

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

// "ResmonX - ROG Strix G513RM - 2026-12-08": safe as a Windows file name
function exportName(headline: string): string {
  const day = new Date().toISOString().slice(0, 10);
  return `ResmonX - ${headline} - ${day}`.replace(/[\\/:*?"<>|]/g, "-");
}

export function Hardware() {
  const { t } = useI18n();
  // the exported document (see HardwareReport), not the on-screen section
  const report = useRef<HTMLDivElement>(null);
  const [version, setVersion] = useState("");
  const [exporting, setExporting] = useState(false);
  const [hw, setHw] = useState<HardwareInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getVersion().then(setVersion);
  }, []);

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
  if (!hw) return <TableSkeleton cols={2} rows={18} toolbar={false} />;

  const rows = specRows(hw, t);
  const headline =
    join(hw.board.system_vendor, hw.board.system_model) || hw.os.hostname || t("tab.hardware");

  // Ask where to save, write it, then offer to show the file.
  const exportAs = async (kind: "pdf" | "png") => {
    const path = await save({
      defaultPath: `${exportName(headline)}.${kind}`,
      filters: [{ name: kind === "pdf" ? "PDF" : "PNG", extensions: [kind] }],
    });
    if (!path) return;
    setExporting(true);
    try {
      if (kind === "pdf") {
        // printed by WebView2: @media print in index.css keeps only the report
        await exportPdf(path);
      } else {
        const node = report.current;
        if (!node) return;
        const url = await toPng(node, { pixelRatio: 2, backgroundColor: "#ffffff" });
        await saveBytes(path, url.slice(url.indexOf(",") + 1));
      }
      toast.success(t("hw.exported"), {
        action: { label: t("hw.showFile"), onClick: () => void revealItemInDir(path) },
      });
    } catch (e) {
      toast.error(t("hw.exportFailed", { e: String(e) }));
    } finally {
      setExporting(false);
    }
  };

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
      <HardwareReport ref={report} hw={hw} version={version} />
      <header className="hw-head">
        <div>
          <h1 className="hw-headline">{headline}</h1>
          <p className="hw-subline">
            {join(hw.os.name, hw.os.version)}
            {hw.os.hostname && headline !== hw.os.hostname && ` · ${hw.os.hostname}`}
          </p>
        </div>
        <div className="hw-actions">
          <Button variant="secondary" size="sm" onClick={copy}>
            <CopyIcon />
            {t("hw.copy")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={exporting}
            onClick={() => void exportAs("pdf")}
          >
            <FileDownIcon />
            {t("hw.savePdf")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={exporting}
            onClick={() => void exportAs("png")}
          >
            <ImageDownIcon />
            {t("hw.saveImage")}
          </Button>
        </div>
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
