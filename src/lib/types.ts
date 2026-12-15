// TS interfaces mirror the Rust #[derive(Serialize)] structs 1:1 (snake_case).
// Change one, change the other.

export interface CpuSnapshot {
  name: string;
  usage: number;
  per_core: number[];
  freq_mhz: number;
  base_mhz: number;
  cores: number;
}

export interface MemorySnapshot {
  total: number;
  used: number;
  swap_total: number;
  swap_used: number;
  commit: number;
  commit_limit: number;
  standby: number;
  modified: number;
  free: number;
  hard_faults_ps: number;
}

export interface ProcessSnapshot {
  pid: number;
  name: string;
  exe: string;
  cpu: number;
  memory: number;
  virtual_memory: number;
  threads: number;
  read_bps: number;
  write_bps: number;
  parent: number; // 0 = no (live) parent
  app: boolean; // owns an app window, or helps a same-exe process that does
  window_pid: number; // process owning that app window (itself or an ancestor); 0 = none
  hung: boolean; // its own window is not responding
  suspended: boolean; // every thread suspended (by ResmonX, another tool or Windows)
  user: string; // owning account; empty when out of reach
  description: string; // exe FileDescription
  company: string; // exe CompanyName
  cmdline: string; // capped at ~2 KB
  start_time: number; // unix seconds
}

export interface NicSnapshot {
  name: string;
  rx_bps: number;
  tx_bps: number;
}

export interface Connection {
  pid: number;
  process: string;
  protocol: string;
  local: string;
  remote: string;
  state: string;
}

export interface PartitionSnapshot {
  number: number;
  kind: "efi" | "msr" | "recovery" | "data" | "other";
  size: number;
  mount: string; // "C:", empty without a drive letter
  label: string;
  fs: string;
  total: number;
  available: number;
}

export interface PhysDiskSnapshot {
  index: number;
  model: string;
  kind: string; // NVMe SSD, SSD, HDD
  bus: string;
  size: number;
  active_pct: number;
  read_bps: number;
  write_bps: number;
  queue: number;
  eject_mount: string | null;
  partitions: PartitionSnapshot[];
}

export interface DiskSnapshot {
  name: string;
  mount: string;
  fs: string;
  total: number;
  available: number;
  removable: boolean;
  ejectable: boolean; // external drive that can be safely removed
  active_pct: number;
  queue: number;
}

export interface ServiceSnapshot {
  name: string;
  display: string;
  pid: number;
  state: string;
  start_type: string; // auto, delayed, manual, disabled, boot, system; "" until read
  path: string;
  description: string;
}

export type StartupSource =
  | "run_user"
  | "run_machine"
  | "run_machine32"
  | "folder_user"
  | "folder_machine"
  | "task";

export interface StartupItem {
  id: string; // "<source>|<name>"
  source: StartupSource;
  name: string; // registry value, or file name in the Startup folder
  command: string;
  target: string; // resolved executable, "" if unknown
  location: string; // registry key or folder
  enabled: boolean;
  disabled_at: number | null; // unix seconds
  description: string;
  company: string;
  exists: boolean; // false when the target is gone
  trigger: "" | "logon" | "boot"; // tasks only: at sign-in or at startup
}

export interface NetProcSnapshot {
  pid: number;
  name: string;
  sent_bps: number;
  recv_bps: number;
}

export interface FileActivitySnapshot {
  pid: number;
  name: string;
  file: string;
  read_bps: number;
  write_bps: number;
}

export interface GpuProcess {
  pid: number;
  name: string;
  utilization: number;
  dedicated: number;
  shared: number;
}

export interface GpuSnapshot {
  name: string;
  vendor: string;
  integrated: boolean;
  utilization: number;
  engines: [string, number][]; // busiest engine types, e.g. ["3D", 12]
  dedicated_used: number;
  dedicated_total: number;
  shared_used: number;
  shared_total: number;
  // NVIDIA only (NVML)
  temp: number | null;
  power_w: number | null;
  clock_core: number | null;
  clock_core_max: number | null;
  clock_mem: number | null;
  clock_mem_max: number | null;
  pstate: string | null;
  processes: GpuProcess[];
}

export interface BatterySnapshot {
  percent: number;
  ac_online: boolean;
  charging: boolean;
  discharging: boolean;
  saver: boolean;
  rate_mw: number;
  remaining_mwh: number;
  full_mwh: number;
  design_mwh: number;
  voltage_mv: number;
  chemistry: string;
  time_remaining_s: number | null;
}

// a file held open by a process (on-demand list, not in the snapshot)
export interface DriverInfo {
  name: string; // service name, or the file name when there is no service
  display: string;
  kind: "kernel" | "filesystem" | "";
  state: string; // service state code
  start_type: string; // boot, system, auto, manual, disabled; "" without a service
  path: string;
  description: string;
  company: string;
  loaded: boolean;
  base: number; // load address, 0 when unknown
  service: boolean;
  exists: boolean;
}

// One History entry (monitor/history.rs). Field meaning by kind:
// proc_start: detail = command line, extra = parent PID
// proc_end: num = lifetime s (0 unknown), extra = exit code
// conn_open / conn_close: detail = remote, extra = "TCP local"
// listen_open / listen_close: detail = local address, extra = protocol
// high_cpu: num = peak %, extra = seconds it lasted
// sys: name = provider, detail = message, extra = log, num = event id, level
/** One point of a statistics series (or the whole range); arrays follow
 * cpu %, memory %, gpu %, disk read, disk write, net down, net up (B/s). */
