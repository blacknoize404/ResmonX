// Windows services: state every tick (one SCM enumeration), configuration
// (start type, binary path, description) cached because it takes a call per
// service, and the actions — start, stop, restart, change the start type.
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use windows::core::PCWSTR;
use windows::Win32::System::Services::{
    ChangeServiceConfig2W, ChangeServiceConfigW, CloseServiceHandle, ControlService,
    EnumServicesStatusExW, OpenSCManagerW, OpenServiceW, QueryServiceConfig2W, QueryServiceConfigW,
    QueryServiceStatus, StartServiceW, ENUM_SERVICE_STATUS_PROCESSW, QUERY_SERVICE_CONFIGW,
    SC_ENUM_PROCESS_INFO, SC_HANDLE, SC_MANAGER_CONNECT, SC_MANAGER_ENUMERATE_SERVICE,
    SERVICE_AUTO_START, SERVICE_BOOT_START, SERVICE_CHANGE_CONFIG,
    SERVICE_CONFIG_DELAYED_AUTO_START_INFO, SERVICE_CONFIG_DESCRIPTION, SERVICE_CONTROL_STOP,
    SERVICE_DELAYED_AUTO_START_INFO, SERVICE_DEMAND_START, SERVICE_DESCRIPTIONW,
    SERVICE_DISABLED, SERVICE_ERROR, SERVICE_NO_CHANGE, SERVICE_QUERY_CONFIG,
    SERVICE_QUERY_STATUS, SERVICE_START, SERVICE_STATE_ALL, SERVICE_STATUS, SERVICE_STOP,
    SERVICE_STOPPED, SERVICE_SYSTEM_START, SERVICE_WIN32,
};
use windows::Win32::UI::Shell::SHLoadIndirectString;

#[derive(Serialize)]
pub struct ServiceSnapshot {
    pub name: String,
    pub display: String,
    pub pid: u32,
    pub state: String,
    /// auto, delayed, manual, disabled, boot, system; empty until read
    pub start_type: String,
    pub path: String,
    pub description: String,
}

#[derive(Clone, Default)]
pub(crate) struct Config {
    pub(crate) start_type: String,
    pub(crate) path: String,
    pub(crate) description: String,
}

// stable codes; the frontend translates them for display
pub(crate) fn state_str(state: u32) -> String {
    match state {
        1 => "stopped",
        2 => "starting",
        3 => "stopping",
        4 => "running",
        5 => "resuming",
        6 => "pausing",
        7 => "paused",
        _ => "?",
    }
    .into()
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// An SCM or service handle closed on drop.
struct Sc(SC_HANDLE);
// SCM handles may be used from any thread (restart finishes on its own one)
unsafe impl Send for Sc {}
impl Drop for Sc {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseServiceHandle(self.0);
        }
    }
}

fn open_service(name: &str, access: u32) -> Result<(Sc, Sc), String> {
    unsafe {
        let scm = Sc(OpenSCManagerW(None, None, SC_MANAGER_CONNECT).map_err(|e| e.message().to_string())?);
        let n = wide(name);
        let svc = OpenServiceW(scm.0, PCWSTR(n.as_ptr()), access).map_err(|e| e.message().to_string())?;
        Ok((scm, Sc(svc)))
    }
}

// "@%SystemRoot%\system32\foo.dll,-101" style strings point at a resource
fn resolve_indirect(s: String) -> String {
    if !s.starts_with('@') {
        return s;
    }
    let src = wide(&s);
    let mut out = [0u16; 1024];
    unsafe {
        if SHLoadIndirectString(PCWSTR(src.as_ptr()), &mut out, None).is_ok() {
            let end = out.iter().position(|&c| c == 0).unwrap_or(0);
            return String::from_utf16_lossy(&out[..end]);
        }
    }
    String::new()
}

// PWSTR fields are null when the service has no value (common for descriptions)
fn text(p: windows::core::PWSTR) -> String {
    if p.is_null() {
        String::new()
    } else {
        unsafe { p.to_string().unwrap_or_default() }
    }
}

