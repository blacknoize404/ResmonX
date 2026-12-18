pub mod appwin;
mod battery;
pub mod control;
mod cpufreq;
pub mod devices;
pub mod drivers;
pub mod eject;
pub mod fileinfo;
mod etw;
mod eventlog;
pub mod history;
pub mod firewall;
pub mod handles;
pub mod hardware;
mod gpu;
pub mod icons;
pub mod modules;
mod net;
mod pdh;
mod procinfo;
mod procmem;
pub mod stats;
mod services;
pub mod programs;
pub mod taskmgr;
pub mod tuning;
pub mod schedtasks;
pub mod startup;
mod threads;

use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;
use sysinfo::{Disks, Networks, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

#[derive(Serialize)]
pub struct CpuSnapshot {
    name: String,
    usage: f32,
    per_core: Vec<f32>,
    freq_mhz: f64,
    base_mhz: u64,
    cores: usize,
}

#[derive(Serialize)]
pub struct MemorySnapshot {
    total: u64,
    used: u64,
    swap_total: u64,
    swap_used: u64,
    commit: u64,
    commit_limit: u64,
    standby: u64,
    modified: u64,
    free: u64,
    hard_faults_ps: f64,
}

/// System-wide counters from GetPerformanceInfo: kernel memory (a non-paged
/// pool that keeps growing points at a driver leak) and object totals.
#[derive(Serialize, Default)]
pub struct KernelSnapshot {
    paged_pool: u64,
    nonpaged_pool: u64,
    system_cache: u64,
    commit_peak: u64,
    handles: u32,
    threads: u32,
    processes: u32,
    uptime_s: u64,
}

fn kernel() -> KernelSnapshot {
    use windows::Win32::System::ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION};
    let mut pi = PERFORMANCE_INFORMATION {
        cb: std::mem::size_of::<PERFORMANCE_INFORMATION>() as u32,
        ..Default::default()
    };
    if unsafe { GetPerformanceInfo(&mut pi, pi.cb) }.is_err() {
        return KernelSnapshot::default();
    }
    let page = pi.PageSize as u64;
    KernelSnapshot {
        paged_pool: pi.KernelPaged as u64 * page,
        nonpaged_pool: pi.KernelNonpaged as u64 * page,
        system_cache: pi.SystemCache as u64 * page,
        commit_peak: pi.CommitPeak as u64 * page,
        handles: pi.HandleCount,
        threads: pi.ThreadCount,
        processes: pi.ProcessCount,
        uptime_s: System::uptime(),
    }
}

#[derive(Serialize)]
pub struct ProcessSnapshot {
    pid: u32,
    name: String,
    exe: String,
    cpu: f32,
    memory: u64,
    virtual_memory: u64,
    threads: u32,
    read_bps: u64,
    write_bps: u64,
    /// parent PID, 0 when it has none or the parent exited and its PID was reused
    parent: u32,
    /// part of an app (Task Manager's "Apps" group): owns a visible window, or
    /// descends from a process of the same exe that does (browser helpers)
    app: bool,
    /// PID owning the app window this process belongs to (itself or the
    /// same-exe ancestor); 0 for background processes. "Switch to" targets it.
    window_pid: u32,
    /// its own app window is not responding
    hung: bool,
    /// every thread is suspended (by ResmonX, another tool or Windows)
    suspended: bool,
    /// owning account ("SYSTEM", the user…); empty if the token is out of reach
    user: String,
    /// FileDescription / CompanyName of the exe
    description: String,
    company: String,
    cmdline: String,
    /// unix seconds
    start_time: u64,
}

#[derive(Serialize)]
pub struct NetProcSnapshot {
    pid: u32,
    name: String,
    sent_bps: u64,
    recv_bps: u64,
}

#[derive(Serialize)]
pub struct FileActivitySnapshot {
    pid: u32,
    name: String,
    file: String,
    read_bps: u64,
    write_bps: u64,
}

#[derive(Serialize)]
pub struct DiskSnapshot {
    name: String,
    mount: String,
    fs: String,
    total: u64,
    available: u64,
    removable: bool,
    /// external drive the user can safely remove (USB/SD/removable media)
    ejectable: bool,
    active_pct: f64,
    queue: f64,
}