/** File details from file_info (monitor/fileinfo.rs). */
export interface FileInfo {
  path: string;
  exists: boolean;
  size: number;
  created: number; // unix seconds, 0 unknown
  modified: number;
  file_version: string;
  product_version: string;
  product: string;
  description: string;
  company: string;
  copyright: string;
  original_name: string;
  arch: string; // "x64", "x86", "ARM64"… or "" if not an executable
  signature: {
    status: "signed" | "unsigned" | "invalid";
    signer: string;
    issuer: string;
    catalog: boolean; // signed through a system catalog
    error: string; // why an invalid signature failed
  };
}

export interface StatsAgg {
  t: number;
  n: number;
  avg: number[];
  lo: number[];
  hi: number[];
}

export interface StatsReport {
  from: number;
  to: number;
  step: number;
  summary: StatsAgg | null;
  points: StatsAgg[];
}

export interface HistoryEvent {
  id: number;
  ts: number; // unix ms
  kind: string;
  pid: number;
  name: string;
  path: string;
  detail: string;
  extra: string;
  num: number;
  level: number; // sys: 1 critical, 2 error, 3 warning
}

export interface DeviceInfo {
  id: string; // device instance id
  name: string;
  class: string; // setup class description, localized
  manufacturer: string;
  service: string; // driver service name, "" when none
  problem: number; // Device Manager problem code, 0 = working
}

export interface ModuleInfo {
  name: string;
  path: string;
  base: number;
  size: number;
  description: string;
  company: string;
}

export interface OpenFile {
  pid: number;
  path: string;
}

// active WFP block rule (dropped when ResmonX exits)
export interface FirewallRule {
  id: number;
  kind: "process" | "ip";
  target: string;
  label: string;
}

export interface Snapshot {
  cpu: CpuSnapshot;
  memory: MemorySnapshot;
  kernel: KernelSnapshot;
  processes: ProcessSnapshot[];
  nics: NicSnapshot[];
  connections: Connection[];
  disks: DiskSnapshot[];
  physical_disks: PhysDiskSnapshot[];
  services: ServiceSnapshot[];
  gpus: GpuSnapshot[]; // every adapter, integrated included
  battery: BatterySnapshot | null;
  etw: boolean;
  net_procs: NetProcSnapshot[];
  file_activity: FileActivitySnapshot[];
  firewall_rules: FirewallRule[];
}

// rolling history for sparklines
export interface History {
  cpu: number[];
  cores: number[][]; // per logical core
  mem: number[];
  rx: number[];
  tx: number[];
  gpu: number[]; // main GPU (see mainGpu)
  gpus: number[][]; // per adapter, same order as Snapshot.gpus
  read: number[];
  write: number[];
  // per physical disk number: activity % and read + write bytes/s
  diskActive: Record<number, number[]>;
  diskIo: Record<number, number[]>;
  batt: number[];
  battMw: number[];
  nonpaged: number[]; // kernel non-paged pool, bytes
}

// the connection a row points at, when it has one
export interface CtxConn {
  protocol: string;
  local: string;
  remote: string;
}

// process target for the row context menu
export interface CtxTarget {
  pid: number;
  name: string;
  exe: string;
  conn?: CtxConn;
  windowPid?: number; // app window to switch to, when it has one
}

// ---- hardware inventory (get_hardware_info; mirrors monitor/hardware.rs) ----
export interface HwCpu {
  name: string;
  vendor: string;
  socket: string;
  physical_cores: number;
  logical_cores: number;
  base_mhz: number;
  l1_kb: number;
  l2_kb: number;
  l3_kb: number;
}
export interface HwMemoryModule {
  slot: string;
  size: number;
  kind: string;
  form_factor: string;
  speed_mts: number;
  configured_mts: number;
  manufacturer: string;
  part_number: string;
}
export interface HwMemory {
  total: number;
  slots_total: number;
  slots_used: number;
  modules: HwMemoryModule[];
}
export interface HwGpu {
  name: string;
  vendor: string;
  dedicated: number;
  shared: number;
  driver: string;
}
export interface HwDisk {
  index: number;
  model: string;
  size: number;
  kind: string;
  bus: string;
  volumes: string[];
}
export interface HwNet {
  name: string;
  mac: string;
  ips: string[];
}
export interface HwBoard {
  system_vendor: string;
  system_model: string;
  board_vendor: string;
  board_model: string;
  bios_vendor: string;
  bios_version: string;
  bios_date: string;
}
export interface HwOs {
  name: string;
  version: string;
  build: string;
  hostname: string;
  boot_time: number;
}
export interface HardwareInfo {
  os: HwOs;
  board: HwBoard;
  cpu: HwCpu;
  memory: HwMemory;
  gpus: HwGpu[];
  disks: HwDisk[];
  network: HwNet[];
}

// Programs section (list_programs; mirrors monitor/programs.rs)
export interface Program {
  id: string; // "<scope>|<subkey>"
  scope: "machine" | "machine32" | "user";
  name: string;
  publisher: string;
  version: string;
  install_date: string; // "YYYY-MM-DD" or ""
  size: number; // bytes, as declared by the installer; 0 if unknown
  location: string;
  uninstall: string;
  modify: string; // repair / change command, "" if none
  icon: string; // exe or icon file that represents it
  key: string; // full registry key
  system_component: boolean;
  update: boolean;
  uninstaller_exists: boolean;
}

// GetPerformanceInfo totals (mirrors KernelSnapshot in monitor/mod.rs)
export interface KernelSnapshot {
  paged_pool: number;
  nonpaged_pool: number;
  system_cache: number;
  commit_peak: number;
  handles: number;
  threads: number;
  processes: number;
  uptime_s: number;
}
