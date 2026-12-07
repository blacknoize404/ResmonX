import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { toast } from "sonner";
import { Sparkline } from "@/components/cards/Sparkline";
import { DataTable } from "@/components/tables/DataTable";
import { UsageBar } from "@/components/tables/UsageBar";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/process/ConfirmProvider";
import { ejectDrive } from "@/lib/tauri";
import { fmtBytes, sevClass } from "@/lib/format";
import { useI18n, type MsgKey } from "@/lib/i18n";
import type { History, PartitionSnapshot, PhysDiskSnapshot, Snapshot } from "@/lib/types";

const KIND_KEYS: Record<PartitionSnapshot["kind"], MsgKey> = {
  efi: "part.efi",
  msr: "part.msr",
  recovery: "part.recovery",
  data: "part.data",
  other: "part.other",
};

const usedPct = (p: PartitionSnapshot) => (p.total ? ((p.total - p.available) / p.total) * 100 : 0);

// Proportional strip of the disk's partitions (like Disk Management); a
// partition with a volume fills by how full it is.
function PartitionStrip({ disk }: { disk: PhysDiskSnapshot }) {
  const { t } = useI18n();
  return (
    <div className="part-strip" aria-hidden="true">
      {disk.partitions.map((p) => {
        const pct = usedPct(p);
        const name = p.mount ? `${p.mount} ${p.label}`.trim() : t(KIND_KEYS[p.kind]);
        return (
          <div
            key={p.number}
            className={p.mount ? "part-seg" : "part-seg system"}
            style={{ flexGrow: p.size }}
            title={`${name} · ${fmtBytes(p.size)}${p.mount ? ` · ${t("part.usedPct", { p: pct.toFixed(0) })}` : ""}`}
          >
            {p.mount && <span className={`part-fill ${sevClass(pct)}`} style={{ width: `${pct}%` }} />}
            <span className="part-name">{p.mount || t(KIND_KEYS[p.kind])}</span>
          </div>
        );
      })}
    </div>
  );
}

function DiskBlock({
  disk,
  history,
  columns,
  onEject,
  ejecting,
}: {
  disk: PhysDiskSnapshot;
  history: History;
  columns: ColumnDef<PartitionSnapshot, any>[];
  onEject: (d: PhysDiskSnapshot) => void;
  ejecting: boolean;
}) {
  const { t } = useI18n();
  const io = history.diskIo[disk.index] ?? [];
  const meta = [disk.kind, disk.bus, fmtBytes(disk.size)].filter(Boolean).join(" · ");
  return (
    <section className="card disk-block">
      <header className="disk-head">
        <div className="disk-id">
          <h3 className="disk-name">
            {t("disk.number", { n: disk.index })}
            {disk.model && <span className="disk-model">{disk.model}</span>}
          </h3>
          <p className="disk-meta">{meta}</p>
        </div>
        {disk.eject_mount && (
          <Button variant="outline" size="sm" disabled={ejecting} onClick={() => onEject(disk)}>
            {t("disk.eject")}
          </Button>
        )}
      </header>

      <div className="disk-graphs">
        <figure className="disk-graph">
          <figcaption>
            <span>{t("col.active")}</span>
            <span className="mono">{disk.active_pct.toFixed(0)}%</span>
          </figcaption>
          <Sparkline values={history.diskActive[disk.index] ?? []} max={100} />
        </figure>
        <figure className="disk-graph">
          <figcaption>
            <span>{t("disk.transfer")}</span>
            <span className="mono">
              {t("disk.readShort")} {fmtBytes(disk.read_bps, "/s")} · {t("disk.writeShort")}{" "}
              {fmtBytes(disk.write_bps, "/s")}
            </span>
          </figcaption>
          <Sparkline values={io} max={Math.max(...io, 1024 * 512)} />
        </figure>
      </div>
      <p className="disk-meta">
        {t("col.queue")} <span className="mono">{disk.queue.toFixed(2)}</span>
      </p>

      {disk.partitions.length > 0 && (
        <>
          <h4 className="sr-only">{t("disk.partitions")}</h4>
          <PartitionStrip disk={disk} />
          <DataTable
            data={disk.partitions}
            columns={columns}
            getRowId={(p) => String(p.number)}
          />
        </>
      )}
    </section>
  );
}

// Storage subtab: one block per physical disk, with its live graphs and the
// partitions that belong to it.
export function Storage({ s, history }: { s: Snapshot; history: History }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [ejecting, setEjecting] = useState<number | null>(null);

  const eject = async (d: PhysDiskSnapshot) => {
    const mount = d.eject_mount;
    if (!mount) return;
    const label = `${t("disk.number", { n: d.index })} ${d.model}`.trim();
    if (!(await confirm(t("disk.confirmEject", { drive: label })))) return;
    setEjecting(d.index);
    try {
      await ejectDrive(mount);
      toast.success(t("disk.ejected", { drive: label }));
    } catch (e) {
      toast.error(t("disk.ejectFailed", { drive: label, e: String(e) }));
    } finally {
      setEjecting(null);
    }
  };

  const columns = useMemo<ColumnDef<PartitionSnapshot, any>[]>(
    () => [
      { accessorKey: "number", header: t("part.number"), meta: { num: true } },
      {
        accessorKey: "mount",
        header: t("col.drive"),
        cell: ({ row }) => `${row.original.mount} ${row.original.label}`.trim() || "—",
      },
      {
        accessorKey: "kind",
        header: t("col.kind"),
        cell: ({ row }) => t(KIND_KEYS[row.original.kind]),
      },
      { accessorKey: "fs", header: t("col.fs") },
      {
        accessorKey: "size",
        header: t("part.size"),
        sortDescFirst: true,
        meta: { num: true },
        cell: ({ row }) => fmtBytes(row.original.size),
      },
      {
        accessorKey: "available",
        header: t("col.free"),
        sortDescFirst: true,
        meta: { num: true },
        cell: ({ row }) => (row.original.mount ? fmtBytes(row.original.available) : ""),
      },
      {
        id: "used",
        header: t("col.usage"),
        sortDescFirst: true,
        meta: { num: true },
        accessorFn: usedPct,
        cell: ({ row }) => (row.original.mount ? <UsageBar pct={usedPct(row.original)} /> : ""),
      },
    ],
    [t],
  );

  if (s.physical_disks.length === 0) return <div className="notice">{t("disk.none")}</div>;
  return (
    <div className="disk-list">
      {[...s.physical_disks]
        .sort((a, b) => a.index - b.index)
        .map((d) => (
          <DiskBlock
            key={d.index}
            disk={d}
            history={history}
            columns={columns}
            onEject={(x) => void eject(x)}
            ejecting={ejecting === d.index}
          />
        ))}
    </div>
  );
}