/// One partition of a physical disk; the volume fields are empty when it has
/// no drive letter (EFI, recovery…).
#[derive(Serialize)]
pub struct PartitionSnapshot {
    number: u32,
    kind: String, // efi, msr, recovery, data, other
    size: u64,
    mount: String,
    label: String,
    fs: String,
    total: u64,
    available: u64,
}

#[derive(Serialize)]
pub struct PhysDiskSnapshot {
    index: u32,
    model: String,
    kind: String,
    bus: String,
    size: u64,
    active_pct: f64,
    read_bps: u64,
    write_bps: u64,
    queue: f64,
    /// mount of a volume to eject the whole device with, if it's removable
    eject_mount: Option<String>,
    partitions: Vec<PartitionSnapshot>,
}

/// Disk models and partition tables: re-read only when the set of mounted
/// volumes changes (a drive plugged in or removed), not every tick.
#[derive(Default)]
struct DiskLayout {
    key: String,
    disks: Vec<(hardware::DiskInfo, Vec<hardware::PartInfo>)>,
    // mount -> (disk number, partition number)
    volumes: HashMap<String, (u32, u32)>,
}

impl DiskLayout {
    fn refresh(&mut self, mounts: &[String]) {
        let key = mounts.join("|");
        if key == self.key && !self.disks.is_empty() {
            return;
        }
        self.key = key;
        self.disks = hardware::disks().into_iter().map(|d| {
            let parts = hardware::partitions(d.index);
            (d, parts)
        }).collect();
        self.volumes = mounts
            .iter()
            .filter_map(|m| {
                let h = eject::volume_path(m).and_then(|p| eject::open(&p, 0))?;
                let n = eject::device_number(&h)?;
                Some((m.clone(), (n.DeviceNumber, n.PartitionNumber)))
            })
            .collect();
    }
}

#[derive(Serialize)]
pub struct NicSnapshot {
    name: String,
    rx_bps: u64,
    tx_bps: u64,
}

#[derive(Serialize)]
pub struct Snapshot {
    cpu: CpuSnapshot,
    memory: MemorySnapshot,
    kernel: KernelSnapshot,
    processes: Vec<ProcessSnapshot>,
    nics: Vec<NicSnapshot>,
    connections: Vec<net::Connection>,
    disks: Vec<DiskSnapshot>,
    physical_disks: Vec<PhysDiskSnapshot>,
    services: Vec<services::ServiceSnapshot>,
    gpus: Vec<gpu::GpuSnapshot>,
    battery: Option<battery::BatterySnapshot>,
    etw: bool,
    net_procs: Vec<NetProcSnapshot>,
    file_activity: Vec<FileActivitySnapshot>,
    firewall_rules: Vec<firewall::Rule>,
}

pub struct MonitorState(Mutex<Inner>);

struct Inner {
    sys: System,
    networks: Networks,
    disks: Disks,
    gpu: gpu::GpuMonitor,
    battery: battery::BatteryMonitor,
    cpufreq: cpufreq::CpuFreq,
    counters: pdh::SysCounters,
    etw: etw::EtwMonitor,
    last: Instant,
    // mount -> ejectable; probed once per mount (an IOCTL per drive per tick is waste)
    ejectable: HashMap<String, bool>,
    procinfo: procinfo::Cache,
    services: services::Services,
    layout: DiskLayout,
    history: history::History,
    stats: stats::Stats,
}

// What sysinfo refreshes per process: its defaults plus the command line,
// which (like the exe path) is read once, when the process first shows up.
fn proc_refresh() -> ProcessRefreshKind {
    ProcessRefreshKind::nothing()
        .with_memory()
        .with_cpu()
        .with_disk_usage()
        .with_exe(UpdateKind::OnlyIfNotSet)
        .with_cmd(UpdateKind::OnlyIfNotSet)
        .with_tasks()
}

// Arguments as one line, quoting the ones with spaces; capped, since a
// browser helper's line can run to kilobytes and every byte crosses the pipe.
fn cmdline(args: &[std::ffi::OsString]) -> String {
    let mut line = args
        .iter()
        .map(|a| {
            let a = a.to_string_lossy();
            if a.contains(' ') && !a.starts_with('"') { format!("\"{a}\"") } else { a.into_owned() }
        })
        .collect::<Vec<_>>()
        .join(" ");
    if line.len() > 2048 {
        let mut cut = 2048;
        while !line.is_char_boundary(cut) {
            cut -= 1;
        }
        line.truncate(cut);
        line.push('…');
    }
    line
}

