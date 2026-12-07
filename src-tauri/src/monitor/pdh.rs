use windows::core::PCWSTR;
use std::collections::HashMap;
use windows::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCollectQueryData, PdhGetFormattedCounterArrayW,
    PdhGetFormattedCounterValue, PdhOpenQueryW, PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA,
    PDH_FMT_COUNTERVALUE, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY,
    PDH_MORE_DATA,
};

/// PDH counters for memory and per logical disk (English names).
pub struct SysCounters {
    query: PDH_HQUERY,
    ok: bool,
    standby: [PDH_HCOUNTER; 3],
    modified: PDH_HCOUNTER,
    free_zero: PDH_HCOUNTER,
    hard_faults: PDH_HCOUNTER,
    committed: PDH_HCOUNTER,
    commit_limit: PDH_HCOUNTER,
    // (instance, % active time, current queue)
    disks: Vec<(String, PDH_HCOUNTER, PDH_HCOUNTER)>,
    // PhysicalDisk(*) wildcards: idle %, read B/s, write B/s, queue
    phys: [PDH_HCOUNTER; 4],
}

/// Live counters of one physical disk.
#[derive(Default, Clone, Copy)]
pub struct PhysPerf {
    pub active_pct: f64,
    pub read_bps: f64,
    pub write_bps: f64,
    pub queue: f64,
}

// See the Send note in cpufreq.rs: the state Mutex serializes the calls.
unsafe impl Send for SysCounters {}

pub struct MemCounters {
    pub standby: u64,
    pub modified: u64,
    pub free_zero: u64,
    pub hard_faults_ps: f64,
    pub committed: u64,
    pub commit_limit: u64,
}

fn add(query: PDH_HQUERY, path: &str) -> PDH_HCOUNTER {
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let mut counter = PDH_HCOUNTER::default();
    unsafe {
        PdhAddEnglishCounterW(query, PCWSTR(wide.as_ptr()), 0, &mut counter);
    }
    counter
}

impl SysCounters {
    /// `disk_instances`: logical drives like "C:".
    pub fn new(disk_instances: &[String]) -> Self {
        unsafe {
            let mut query = PDH_HQUERY::default();
            let ok = PdhOpenQueryW(None, 0, &mut query) == 0;
            let mut s = Self {
                query,
                ok,
                standby: [PDH_HCOUNTER::default(); 3],
                modified: PDH_HCOUNTER::default(),
                free_zero: PDH_HCOUNTER::default(),
                hard_faults: PDH_HCOUNTER::default(),
                committed: PDH_HCOUNTER::default(),
                commit_limit: PDH_HCOUNTER::default(),
                disks: Vec::new(),
                phys: [PDH_HCOUNTER::default(); 4],
            };
            if !ok {
                return s;
            }
            s.standby = [
                add(query, "\\Memory\\Standby Cache Normal Priority Bytes"),
                add(query, "\\Memory\\Standby Cache Reserve Bytes"),
                add(query, "\\Memory\\Standby Cache Core Bytes"),
            ];
            s.modified = add(query, "\\Memory\\Modified Page List Bytes");
            s.free_zero = add(query, "\\Memory\\Free & Zero Page List Bytes");
            s.hard_faults = add(query, "\\Memory\\Pages Input/sec");
            s.committed = add(query, "\\Memory\\Committed Bytes");
            s.commit_limit = add(query, "\\Memory\\Commit Limit");
            for inst in disk_instances {
                s.disks.push((
                    inst.clone(),
                    add(query, &format!("\\LogicalDisk({inst})\\% Disk Time")),
                    add(query, &format!("\\LogicalDisk({inst})\\Current Disk Queue Length")),
                ));
            }
            // wildcards pick up disks plugged in later on their own
            s.phys = [
                add(query, "\\PhysicalDisk(*)\\% Idle Time"),
                add(query, "\\PhysicalDisk(*)\\Disk Read Bytes/sec"),
                add(query, "\\PhysicalDisk(*)\\Disk Write Bytes/sec"),
                add(query, "\\PhysicalDisk(*)\\Current Disk Queue Length"),
            ];
            // first sample for the rate counters
            PdhCollectQueryData(query);
            s
        }
    }

    pub fn collect(&self) -> bool {
        if !self.ok {
            return false;
        }
        unsafe { PdhCollectQueryData(self.query) == 0 }
    }

    fn read(&self, counter: PDH_HCOUNTER) -> Option<f64> {
        if counter.is_invalid() {
            return None;
        }
        unsafe {
            let mut value = PDH_FMT_COUNTERVALUE::default();
            if PdhGetFormattedCounterValue(counter, PDH_FMT_DOUBLE, None, &mut value) != 0 {
                return None;
            }
            Some(value.Anonymous.doubleValue)
        }
    }

    /// Read after collect().
    pub fn memory(&self) -> MemCounters {
        let standby = self
            .standby
            .iter()
            .filter_map(|c| self.read(*c))
            .sum::<f64>() as u64;
        MemCounters {
            standby,
            modified: self.read(self.modified).unwrap_or(0.0) as u64,
            free_zero: self.read(self.free_zero).unwrap_or(0.0) as u64,
            hard_faults_ps: self.read(self.hard_faults).unwrap_or(0.0),
            committed: self.read(self.committed).unwrap_or(0.0) as u64,
            commit_limit: self.read(self.commit_limit).unwrap_or(0.0) as u64,
        }
    }

    /// Per physical disk number, after collect(). Instances are named
    /// "0 C: D:" (disk number, then its letters); "_Total" is skipped.
    pub fn physical(&self) -> HashMap<u32, PhysPerf> {
        let mut out: HashMap<u32, PhysPerf> = HashMap::new();
        for (i, c) in self.phys.iter().enumerate() {
            for (inst, v) in read_array(*c) {
                let Some(n) = inst.split_whitespace().next().and_then(|n| n.parse::<u32>().ok()) else {
                    continue;
                };
                let p = out.entry(n).or_default();
                match i {
                    0 => p.active_pct = (100.0 - v).clamp(0.0, 100.0),
                    1 => p.read_bps = v,
                    2 => p.write_bps = v,
                    _ => p.queue = v,
                }
            }
        }
        out
    }

    /// (% active, queue) of a drive, after collect().
    pub fn disk(&self, instance: &str) -> (f64, f64) {
        for (inst, active, queue) in &self.disks {
            if inst == instance {
                return (
                    self.read(*active).unwrap_or(0.0).min(100.0),
                    self.read(*queue).unwrap_or(0.0),
                );
            }
        }
        (0.0, 0.0)
    }
}

/// (instance name, value) for every instance of a wildcard counter.
pub(crate) fn read_array(counter: PDH_HCOUNTER) -> Vec<(String, f64)> {
    if counter.is_invalid() {
        return Vec::new();
    }
    unsafe {
        let mut size = 0u32;
        let mut count = 0u32;
        if PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, None)
            != PDH_MORE_DATA
        {
            return Vec::new();
        }
        // u64 backing keeps the item structs aligned; names live after them
        let mut buf = vec![0u64; (size as usize).div_ceil(8)];
        let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
        if PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, Some(items))
            != 0
        {
            return Vec::new();
        }
        std::slice::from_raw_parts(items, count as usize)
            .iter()
            .filter(|it| {
                it.FmtValue.CStatus == PDH_CSTATUS_VALID_DATA
                    || it.FmtValue.CStatus == PDH_CSTATUS_NEW_DATA
            })
            .map(|it| {
                (
                    it.szName.to_string().unwrap_or_default(),
                    it.FmtValue.Anonymous.doubleValue,
                )
            })
            .collect()
    }
}
