// What the side panel shows: a process (by PID) or a file (by path), or nothing.
// A tiny shared store so menus, table rows and the panel itself can open it
// from anywhere; opening one replaces the other.
import { useSyncExternalStore } from "react";

type Detail = { kind: "process"; pid: number } | { kind: "file"; path: string } | null;

let detail: Detail = null;
const listeners = new Set<() => void>();

function set(next: Detail) {
  detail = next;
  listeners.forEach((l) => l());
}

export const openDetail = (pid: number) => set({ kind: "process", pid });
export const openFileDetail = (path: string) => set({ kind: "file", path });
export const closeDetail = () => set(null);

function useDetail() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => detail,
  );
}

export function useDetailPid() {
  const d = useDetail();
  return d?.kind === "process" ? d.pid : null;
}

export function useDetailFile() {
  const d = useDetail();
  return d?.kind === "file" ? d.path : null;
}