/// "C:\" -> "C:" (PDH LogicalDisk instance).
fn disk_instance(mount: &str) -> String {
    mount.trim_end_matches('\\').to_string()
}

impl MonitorState {
    pub fn new() -> Self {
        let mut sys = System::new();
        sys.refresh_cpu_all();
        sys.refresh_memory();
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, proc_refresh());
        let disks = Disks::new_with_refreshed_list();
        let instances: Vec<String> = disks
            .list()
            .iter()
            .map(|d| disk_instance(&d.mount_point().to_string_lossy()))
            .collect();
        Self(Mutex::new(Inner {
            sys,
            networks: Networks::new_with_refreshed_list(),
            disks,
            gpu: gpu::GpuMonitor::new(),
            battery: battery::BatteryMonitor::new(),
            cpufreq: cpufreq::CpuFreq::new(),
            counters: pdh::SysCounters::new(&instances),
            etw: etw::EtwMonitor::new(),
            last: Instant::now(),
            ejectable: HashMap::new(),
            procinfo: procinfo::Cache::default(),
            services: services::Services::new(),
            layout: DiskLayout::default(),
            history: history::History::new(),
            stats: stats::Stats::new(),
        }))
    }
}

impl MonitorState {
    /// Start, stop, restart a service or change its start type; its cached
    /// configuration is re-read on the next tick.
    pub fn service_control(&self, name: &str, action: &str) -> Result<(), String> {
        let r = services::control(name, action);
        self.0.lock().unwrap().services.invalidate(name);
        r
    }

    /// History events newer than `after` (0: all kept), oldest first.
    pub fn history_since(&self, after: u64) -> Vec<history::HistoryEvent> {
        self.0.lock().unwrap().history.since(after)
    }

    pub fn history_clear(&self) {
        self.0.lock().unwrap().history.clear();
    }

    /// Min / average / max of the headline metrics over the last `range_s` seconds.
    pub fn stats(&self, range_s: u64) -> stats::StatsReport {
        self.0.lock().unwrap().stats.report(range_s)
    }

    pub fn stats_clear(&self) {
        self.0.lock().unwrap().stats.clear();
    }

