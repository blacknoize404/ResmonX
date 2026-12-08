// Every GPU, integrated included. DXGI lists the adapters; the "GPU Engine" and
// "GPU Adapter/Process Memory" PDH counters (what Task Manager reads) give usage
// and memory per adapter and per process for any vendor. NVML only adds what
// PDH lacks on NVIDIA cards: temperature, power, clocks and P-state.
use nvml_wrapper::enum_wrappers::device::{Clock, TemperatureSensor};
use nvml_wrapper::Nvml;
use serde::Serialize;
use std::collections::HashMap;
use windows::core::PCWSTR;
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
use windows::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCollectQueryData, PdhOpenQueryW, PDH_HCOUNTER, PDH_HQUERY,
};

use super::pdh::read_array;

const NVIDIA: u32 = 0x10DE;
// below this much dedicated memory an adapter is treated as integrated
const INTEGRATED_MAX_DEDICATED: u64 = 512 * 1024 * 1024;

#[derive(Serialize)]
pub struct GpuProcess {
    pid: u32,
    name: String,
    utilization: f64,
    dedicated: u64,
    shared: u64,
}

#[derive(Serialize)]
pub struct GpuSnapshot {
    name: String,
    vendor: String,
    integrated: bool,
    pub(crate) utilization: f64,
    /// busiest engine types this tick, e.g. [("3D", 12.0), ("VideoDecode", 3.0)]
    engines: Vec<(String, f64)>,
    dedicated_used: u64,
    dedicated_total: u64,
    shared_used: u64,
    shared_total: u64,
    // NVML only (NVIDIA); null elsewhere
    temp: Option<u32>,
    power_w: Option<f64>,
    clock_core: Option<u32>,
    clock_core_max: Option<u32>,
    clock_mem: Option<u32>,
    clock_mem_max: Option<u32>,
    pstate: Option<String>,
    processes: Vec<GpuProcess>,
}

struct Adapter {
    name: String,
    vendor_id: u32,
    luid: String, // "0x00000000_0x0000D1A3", as PDH writes it
    dedicated_total: u64,
    shared_total: u64,
}

pub struct GpuMonitor {
    adapters: Vec<Adapter>,
    query: PDH_HQUERY,
    ok: bool,
    engine: PDH_HCOUNTER,
    ad_dedicated: PDH_HCOUNTER,
    ad_shared: PDH_HCOUNTER,
    proc_dedicated: PDH_HCOUNTER,
    proc_shared: PDH_HCOUNTER,
    nvml: Option<Nvml>,
}

// See the Send note in cpufreq.rs: the state Mutex serializes the calls.
unsafe impl Send for GpuMonitor {}

fn vendor_name(id: u32) -> &'static str {
    match id {
        NVIDIA => "NVIDIA",
        0x1002 | 0x1022 => "AMD",
        0x8086 => "Intel",
        0x5143 => "Qualcomm",
        _ => "",
    }
}

fn adapters() -> Vec<Adapter> {
    let mut out = Vec::new();
    unsafe {
        let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() else {
            return out;
        };
        let mut i = 0;
        while let Ok(a) = factory.EnumAdapters1(i) {
            i += 1;
            let Ok(d) = a.GetDesc1() else { continue };
            // skip the Microsoft Basic Render Driver
            if d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 {
                continue;
            }
            let len = d.Description.iter().position(|&c| c == 0).unwrap_or(128);
            let luid = format!(
                "0x{:08X}_0x{:08X}",
                d.AdapterLuid.HighPart as u32, d.AdapterLuid.LowPart
            );
            // the same adapter can be listed once per output; keep one
            if out.iter().any(|x: &Adapter| x.luid == luid) {
                continue;
            }
            out.push(Adapter {
                name: String::from_utf16_lossy(&d.Description[..len]).trim().to_string(),
                vendor_id: d.VendorId,
                luid,
                dedicated_total: d.DedicatedVideoMemory as u64,
                shared_total: d.SharedSystemMemory as u64,
            });
        }
    }
    out
}

fn add(query: PDH_HQUERY, path: &str) -> PDH_HCOUNTER {
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let mut counter = PDH_HCOUNTER::default();
    unsafe {
        PdhAddEnglishCounterW(query, PCWSTR(wide.as_ptr()), 0, &mut counter);
    }
    counter
}

/// "pid_1234_luid_0x..._0x..._phys_0_eng_3_engtype_3d" -> field after `key_`.
fn field<'a>(inst: &'a str, key: &str) -> Option<&'a str> {
    let start = inst.find(&format!("{key}_"))? + key.len() + 1;
    let rest = &inst[start..];
    // luid holds an underscore of its own: take both halves
    if key == "luid" {
        return rest.get(..21);
    }
    if key == "engtype" {
        return Some(rest);
    }
    Some(rest.split('_').next().unwrap_or(rest))
}

/// True if a PDH instance belongs to the adapter with this LUID.
fn on(inst: &str, luid: &str) -> bool {
    field(inst, "luid").is_some_and(|l| l.eq_ignore_ascii_case(luid))
}

impl GpuMonitor {
    pub fn new() -> Self {
        let mut s = Self {
            adapters: adapters(),
            query: PDH_HQUERY::default(),
            ok: false,
            engine: PDH_HCOUNTER::default(),
            ad_dedicated: PDH_HCOUNTER::default(),
            ad_shared: PDH_HCOUNTER::default(),
            proc_dedicated: PDH_HCOUNTER::default(),
            proc_shared: PDH_HCOUNTER::default(),
            nvml: Nvml::init().ok(),
        };
        unsafe {
            if PdhOpenQueryW(None, 0, &mut s.query) != 0 {
                return s;
            }
            s.ok = true;
            s.engine = add(s.query, "\\GPU Engine(*)\\Utilization Percentage");
            s.ad_dedicated = add(s.query, "\\GPU Adapter Memory(*)\\Dedicated Usage");
            s.ad_shared = add(s.query, "\\GPU Adapter Memory(*)\\Shared Usage");
            s.proc_dedicated = add(s.query, "\\GPU Process Memory(*)\\Dedicated Usage");
            s.proc_shared = add(s.query, "\\GPU Process Memory(*)\\Shared Usage");
            // first sample for the rate counter
            PdhCollectQueryData(s.query);
        }
        s
    }

