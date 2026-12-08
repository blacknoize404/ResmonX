// Which process the detail panel shows (null = closed). A tiny shared store so
// the process menu, table rows and the panel itself can open it from anywhere.
import { useSyncExternalStore } from "react";

let pid: number | null = null;
const listeners = new Set<() => void>();

function set(next: number | null) {
  pid = next;
  listeners.forEach((l) => l());
}

export const openDetail = (p: number) => set(p);
export const closeDetail = () => set(null);

export function useDetailPid() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => pid,
  );
}