    pub fn snapshot(&self) -> Snapshot {
    let inner = &mut *self.0.lock().unwrap();
    let elapsed = inner.last.elapsed().as_secs_f64().max(0.2);
    inner.last = Instant::now();

    inner.sys.refresh_cpu_all();
    inner.sys.refresh_memory();
    inner.sys.refresh_processes_specifics(ProcessesToUpdate::All, true, proc_refresh());
    inner.networks.refresh(true);
    // re-lists too (true): drives plugged in or removed show up
    inner.disks.refresh(true);
    inner.counters.collect();
    let thread_map = threads::scan();
    // reliable working set by pid (sysinfo returns 0 for processes like vmmemWSL)
    let ws_map = procmem::working_sets();
    let app_windows = appwin::app_windows();

    let cores = inner.sys.cpus().len().max(1);
    let names: HashMap<u32, String> = inner
        .sys
        .processes()
        .iter()
        .map(|(pid, p)| (pid.as_u32(), p.name().to_string_lossy().into_owned()))
        .collect();

    let perf = inner.cpufreq.performance_percent().unwrap_or(100.0);
    let base_mhz = inner.sys.cpus().first().map(|c| c.frequency()).unwrap_or(0);
    let cpu = CpuSnapshot {
        name: inner
            .sys
            .cpus()
            .first()
            .map(|c| c.brand().trim().to_string())
            .unwrap_or_default(),
        usage: inner.sys.global_cpu_usage(),
        per_core: inner.sys.cpus().iter().map(|c| c.cpu_usage()).collect(),
        freq_mhz: base_mhz as f64 * perf / 100.0,
        base_mhz,
        cores,
    };

    let mem = inner.counters.memory();
    let memory = MemorySnapshot {
        total: inner.sys.total_memory(),
        used: inner.sys.used_memory(),
        swap_total: inner.sys.total_swap(),
        swap_used: inner.sys.used_swap(),
        commit: mem.committed,
        commit_limit: mem.commit_limit,
        standby: mem.standby,
        modified: mem.modified,
        free: mem.free_zero,
        hard_faults_ps: mem.hard_faults_ps,
    };

    // A parent is only valid if it started before the child: Windows reuses
    // PIDs, so a stale parent PID can point at an unrelated, newer process.
    let started: HashMap<u32, u64> = inner
        .sys
        .processes()
        .iter()
        .map(|(pid, p)| (pid.as_u32(), p.start_time()))
        .collect();
    let procinfo = &mut inner.procinfo;
    let mut processes: Vec<ProcessSnapshot> = inner
        .sys
        .processes()
        .values()
        .map(|p| {
            let parent = p
                .parent()
                .map(|pp| pp.as_u32())
                .filter(|pp| {
                    started
                        .get(pp)
                        .is_some_and(|&t| t <= p.start_time() && *pp != p.pid().as_u32())
                })
                .unwrap_or(0);
            let du = p.disk_usage();
            let exe = p.exe().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default();
            let info = procinfo.exe(&exe);
            let pid = p.pid().as_u32();
            // if sysinfo couldn't read the memory (0), use the system working set
            let mem = p.memory();
            let memory = if mem == 0 { ws_map.get(&pid).copied().unwrap_or(0) } else { mem };
            ProcessSnapshot {
                pid,
                name: p.name().to_string_lossy().into_owned(),
                user: procinfo.user(pid, p.start_time()),
                description: info.description,
                company: info.company,
                cmdline: cmdline(p.cmd()),
                start_time: p.start_time(),
                exe,
                cpu: p.cpu_usage() / cores as f32,
                memory,
                virtual_memory: p.virtual_memory(),
                threads: thread_map.get(&pid).map(|t| t.count).unwrap_or(0),
                suspended: thread_map.get(&pid).is_some_and(|t| t.suspended),
                read_bps: (du.read_bytes as f64 / elapsed) as u64,
                write_bps: (du.written_bytes as f64 / elapsed) as u64,
                parent,
                app: app_windows.contains_key(&pid),
                window_pid: if app_windows.contains_key(&pid) { pid } else { 0 },
                hung: app_windows.get(&pid).is_some_and(|w| w.hung),
            }
        })
        .collect();
    let live: std::collections::HashSet<(u32, u64)> =
        processes.iter().map(|p| (p.pid, p.start_time)).collect();
    inner.procinfo.prune(&live);
    // helpers of an app (same exe, below the windowed process) join its group
    let info: HashMap<u32, (u32, String, u32)> =
        processes.iter().map(|p| (p.pid, (p.parent, p.exe.clone(), p.window_pid))).collect();
    for p in processes.iter_mut().filter(|p| !p.app && !p.exe.is_empty()) {
        let mut cur = p.parent;
        for _ in 0..32 {
            match info.get(&cur) {
                Some((parent, exe, window_pid)) if *exe == p.exe => {
                    if *window_pid != 0 {
                        p.app = true;
                        p.window_pid = *window_pid;
                        break;
                    }
                    cur = *parent;
                }
                _ => break,
            }
        }
    }
    processes.sort_by(|a, b| b.cpu.total_cmp(&a.cpu));

    let disks: Vec<DiskSnapshot> = inner
        .disks
        .list()
        .iter()
        .map(|d| {
            let mount = d.mount_point().to_string_lossy().into_owned();
            let (active_pct, queue) = inner.counters.disk(&disk_instance(&mount));
            let ejectable = *inner
                .ejectable
                .entry(mount.clone())
                .or_insert_with(|| eject::is_ejectable(&mount));
            DiskSnapshot {
                name: d.name().to_string_lossy().into_owned(),
                mount,
                fs: d.file_system().to_string_lossy().into_owned(),
                total: d.total_space(),
                available: d.available_space(),
                removable: d.is_removable(),
                ejectable,
                active_pct,
                queue,
            }
        })
        .collect();

    let mounts: Vec<String> = disks.iter().map(|d| d.mount.clone()).collect();
    inner.layout.refresh(&mounts);
    let perf = inner.counters.physical();
    let physical_disks: Vec<PhysDiskSnapshot> = inner
        .layout
        .disks
        .iter()
        .map(|(info, parts)| {
            let vol = |d: &&DiskSnapshot| inner.layout.volumes.get(&d.mount).is_some_and(|v| v.0 == info.index);
            let on_disk: Vec<&DiskSnapshot> = disks.iter().filter(vol).collect();
            let part = |number: u32, kind: &str, size: u64| {
                let v = on_disk
                    .iter()
                    .find(|d| inner.layout.volumes.get(&d.mount).is_some_and(|v| v.1 == number));
                PartitionSnapshot {
                    number,
                    kind: kind.into(),
                    size,
                    mount: v.map(|d| disk_instance(&d.mount)).unwrap_or_default(),
                    label: v.map(|d| d.name.clone()).unwrap_or_default(),
                    fs: v.map(|d| d.fs.clone()).unwrap_or_default(),
                    total: v.map(|d| d.total).unwrap_or(0),
                    available: v.map(|d| d.available).unwrap_or(0),
                }
            };
            let mut partitions: Vec<PartitionSnapshot> =
                parts.iter().map(|p| part(p.number, p.kind, p.size)).collect();
            // media with no partition table (some USB sticks, SD cards): one volume
            if partitions.is_empty() {
                partitions.extend(on_disk.iter().map(|d| {
                    let n = inner.layout.volumes.get(&d.mount).map(|v| v.1).unwrap_or(0);
                    part(n, "data", d.total)
                }));
            }
            let p = perf.get(&info.index).copied().unwrap_or_default();
            PhysDiskSnapshot {
                index: info.index,
                model: info.model.clone(),
                kind: info.kind.clone(),
                bus: info.bus.clone(),
                size: info.size,
                active_pct: p.active_pct,
                read_bps: p.read_bps as u64,
                write_bps: p.write_bps as u64,
                queue: p.queue,
                eject_mount: on_disk.iter().find(|d| d.ejectable).map(|d| d.mount.clone()),
                partitions,
            }
        })
        .collect();

    let nics: Vec<NicSnapshot> = inner
        .networks
        .iter()
        .map(|(name, data)| NicSnapshot {
            name: name.clone(),
            rx_bps: (data.received() as f64 / elapsed) as u64,
            tx_bps: (data.transmitted() as f64 / elapsed) as u64,
        })
        .collect();

    let (etw_net, etw_files) = inner.etw.drain();
    let mut net_procs: Vec<NetProcSnapshot> = etw_net
        .into_iter()
        .map(|a| NetProcSnapshot {
            pid: a.pid,
            name: names.get(&a.pid).cloned().unwrap_or_else(|| "?".into()),
            sent_bps: (a.sent as f64 / elapsed) as u64,
            recv_bps: (a.recv as f64 / elapsed) as u64,
        })
        .collect();
    net_procs.sort_by_key(|p| std::cmp::Reverse(p.sent_bps + p.recv_bps));
    net_procs.truncate(100);

    let mut file_activity: Vec<FileActivitySnapshot> = etw_files
        .into_iter()
        .map(|a| FileActivitySnapshot {
            pid: a.pid,
            name: names.get(&a.pid).cloned().unwrap_or_else(|| "?".into()),
            file: a.file,
            read_bps: (a.read as f64 / elapsed) as u64,
            write_bps: (a.write as f64 / elapsed) as u64,
        })
        .collect();
    file_activity.sort_by_key(|f| std::cmp::Reverse(f.read_bps + f.write_bps));
    file_activity.truncate(100);

    let connections = net::collect(&names);
    let etw_procs = inner.etw.drain_procs();
    inner.history.observe(&processes, &connections, etw_procs);

    let gpus = inner.gpu.snapshot(&names);
    inner.stats.observe([
        cpu.usage as f64,
        memory.used as f64 / memory.total.max(1) as f64 * 100.0,
        gpus.iter().map(|g| g.utilization).fold(0.0, f64::max),
        processes.iter().map(|p| p.read_bps as f64).sum(),
        processes.iter().map(|p| p.write_bps as f64).sum(),
        nics.iter().map(|n| n.rx_bps as f64).sum(),
        nics.iter().map(|n| n.tx_bps as f64).sum(),
    ]);

    Snapshot {
        cpu,
        memory,
        kernel: kernel(),
        processes,
        nics,
        connections,
        disks,
        physical_disks,
        services: inner.services.collect(),
        gpus,
        battery: inner.battery.snapshot(),
        etw: inner.etw.available(),
        net_procs,
        file_activity,
        firewall_rules: firewall::rules(),
    }
    }
}