    pub fn snapshot(&self, names: &HashMap<u32, String>) -> Vec<GpuSnapshot> {
        if self.adapters.is_empty() {
            return Vec::new();
        }
        let ok = self.ok && unsafe { PdhCollectQueryData(self.query) } == 0;
        let engines = if ok { read_array(self.engine) } else { Vec::new() };
        let ad_ded = if ok { read_array(self.ad_dedicated) } else { Vec::new() };
        let ad_sh = if ok { read_array(self.ad_shared) } else { Vec::new() };
        let p_ded = if ok { read_array(self.proc_dedicated) } else { Vec::new() };
        let p_sh = if ok { read_array(self.proc_shared) } else { Vec::new() };

        let mut nv_index = 0;
        self.adapters
            .iter()
            .map(|a| {
                // engine type -> summed load; (pid, engine type) -> load
                let mut by_type: HashMap<&str, f64> = HashMap::new();
                let mut by_proc: HashMap<u32, HashMap<&str, f64>> = HashMap::new();
                for (inst, v) in &engines {
                    if !on(inst, &a.luid) {
                        continue;
                    }
                    let ty = field(inst, "engtype").unwrap_or("");
                    *by_type.entry(ty).or_default() += v;
                    if let Some(pid) = field(inst, "pid").and_then(|p| p.parse().ok()) {
                        *by_proc.entry(pid).or_default().entry(ty).or_default() += v;
                    }
                }
                // like Task Manager: usage is the busiest engine type
                let utilization = by_type.values().cloned().fold(0.0, f64::max).min(100.0);
                let mut engines: Vec<(String, f64)> = by_type
                    .iter()
                    .filter(|(_, v)| **v >= 0.5)
                    .map(|(k, v)| (k.to_string(), v.min(100.0)))
                    .collect();
                engines.sort_by(|x, y| y.1.total_cmp(&x.1));

                let sum_for = |list: &[(String, f64)]| -> u64 {
                    list.iter()
                        .filter(|(i, _)| on(i, &a.luid))
                        .map(|(_, v)| *v)
                        .sum::<f64>() as u64
                };
                let mem_by_pid = |list: &[(String, f64)]| -> HashMap<u32, u64> {
                    let mut m = HashMap::new();
                    for (i, v) in list {
                        if !on(i, &a.luid) {
                            continue;
                        }
                        if let Some(pid) = field(i, "pid").and_then(|p| p.parse::<u32>().ok()) {
                            *m.entry(pid).or_insert(0) += *v as u64;
                        }
                    }
                    m
                };
                let ded = mem_by_pid(&p_ded);
                let sh = mem_by_pid(&p_sh);

                let mut pids: Vec<u32> = by_proc.keys().chain(ded.keys()).copied().collect();
                pids.sort_unstable();
                pids.dedup();
                let mut processes: Vec<GpuProcess> = pids
                    .into_iter()
                    .filter(|pid| *pid != 0)
                    .map(|pid| GpuProcess {
                        pid,
                        name: names.get(&pid).cloned().unwrap_or_else(|| "?".into()),
                        utilization: by_proc
                            .get(&pid)
                            .map(|t| t.values().cloned().fold(0.0, f64::max).min(100.0))
                            .unwrap_or(0.0),
                        dedicated: ded.get(&pid).copied().unwrap_or(0),
                        shared: sh.get(&pid).copied().unwrap_or(0),
                    })
                    // only processes holding memory or doing work on this GPU
                    .filter(|p| p.utilization > 0.0 || p.dedicated > 0 || p.shared > 0)
                    .collect();
                processes.sort_by(|x, y| y.utilization.total_cmp(&x.utilization));

                let mut g = GpuSnapshot {
                    name: a.name.clone(),
                    vendor: vendor_name(a.vendor_id).into(),
                    integrated: a.dedicated_total < INTEGRATED_MAX_DEDICATED,
                    utilization,
                    engines,
                    dedicated_used: sum_for(&ad_ded),
                    dedicated_total: a.dedicated_total,
                    shared_used: sum_for(&ad_sh),
                    shared_total: a.shared_total,
                    temp: None,
                    power_w: None,
                    clock_core: None,
                    clock_core_max: None,
                    clock_mem: None,
                    clock_mem_max: None,
                    pstate: None,
                    processes,
                };
                // NVIDIA adapters come in the same order in DXGI and NVML
                if a.vendor_id == NVIDIA {
                    if let Some(d) = self.nvml.as_ref().and_then(|n| n.device_by_index(nv_index).ok()) {
                        g.temp = d.temperature(TemperatureSensor::Gpu).ok();
                        g.power_w = d.power_usage().ok().map(|mw| mw as f64 / 1000.0);
                        g.clock_core = d.clock_info(Clock::Graphics).ok();
                        g.clock_core_max = d.max_clock_info(Clock::Graphics).ok();
                        g.clock_mem = d.clock_info(Clock::Memory).ok();
                        g.clock_mem_max = d.max_clock_info(Clock::Memory).ok();
                        g.pstate = d.performance_state().ok().map(|p| format!("{p:?}"));
                    }
                    nv_index += 1;
                }
                g
            })
            .collect()
    }
}
