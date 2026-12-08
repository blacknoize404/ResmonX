// CSV export for tables. Excel reads a CSV with the system list separator, which
// is ";" wherever the decimal mark is ",", so both follow the UI locale.
import { save } from "@tauri-apps/plugin-dialog";
import { saveBytes } from "./tauri";

type Cell = string | number | boolean | null | undefined;

export function toCsv(head: string[], rows: Cell[][], locale?: string): string {
  const dec = (1.5).toLocaleString(locale).includes(",") ? "," : ".";
  const sep = dec === "," ? ";" : ",";
  const cell = (v: Cell) => {
    if (v == null) return "";
    const s = typeof v === "number" ? String(v).replace(".", dec) : String(v);
    return /[";,\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [head, ...rows].map((r) => r.map(cell).join(sep)).join("\r\n");
}

// ResmonX-processes-20261208-1530.csv
export function csvName(base: string, d = new Date()) {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  return `ResmonX-${base}-${stamp}.csv`;
}

// Asks where to save; returns the path, or null when cancelled.
export async function saveCsv(fileName: string, text: string): Promise<string | null> {
  const path = await save({ defaultPath: fileName, filters: [{ name: "CSV", extensions: ["csv"] }] });
  if (!path) return null;
  // BOM so Excel reads it as UTF-8
  const bytes = new TextEncoder().encode("﻿" + text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  await saveBytes(path, btoa(bin));
  return path;
}