fn read_config(scm: SC_HANDLE, name: &str) -> Option<Config> {
    unsafe {
        let n = wide(name);
        let svc = Sc(OpenServiceW(scm, PCWSTR(n.as_ptr()), SERVICE_QUERY_CONFIG).ok()?);
        let mut needed = 0u32;
        let _ = QueryServiceConfigW(svc.0, None, 0, &mut needed);
        let mut buf = vec![0u64; (needed as usize).div_ceil(8).max(1)];
        let cfg = buf.as_mut_ptr() as *mut QUERY_SERVICE_CONFIGW;
        QueryServiceConfigW(svc.0, Some(cfg), needed, &mut needed).ok()?;
        let path = text((*cfg).lpBinaryPathName);
        let mut start_type = match (*cfg).dwStartType {
            t if t == SERVICE_AUTO_START => "auto",
            t if t == SERVICE_DEMAND_START => "manual",
            t if t == SERVICE_DISABLED => "disabled",
            t if t == SERVICE_BOOT_START => "boot",
            t if t == SERVICE_SYSTEM_START => "system",
            _ => "",
        };
        if start_type == "auto" {
            let mut d = SERVICE_DELAYED_AUTO_START_INFO::default();
            let size = std::mem::size_of::<SERVICE_DELAYED_AUTO_START_INFO>() as u32;
            if QueryServiceConfig2W(
                svc.0,
                SERVICE_CONFIG_DELAYED_AUTO_START_INFO,
                Some(std::slice::from_raw_parts_mut(&mut d as *mut _ as *mut u8, size as usize)),
                &mut needed,
            )
            .is_ok()
                && d.fDelayedAutostart.as_bool()
            {
                start_type = "delayed";
            }
        }
        let mut description = String::new();
        let _ = QueryServiceConfig2W(svc.0, SERVICE_CONFIG_DESCRIPTION, None, &mut needed);
        if needed > 0 {
            let mut dbuf = vec![0u64; (needed as usize).div_ceil(8)];
            let bytes = std::slice::from_raw_parts_mut(dbuf.as_mut_ptr() as *mut u8, needed as usize);
            if QueryServiceConfig2W(svc.0, SERVICE_CONFIG_DESCRIPTION, Some(bytes), &mut needed).is_ok() {
                let d = &*(dbuf.as_ptr() as *const SERVICE_DESCRIPTIONW);
                description = resolve_indirect(text(d.lpDescription));
            }
        }
        Some(Config { start_type: start_type.into(), path, description })
    }
}

pub(crate) struct Entry {
    pub(crate) name: String,
    pub(crate) display: String,
    pub(crate) pid: u32,
    pub(crate) state: u32,
    /// SERVICE_KERNEL_DRIVER, SERVICE_FILE_SYSTEM_DRIVER, SERVICE_WIN32_*…
    pub(crate) kind: u32,
}

/// Every Win32 service with its state (one SCM call).
fn enumerate() -> Vec<Entry> {
    enumerate_kind(SERVICE_WIN32)
}

/// Configuration of several services, one SCM connection for all.
pub(crate) fn read_configs(names: &[&str]) -> Vec<Option<Config>> {
    let Some(scm) = (unsafe { OpenSCManagerW(None, None, SC_MANAGER_CONNECT) }).ok().map(Sc) else {
        return names.iter().map(|_| None).collect();
    };
    names.iter().map(|n| read_config(scm.0, n)).collect()
}

/// Every service of `kind` (SERVICE_WIN32, SERVICE_DRIVER…) with its state.
pub(crate) fn enumerate_kind(kind: windows::Win32::System::Services::ENUM_SERVICE_TYPE) -> Vec<Entry> {
    unsafe {
        let Ok(scm) = OpenSCManagerW(None, None, SC_MANAGER_ENUMERATE_SERVICE) else {
            return Vec::new();
        };
        let scm = Sc(scm);
        let mut needed = 0u32;
        let mut count = 0u32;
        let mut resume = 0u32;
        // first call just to learn the buffer size
        let _ = EnumServicesStatusExW(
            scm.0,
            SC_ENUM_PROCESS_INFO,
            kind,
            SERVICE_STATE_ALL,
            None,
            &mut needed,
            &mut count,
            Some(&mut resume),
            None,
        );
        let mut buf = vec![0u8; needed as usize];
        resume = 0;
        if EnumServicesStatusExW(
            scm.0,
            SC_ENUM_PROCESS_INFO,
            kind,
            SERVICE_STATE_ALL,
            Some(&mut buf),
            &mut needed,
            &mut count,
            Some(&mut resume),
            None,
        )
        .is_err()
        {
            return Vec::new();
        }
        std::slice::from_raw_parts(buf.as_ptr() as *const ENUM_SERVICE_STATUS_PROCESSW, count as usize)
            .iter()
            .map(|e| Entry {
                name: e.lpServiceName.to_string().unwrap_or_default(),
                display: e.lpDisplayName.to_string().unwrap_or_default(),
                pid: e.ServiceStatusProcess.dwProcessId,
                state: e.ServiceStatusProcess.dwCurrentState.0,
                kind: e.ServiceStatusProcess.dwServiceType.0,
            })
            .collect()
    }
}

type Configs = Arc<Mutex<HashMap<String, Config>>>;

// external changes to a start type show up within this long
const FULL_REFRESH: Duration = Duration::from_secs(120);

