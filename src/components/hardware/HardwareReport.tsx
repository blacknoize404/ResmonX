import { forwardRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { fmtBytes } from "@/lib/format";
import { fmtSpeed, join, moduleKind, specRows, type Row } from "@/lib/hwFormat";
import { useI18n } from "@/lib/i18n";
import type { HardwareInfo } from "@/lib/types";

// The app icon, inline so the image export needs no asset fetch.
function Logo({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="96 96 832 832" aria-hidden="true">
      <rect x="96" y="96" width="832" height="832" rx="196" fill="#111214" />
      <path d={TRACE} fill="none" stroke="#79a6d8" strokeWidth="36" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// The logo's ECG line on its own: the watermark and the header's echo of it.
const TRACE =
  "M 132 660 L 250 660 L 288 544 L 340 738 L 396 280 C 520 256 600 320 592 404 C 586 476 512 516 460 500 L 648 764 L 696 500 L 742 660 L 892 660";

function Trace({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="120 240 784 540" aria-hidden="true">
      <path d={TRACE} fill="none" stroke="currentColor" strokeWidth="30" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// A heartbeat across the band, as on the landing page: flat, one beat, flat.
function Pulse() {
  return (
    <svg className="rp-band-trace" viewBox="0 0 600 40" preserveAspectRatio="none" aria-hidden="true">
      <path
        d="M0 20 H372 L382 20 L389 7 L398 33 L406 20 H600"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rp-card">
      <h2 className="rp-h2">{title}</h2>
      {children}
    </section>
  );
}

function Specs({ rows }: { rows: Row[] }) {
  return (
    <dl className="rp-specs">
      {rows
        .filter(([, v]) => v)
        .map(([k, v, mono]) => (
          <div key={k} className="rp-spec">
            <dt>{k}</dt>
            <dd className={mono ? "rp-mono" : undefined}>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

// A static table for paper: no sorting or filtering, so not DataTable.
function Table({ title, head, rows }: { title: string; head: string[]; rows: ReactNode[][] }) {
  if (!rows.length) return null;
  return (
    <section className="rp-block">
      <h2 className="rp-h2">{title}</h2>
      <table className="rp-table">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/**
 * The exported spec sheet: white paper in the app's identity (its accent,
 * type and cards), branded header, logo watermark. Rendered into <body>, off
 * screen: `@media print` shows only this for the PDF, and the image export
 * draws it as is.
 */
export const HardwareReport = forwardRef<HTMLDivElement, { hw: HardwareInfo; version: string }>(
  function HardwareReport({ hw, version }, ref) {
    const { t, lang } = useI18n();
    const rows = specRows(hw, t);
    const vendor = hw.board.system_model ? hw.board.system_vendor : "";
    const model = hw.board.system_model || hw.board.system_vendor || hw.os.hostname;
    const now = new Date().toLocaleString(lang === "es" ? "es-ES" : "en-US", {
      dateStyle: "long",
      timeStyle: "short",
    });
    const diskTotal = hw.disks.reduce((a, d) => a + d.size, 0);
    // the figures people look for first
    const facts: [string, string][] = [
      [t("hw.cpu"), hw.cpu.name],
      [t("hw.memory"), fmtBytes(hw.memory.total)],
      [t("hw.storage"), diskTotal ? fmtBytes(diskTotal) : ""],
      [t("hw.graphics"), hw.gpus.map((g) => g.name).join(" · ")],
    ];

    return createPortal(
      <div className="rp-root">
        <div className="rp" ref={ref}>
          <Trace className="rp-watermark" />

          <header className="rp-band">
            <Logo size={46} />
            <div className="rp-brand">
              <div className="rp-name">ResmonX</div>
              <div className="rp-doc">{t("report.title")}</div>
            </div>
            <Pulse />
            <div className="rp-meta">
              <div>{now}</div>
              {hw.os.hostname && <div className="rp-mono">{hw.os.hostname}</div>}
            </div>
          </header>

          <div className="rp-hero">
            {vendor && <div className="rp-vendor">{vendor}</div>}
            <h1 className="rp-title">{model}</h1>
            <p className="rp-sub">{join(hw.os.name, hw.os.version, hw.os.build && `· ${hw.os.build}`)}</p>
            <div className="rp-facts">
              {facts
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k} className="rp-fact">
                    <div className="rp-fact-k">{k}</div>
                    <div className="rp-fact-v">{v}</div>
                  </div>
                ))}
            </div>
          </div>

          <div className="rp-grid">
            <Section title={t("hw.system")}>
              <Specs rows={rows.system} />
            </Section>
            <Section title={t("hw.cpu")}>
              <Specs rows={rows.cpu} />
            </Section>
            <Section title={t("hw.memory")}>
              <Specs rows={rows.memory} />
            </Section>
            <Section title={t("hw.graphics")}>
              {hw.gpus.map((g, i) => (
                <div key={i} className="rp-gpu">
                  <div className="rp-gpu-name">{g.name}</div>
                  <Specs
                    rows={[
                      [t("hw.vendor"), g.vendor],
                      [t("hw.dedicated"), g.dedicated ? fmtBytes(g.dedicated) : "", true],
                      [t("hw.shared"), g.shared ? fmtBytes(g.shared) : "", true],
                      [t("hw.driver"), g.driver, true],
                    ]}
                  />
                </div>
              ))}
            </Section>
          </div>

          <Table
            title={t("hw.modules")}
            head={[t("hw.slot"), t("hw.capacity"), t("hw.memType"), t("hw.speed"), t("hw.vendor"), t("hw.partNumber")]}
            rows={hw.memory.modules.map((m) => [
              m.slot,
              <span className="rp-mono">{fmtBytes(m.size)}</span>,
              moduleKind(m, t),
              <span className="rp-mono">{fmtSpeed(m)}</span>,
              m.manufacturer,
              <span className="rp-mono">{m.part_number}</span>,
            ])}
          />
          <Table
            title={t("hw.storage")}
            head={["#", t("hw.model"), t("hw.diskType"), t("hw.bus"), t("hw.capacity"), t("hw.volumes")]}
            rows={hw.disks.map((d) => [
              <span className="rp-mono">{d.index}</span>,
              d.model,
              d.kind,
              d.bus,
              <span className="rp-mono">{fmtBytes(d.size)}</span>,
              d.volumes.join(" "),
            ])}
          />
          <Table
            title={t("hw.network")}
            head={[t("hw.adapter"), "MAC", t("hw.ips")]}
            rows={hw.network.map((n) => [
              n.name,
              <span className="rp-mono">{n.mac}</span>,
              <span className="rp-mono">{n.ips.join(", ")}</span>,
            ])}
          />

          <footer className="rp-foot">
            <span>{t("report.generated", { v: version, date: now })}</span>
            <Logo size={16} />
          </footer>
        </div>
      </div>,
      document.body,
    );
  },
);
