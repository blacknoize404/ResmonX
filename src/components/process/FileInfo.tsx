import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CopyIcon, ExternalLinkIcon, FolderOpenIcon, SearchIcon, ShieldCheckIcon, XIcon } from "lucide-react";
import { ProcIcon } from "@/components/tables/ProcIcon";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { closeDetail, useDetailFile } from "@/lib/detail";
import { openVirusTotal, searchWeb } from "@/lib/fileActions";
import { fmtBytes } from "@/lib/format";
import { useI18n, type MsgKey, type TFn } from "@/lib/i18n";
import { fileInfo, fileSha256, revealItemInDir, writeText } from "@/lib/tauri";
import type { FileInfo } from "@/lib/types";

const SIG_KEYS: Record<FileInfo["signature"]["status"], MsgKey> = {
  signed: "file.sig.signed",
  unsigned: "file.sig.unsigned",
  invalid: "file.sig.invalid",
};

// state color only: unsigned warns, a signature that doesn't verify is critical
const SIG_CLASS: Record<FileInfo["signature"]["status"], string> = {
  signed: "badge-run",
  unsigned: "badge-other",
  invalid: "badge-crit",
};

const fileName = (p: string) => p.split(/[\\/]/).pop() || p;
const when = (s: number) => (s ? new Date(s * 1000).toLocaleString() : "—");

/** Run a lookup and turn a failure into a toast (hashing can fail on locked files). */
export async function lookup(what: "vt" | "web", path: string, company: string, t: TFn) {
  try {
    if (what === "vt") {
      toast.info(t("file.vtHashing"));
      await openVirusTotal(path);
    } else {
      await searchWeb(path, company);
    }
  } catch (e) {
    toast.error(`${t("file.lookupFailed")}: ${e}`);
  }
}

// Everything about one file: version resource, dates, signature, SHA-256, and
// the online lookups. Used in the process panel's File tab and the file panel.
export function FileInfoView({ path }: { path: string }) {
  const { t } = useI18n();
  const [info, setInfo] = useState<FileInfo | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const [hashing, setHashing] = useState(false);

  useEffect(() => {
    let alive = true;
    setInfo(null);
    setHash(null);
    fileInfo(path).then(
      (i) => alive && setInfo(i),
      (e) => alive && toast.error(String(e)),
    );
    return () => {
      alive = false;
    };
  }, [path]);

  const computeHash = async () => {
    setHashing(true);
    try {
      setHash(await fileSha256(path));
    } catch (e) {
      toast.error(`${t("file.hashFailed")}: ${e}`);
    } finally {
      setHashing(false);
    }
  };

  const copy = async (text: string) => {
    await writeText(text);
    toast.success(t("toast.copied"));
  };

  if (!path) return <div className="notice">{t("file.noPath")}</div>;
  if (!info)
    return (
      <div className="pd-info" aria-hidden="true">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="skel-line" style={{ width: `${60 + ((i * 13) % 35)}%` }} />
        ))}
      </div>
    );
  if (!info.exists) return <div className="notice">{t("file.missing", { path })}</div>;

  const sig = info.signature;
  const version =
    info.product_version && info.product_version !== info.file_version
      ? `${info.file_version} (${t("file.product")} ${info.product_version})`
      : info.file_version;
  const row = (label: MsgKey, value: string) =>
    value ? (
      <>
        <dt>{t(label)}</dt>
        <dd>{value}</dd>
      </>
    ) : null;

  return (
    <>
      <dl className="pd-info">
        <dt>{t("file.signature")}</dt>
        <dd className="file-sig">
          <span className={`badge ${SIG_CLASS[sig.status]}`}>{t(SIG_KEYS[sig.status])}</span>
          {sig.signer && (
            <span title={sig.issuer ? t("file.issuedBy", { issuer: sig.issuer }) : undefined}>
              {sig.signer}
              {sig.catalog ? ` · ${t("file.catalog")}` : ""}
            </span>
          )}
          {sig.status === "invalid" && sig.error && <span className="file-sig-error">{sig.error}</span>}
        </dd>
        {row("col.description", info.description)}
        {row("file.productName", info.product)}
        {row("col.company", info.company)}
        {row("file.version", version)}
        {row("file.copyright", info.copyright)}
        {row("file.originalName", info.original_name)}
        {row("file.arch", info.arch)}
        <dt>{t("detail.size")}</dt>
        <dd>
          {fmtBytes(info.size)} <span className="file-dim">({info.size.toLocaleString()} B)</span>
        </dd>
        <dt>{t("file.created")}</dt>
        <dd>{when(info.created)}</dd>
        <dt>{t("file.modified")}</dt>
        <dd>{when(info.modified)}</dd>
        <dt>SHA-256</dt>
        <dd>
          {hash ? (
            <>
              <span className="pd-mono pd-wrap">{hash}</span>
              <Button variant="ghost" size="icon-xs" onClick={() => void copy(hash)} aria-label={t("file.copyHash")}>
                <CopyIcon />
              </Button>
            </>
          ) : (
            <Button variant="outline" size="xs" onClick={() => void computeHash()} disabled={hashing}>
              {hashing ? t("file.hashing") : t("file.computeHash")}
            </Button>
          )}
        </dd>
      </dl>
      <div className="file-actions">
        <Button variant="outline" size="xs" onClick={() => void lookup("vt", path, info.company, t)}>
          <ShieldCheckIcon />
          {t("file.virusTotal")}
          <ExternalLinkIcon className="opacity-60" />
        </Button>
        <Button variant="outline" size="xs" onClick={() => void lookup("web", path, info.company, t)}>
          <SearchIcon />
          {t("file.searchWeb")}
          <ExternalLinkIcon className="opacity-60" />
        </Button>
        <Button variant="outline" size="xs" onClick={() => void revealItemInDir(path)}>
          <FolderOpenIcon />
          {t("menu.reveal")}
        </Button>
      </div>
      <p className="files-hint">{t("file.privacy")}</p>
    </>
  );
}

// Side panel for a file that isn't a running process (driver, startup entry…).
export function FileDetail() {
  const { t } = useI18n();
  const path = useDetailFile();

  useEffect(() => {
    if (path === null) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeDetail();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [path]);

  if (path === null) return null;
  return (
    <aside className="pd" aria-label={t("file.title", { name: fileName(path) })}>
      <header className="pd-head">
        <ProcIcon exe={path} />
        <div className="pd-title">
          <h2>{fileName(path)}</h2>
          <p title={path}>{path}</p>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={closeDetail} aria-label={t("detail.close")}>
          <XIcon />
        </Button>
      </header>
      <FileInfoView key={path} path={path} />
    </aside>
  );
}
