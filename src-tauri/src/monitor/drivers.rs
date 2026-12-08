// Kernel drivers for the Drivers section: every driver service the SCM knows
// (kernel and file system), merged with the images actually loaded in the
// kernel (EnumDeviceDrivers), which also lists the ones with no service
// (ntoskrnl, hal…). On demand, not in the snapshot. Since Windows 11 24H2 an
// unelevated caller gets no load addresses, so without the helper "loaded"
// falls back to the service state and serviceless images are missing.
use super::{procinfo, services};
use serde::Serialize;
use std::collections::HashMap;
use std::ffi::c_void;
use windows::Win32::System::ProcessStatus::{EnumDeviceDrivers, GetDeviceDriverFileNameW};
use windows::Win32::System::Services::SERVICE_DRIVER;

#[derive(Serialize)]
pub struct DriverInfo {
    /// service name, or the file name for a driver with no service
    name: String,
    display: String,
    /// kernel, filesystem; empty when there is no service
    kind: String,
    /// service state code (running, stopped…), as in the Services section
    state: String,
    /// boot, system, auto, manual, disabled; empty when there is no service
    start_type: String,
    path: String,
    description: String,
    company: String,
    loaded: bool,
    /// load address, 0 when unknown
    base: u64,
    service: bool,
    exists: bool,
}

fn env(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.into())
}

// Driver paths come in NT forms: \SystemRoot\…, \??\C:\…, System32\drivers\…
// (relative to the Windows folder), or nothing at all (drivers\<name>.sys).
fn win_path(raw: &str, name: &str) -> String {
    let root = env("SystemRoot", r"C:\Windows");
    let raw = raw.trim().trim_matches('"');
    if raw.is_empty() {
        return format!(r"{root}\System32\drivers\{name}.sys");
    }
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with(r"\systemroot\") {
        return format!("{root}{}", &raw[r"\SystemRoot".len()..]);
    }
    for prefix in [r"\??\", r"\\?\"] {
        if lower.starts_with(prefix) {
            return raw[prefix.len()..].into();
        }
    }
    if lower.starts_with(r"\windows\") {
        return format!("{}{raw}", env("SystemDrive", "C:"));
    }
    if !raw.contains(':') && !raw.starts_with('\\') {
        return format!(r"{root}\{raw}");
    }
    raw.into()
}

fn key(path: &str) -> String {
    path.to_lowercase()
}

/// Loaded kernel images by path; None when Windows hides them (unelevated).
fn loaded_images() -> Option<HashMap<String, (String, u64)>> {
    unsafe {
        let mut needed = 0u32;
        let mut bases: Vec<*mut c_void> = vec![std::ptr::null_mut(); 1024];
        loop {
            let cb = (bases.len() * size_of::<*mut c_void>()) as u32;
            EnumDeviceDrivers(bases.as_mut_ptr(), cb, &mut needed).ok()?;
            if needed <= cb {
                bases.truncate(needed as usize / size_of::<*mut c_void>());
                break;
            }
            bases.resize(needed as usize / size_of::<*mut c_void>() + 64, std::ptr::null_mut());
        }
        if bases.iter().all(|b| b.is_null()) {
            return None;
        }
        let mut out = HashMap::new();
        let mut buf = [0u16; 1024];
        for b in bases.into_iter().filter(|b| !b.is_null()) {
            let n = GetDeviceDriverFileNameW(b, &mut buf) as usize;
            if n == 0 {
                continue;
            }
            let file = String::from_utf16_lossy(&buf[..n]);
            let stem = file.rsplit('\\').next().unwrap_or(&file).to_string();
            let path = win_path(&file, &stem);
            out.insert(key(&path), (path, b as u64));
        }
        Some(out)
    }
}

pub fn list() -> Vec<DriverInfo> {
    let svcs = services::enumerate_kind(SERVICE_DRIVER);
    let names: Vec<&str> = svcs.iter().map(|s| s.name.as_str()).collect();
    let configs = services::read_configs(&names);
    let mut loaded = loaded_images();
    let known = loaded.is_some();

    let mut out: Vec<DriverInfo> = svcs
        .iter()
        .zip(configs)
        .map(|(s, cfg)| {
            let cfg = cfg.unwrap_or_default();
            let path = win_path(&cfg.path, &s.name);
            let hit = loaded.as_mut().and_then(|m| m.remove(&key(&path)));
            let ver = procinfo::version_strings(&path);
            DriverInfo {
                name: s.name.clone(),
                display: s.display.clone(),
                kind: match s.kind {
                    1 => "kernel",
                    2 => "filesystem",
                    _ => "",
                }
                .into(),
                state: services::state_str(s.state),
                start_type: cfg.start_type,
                exists: std::path::Path::new(&path).exists(),
                loaded: if known { hit.is_some() } else { s.state == 4 },
                base: hit.map_or(0, |(_, b)| b),
                path,
                description: if ver.description.is_empty() { cfg.description } else { ver.description },
                company: ver.company,
                service: true,
            }
        })
        .collect();

    // loaded images no driver service points at
    for (path, base) in loaded.into_iter().flat_map(|m| m.into_values()) {
        let file = path.rsplit('\\').next().unwrap_or(&path).to_string();
        let ver = procinfo::version_strings(&path);
        out.push(DriverInfo {
            name: file.clone(),
            display: file,
            kind: String::new(),
            state: "running".into(),
            start_type: String::new(),
            exists: std::path::Path::new(&path).exists(),
            path,
            description: ver.description,
            company: ver.company,
            loaded: true,
            base,
            service: false,
        });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}
