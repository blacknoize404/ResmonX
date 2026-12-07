import type { GpuSnapshot, Snapshot } from "@/lib/types";

// The GPU summarized in the topbar, cards and widget: the dedicated one when
// there is one (it does the heavy work), else the first adapter.
export function mainGpuIndex(s: Snapshot): number {
  const i = s.gpus.findIndex((g) => !g.integrated);
  return i >= 0 ? i : 0;
}

export function mainGpu(s: Snapshot): GpuSnapshot | null {
  return s.gpus[mainGpuIndex(s)] ?? null;
}