/// Reads the configuration of every service off the snapshot path: a full
/// pass takes about a second (a call per service), a tick only ~3 ms. Wakes up
/// early to re-read one service after ResmonX changes it.
fn config_reader(configs: Configs, wake: mpsc::Receiver<String>) {
    loop {
        let scm = unsafe { OpenSCManagerW(None, None, SC_MANAGER_CONNECT) }.ok().map(Sc);
        if let Some(scm) = &scm {
            let fresh: HashMap<String, Config> = enumerate()
                .into_iter()
                .filter_map(|e| read_config(scm.0, &e.name).map(|c| (e.name, c)))
                .collect();
            *configs.lock().unwrap() = fresh;
        }
        let deadline = Instant::now() + FULL_REFRESH;
        loop {
            match wake.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(name) => {
                    if let Some(c) = scm.as_ref().and_then(|s| read_config(s.0, &name)) {
                        configs.lock().unwrap().insert(name, c);
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => break,
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            }
        }
    }
}

/// Service list; configuration comes from the background reader's cache
/// (empty for a service until its first pass reaches it).
pub struct Services {
    configs: Configs,
    wake: mpsc::Sender<String>,
}

impl Services {
    pub fn new() -> Self {
        let configs: Configs = Arc::default();
        let (wake, rx) = mpsc::channel();
        let c = configs.clone();
        std::thread::spawn(move || config_reader(c, rx));
        Self { configs, wake }
    }

    pub fn collect(&mut self) -> Vec<ServiceSnapshot> {
        let configs = self.configs.lock().unwrap();
        enumerate()
            .into_iter()
            .map(|e| {
                let cfg = configs.get(&e.name).cloned().unwrap_or_default();
                ServiceSnapshot {
                    display: e.display,
                    pid: e.pid,
                    state: state_str(e.state),
                    start_type: cfg.start_type,
                    path: cfg.path,
                    description: cfg.description,
                    name: e.name,
                }
            })
            .collect()
    }

    /// Re-read one service's configuration now (after ResmonX changed it).
    pub fn invalidate(&mut self, name: &str) {
        let _ = self.wake.send(name.to_string());
    }
}

// --------------------------------------------------------------------------
// Actions (elevated helper). `action`: start, stop, restart, or a start type:
// auto, delayed, manual, disabled.
// --------------------------------------------------------------------------

fn stop(svc: SC_HANDLE) -> Result<(), String> {
    let mut st = SERVICE_STATUS::default();
    unsafe { ControlService(svc, SERVICE_CONTROL_STOP, &mut st) }.map_err(|e| e.message().to_string())
}

fn start(svc: SC_HANDLE) -> Result<(), String> {
    unsafe { StartServiceW(svc, None) }.map_err(|e| e.message().to_string())
}

fn set_start_type(svc: SC_HANDLE, kind: &str) -> Result<(), String> {
    let (start, delayed) = match kind {
        "auto" => (SERVICE_AUTO_START, false),
        "delayed" => (SERVICE_AUTO_START, true),
        "manual" => (SERVICE_DEMAND_START, false),
        "disabled" => (SERVICE_DISABLED, false),
        _ => return Err(format!("tipo de inicio no válido: {kind}")),
    };
    unsafe {
        ChangeServiceConfigW(
            svc,
            windows::Win32::System::Services::ENUM_SERVICE_TYPE(SERVICE_NO_CHANGE),
            start,
            SERVICE_ERROR(SERVICE_NO_CHANGE),
            PCWSTR::null(),
            PCWSTR::null(),
            None,
            PCWSTR::null(),
            PCWSTR::null(),
            PCWSTR::null(),
            PCWSTR::null(),
        )
        .map_err(|e| e.message().to_string())?;
        // the delayed flag only means something for automatic services
        if start == SERVICE_AUTO_START {
            let mut info = SERVICE_DELAYED_AUTO_START_INFO { fDelayedAutostart: delayed.into() };
            ChangeServiceConfig2W(
                svc,
                SERVICE_CONFIG_DELAYED_AUTO_START_INFO,
                Some(&mut info as *mut _ as *const _),
            )
            .map_err(|e| e.message().to_string())?;
        }
    }
    Ok(())
}

pub fn control(name: &str, action: &str) -> Result<(), String> {
    match action {
        "start" => {
            let (_scm, svc) = open_service(name, SERVICE_START)?;
            start(svc.0)
        }
        "stop" => {
            let (_scm, svc) = open_service(name, SERVICE_STOP)?;
            stop(svc.0)
        }
        "restart" => {
            let (scm, svc) = open_service(name, SERVICE_STOP | SERVICE_START | SERVICE_QUERY_STATUS)?;
            stop(svc.0)?;
            // waiting for the stop would block the helper's pipe (and every
            // snapshot): finish in the background; the state shows up per tick
            std::thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(30);
                while Instant::now() < deadline {
                    let mut st = SERVICE_STATUS::default();
                    if unsafe { QueryServiceStatus(svc.0, &mut st) }.is_ok()
                        && st.dwCurrentState == SERVICE_STOPPED
                    {
                        let _ = start(svc.0);
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(250));
                }
                drop(svc);
                drop(scm);
            });
            Ok(())
        }
        kind => {
            let (_scm, svc) = open_service(name, SERVICE_CHANGE_CONFIG)?;
            set_start_type(svc.0, kind)
        }
    }
}

