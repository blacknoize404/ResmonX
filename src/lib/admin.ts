// Whether monitoring runs with admin rights, and asking for them on demand.
// Shared store: the top bar button and the section notices read the same state.
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { elevate, getAdminStatus } from "@/lib/tauri";

interface AdminState {
  elevated: boolean | null; // null until the backend answers
  busy: boolean; // UAC prompt open
}

let state: AdminState = { elevated: null, busy: false };
const listeners = new Set<() => void>();

function set(patch: Partial<AdminState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

// The backend is set up while the window loads (behind the startup UAC prompt),
// so the first ask can fail: retry until it answers.
async function refresh(retries = 20) {
  try {
    set({ elevated: (await getAdminStatus()).elevated });
  } catch {
    if (retries > 0) setTimeout(() => void refresh(retries - 1), 1000);
  }
}
void refresh();

/** Start the elevated helper (UAC prompt). Messages are passed in translated. */
export async function requestAdmin(msg: { ok: string; cancelled: string; failed: string }) {
  if (state.busy) return;
  set({ busy: true });
  try {
    await elevate();
    set({ elevated: true });
    toast.success(msg.ok);
  } catch (e) {
    if (String(e) === "cancelled") toast.info(msg.cancelled);
    else toast.error(`${msg.failed}: ${e}`);
  } finally {
    set({ busy: false });
  }
}

export function useAdmin(): AdminState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
