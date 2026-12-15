// A filter a launch asked for (--filter, --path, --name with several
// matches), waiting for the table it targets. Tables take it by key
// (DataTable's filterKey, or columnsKey): it may arrive before the table is
// mounted, e.g. while Disk > In use is still loading.
import { useSyncExternalStore } from "react";

interface Intent {
  key: string;
  text: string;
}

let pending: Intent | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function setFilterIntent(key: string, text: string) {
  pending = { key, text };
  emit();
}

/** The filter waiting for `key`, if any. Call `takeFilterIntent` once applied. */
export function useFilterIntent(key: string | undefined): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => (key && pending?.key === key ? pending.text : null),
  );
}

export function takeFilterIntent() {
  pending = null;
  emit();
}
