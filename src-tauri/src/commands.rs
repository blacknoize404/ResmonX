// Tauri command layer. Dispatches to the local backend (monitor in-process,
// when already elevated) or the remote one (elevated helper over the pipe).
use crate::ipc::{self, PipeClient};
use crate::monitor::MonitorState;
use serde::Serialize;
use serde_json::Value;
use std::sync::{RwLock, RwLockReadGuard};
use tauri::State;

pub enum Backend {
    Local(MonitorState),
    Remote(PipeClient),
}

/// The backend behind a lock, so `elevate` can swap a local unelevated one for
/// the helper while the app runs. Commands only take the read side.
pub struct Shared(RwLock<Backend>);

impl Shared {
    pub fn new(b: Backend) -> Self {
        Self(RwLock::new(b))
    }

    fn get(&self) -> RwLockReadGuard<'_, Backend> {
        self.0.read().unwrap_or_else(|e| e.into_inner())
    }

    /// Monitoring runs with admin rights: the helper, or in-process when the
    /// window itself is elevated (dev in an admin terminal).
    fn elevated(&self) -> bool {
        matches!(&*self.get(), Backend::Remote(_)) || ipc::is_elevated()
    }
}

#[derive(Serialize)]
pub struct AdminStatus {
    elevated: bool,
}

#[tauri::command]
pub fn get_admin_status(backend: State<Shared>) -> AdminStatus {
    AdminStatus { elevated: backend.elevated() }
}

/// Start the elevated helper now (UAC prompt) and switch to it. Err("cancelled")
/// when the user declines the prompt; the local backend keeps running then.
#[tauri::command]
pub async fn elevate(backend: State<'_, Shared>) -> Result<(), String> {
    if backend.elevated() {
        return Ok(());
    }
    // off the async runtime: the UAC prompt blocks until it's answered
    let client = tauri::async_runtime::spawn_blocking(|| {
        let pipe = ipc::gen_pipe_name();
        match ipc::spawn_helper_elevated(&pipe, std::process::id()) {
            Ok(pid) => ipc::PipeClient::connect(&pipe, pid).ok_or_else(|| "connect".to_string()),
            Err(ipc::SpawnErr::Cancelled) => Err("cancelled".to_string()),
            Err(ipc::SpawnErr::Other) => Err("spawn".to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    *backend.0.write().unwrap_or_else(|e| e.into_inner()) = Backend::Remote(client);
    Ok(())
}

#[tauri::command]
pub fn get_snapshot(backend: State<Shared>) -> Value {
    match &*backend.get() {
        Backend::Local(s) => serde_json::to_value(s.snapshot()).unwrap_or(Value::Null),
        Backend::Remote(c) => c.snapshot(),
    }
}

#[tauri::command]
pub fn kill_process(backend: State<Shared>, pid: u32) -> Result<(), String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::control::kill_process(pid),
        Backend::Remote(c) => c.kill(pid),
    }
}

#[tauri::command]
pub fn kill_process_tree(backend: State<Shared>, pid: u32) -> Result<(), String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::control::kill_process_tree(pid),
        Backend::Remote(c) => c.kill_tree(pid),
    }
}

#[tauri::command]
pub fn suspend_process(backend: State<Shared>, pid: u32) -> Result<(), String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::control::suspend_process(pid),
        Backend::Remote(c) => c.suspend(pid),
    }
}

#[tauri::command]
pub fn resume_process(backend: State<Shared>, pid: u32) -> Result<(), String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::control::resume_process(pid),
        Backend::Remote(c) => c.resume(pid),
    }
}

#[tauri::command]
pub fn close_connection(
    backend: State<Shared>,
    pid: u32,
    local: String,
    remote: String,
) -> Result<(), String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::control::close_connection(pid, &local, &remote),
        Backend::Remote(c) => c.close_conn(pid, local, remote),
    }
}

#[tauri::command]
pub fn block_process_net(
    backend: State<Shared>,
    pid: u32,
    exe: String,
    label: String,
) -> Result<(), String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::firewall::block_process(pid, &exe, &label),
        Backend::Remote(c) => c.block_process(pid, exe, label),
    }
}

#[tauri::command]
pub fn block_remote_ip(backend: State<Shared>, ip: String) -> Result<(), String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::firewall::block_ip(&ip),
        Backend::Remote(c) => c.block_ip(ip),
    }
}

#[tauri::command]
pub fn remove_firewall_rule(backend: State<Shared>, id: u64) -> Result<(), String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::firewall::unblock(id),
        Backend::Remote(c) => c.unblock(id),
    }
}

#[tauri::command]
pub fn get_icon(backend: State<Shared>, path: String) -> Option<String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::icons::get_icon(path),
        Backend::Remote(c) => c.icon(path),
    }
}

#[tauri::command]
pub fn eject_drive(backend: State<Shared>, mount: String) -> Result<(), String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::eject::eject(&mount),
        Backend::Remote(c) => c.eject(mount),
    }
}

// On demand, not in the snapshot: walking every handle in the system is too
// heavy for each poll. Runs off the main thread (async command).
#[tauri::command]
pub async fn list_open_files(backend: State<'_, Shared>) -> Result<Value, String> {
    match &*backend.get() {
        Backend::Local(_) => serde_json::to_value(crate::monitor::handles::open_files())
            .map_err(|e| e.to_string()),
        Backend::Remote(c) => c.open_files(),
    }
}

// Modules loaded by one process, for the detail panel. Through the helper when
// there is one: other users' processes refuse an unelevated caller.
#[tauri::command]
pub async fn list_modules(backend: State<'_, Shared>, pid: u32) -> Result<Value, String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::modules::modules(pid)
            .and_then(|m| serde_json::to_value(m).map_err(|e| e.to_string())),
        Backend::Remote(c) => c.modules(pid),
    }
}

#[tauri::command]
pub async fn close_file_handle(
    backend: State<'_, Shared>,
    pid: u32,
    path: String,
) -> Result<Value, String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::handles::close_file(pid, &path).map(Value::from),
        Backend::Remote(c) => c.close_file(pid, path),
    }
}

/// Service action: start, stop, restart, or a start type (auto, delayed,
/// manual, disabled).
#[tauri::command]
pub fn service_control(backend: State<Shared>, name: String, action: String) -> Result<(), String> {
    match &*backend.get() {
        Backend::Local(s) => s.service_control(&name, &action),
        Backend::Remote(c) => c.service(name, action),
    }
}

// Priority class by name: realtime, high, above, normal, below, idle.
#[tauri::command]
pub fn get_priority(backend: State<Shared>, pid: u32) -> Result<Value, String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::control::get_priority(pid).map(Value::from),
        Backend::Remote(c) => c.get_priority(pid),
    }
}

/// Returns the class Windows applied (realtime can fall back to high).
#[tauri::command]
pub fn set_priority(backend: State<Shared>, pid: u32, class: String) -> Result<Value, String> {
    match &*backend.get() {
        Backend::Local(_) => crate::monitor::control::set_priority(pid, &class).map(Value::from),
        Backend::Remote(c) => c.set_priority(pid, class),
    }
}

// Static hardware inventory. Needs no elevation, so it always runs here in the
// UI process instead of going through the helper.
#[tauri::command]
pub async fn get_hardware_info() -> crate::monitor::hardware::HardwareInfo {
    crate::monitor::hardware::collect()
}

// Startup entries. Reading needs no elevation, so it runs here; changing a
// machine-wide entry (HKLM, the common Startup folder) goes through the helper
// when there is one, and the user-scope ones always run here.
#[tauri::command]
pub async fn list_startup() -> Vec<crate::monitor::startup::StartupItem> {
    crate::monitor::startup::list()
}

#[tauri::command]
pub fn set_startup_enabled(backend: State<Shared>, id: String, enabled: bool) -> Result<(), String> {
    use crate::monitor::startup;
    match &*backend.get() {
        Backend::Remote(c) if startup::needs_admin(&id) => c.startup_set(id, enabled),
        _ => startup::set_enabled(&id, enabled),
    }
}

#[tauri::command]
pub fn remove_startup_item(backend: State<Shared>, id: String) -> Result<(), String> {
    use crate::monitor::startup;
    match &*backend.get() {
        Backend::Remote(c) if startup::needs_admin(&id) => c.startup_remove(id),
        _ => startup::remove(&id),
    }
}

// Shut down the elevated helper before an update installs, so it stops holding
// the .exe open (the unelevated installer can't kill an elevated process).
#[tauri::command]
pub fn shutdown_helper(backend: State<Shared>) {
    if let Backend::Remote(c) = &*backend.get() {
        let _ = c.shutdown();
    }
}

// ---------------------------------------------------------------------------
// Commands that run in the window process, never in the helper: what they open
// must not inherit admin rights, and focus can only be handed over by the
// process the user just clicked.
// ---------------------------------------------------------------------------

/// "Switch to": bring the app window of `pid` to the front.
#[tauri::command]
pub fn switch_to_window(pid: u32) -> Result<(), String> {
    crate::monitor::appwin::activate(pid)
}

/// Split a Run-dialog style line into program and arguments: a quoted program,
/// a whole line that is an existing path (spaces and all), or the first word.
fn split_command(cmd: &str) -> (String, String) {
    if let Some(rest) = cmd.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            return (rest[..end].to_string(), rest[end + 1..].trim().to_string());
        }
    }
    if std::path::Path::new(cmd).exists() {
        return (cmd.to_string(), String::new());
    }
    match cmd.split_once(char::is_whitespace) {
        Some((file, args)) => (file.to_string(), args.trim().to_string()),
        None => (cmd.to_string(), String::new()),
    }
}

/// "New task": open a program, document, folder or URL like the Run dialog,
/// optionally as administrator (UAC). Err("cancelled") if the prompt is declined.
#[tauri::command]
pub async fn run_task(command: String, admin: bool) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
    };
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let cmd = command.trim().to_string();
    if cmd.is_empty() {
        return Err("empty".into());
    }
    // off the async runtime and the UI thread: a UAC prompt blocks until answered
    tauri::async_runtime::spawn_blocking(move || {
        let (file, args) = split_command(&cmd);
        let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
        let (file_w, args_w) = (wide(&file), wide(&args));
        let verb_w = wide(if admin { "runas" } else { "open" });
        unsafe {
            // ShellExecuteEx may call into COM shell extensions
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let mut sei = SHELLEXECUTEINFOW {
                cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                // errors come back to us instead of as shell message boxes
                fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
                lpVerb: PCWSTR(verb_w.as_ptr()),
                lpFile: PCWSTR(file_w.as_ptr()),
                lpParameters: if args.is_empty() { PCWSTR::null() } else { PCWSTR(args_w.as_ptr()) },
                nShow: SW_SHOWNORMAL.0,
                ..Default::default()
            };
            ShellExecuteExW(&mut sei).map_err(|e| {
                // 1223 = the user declined the UAC prompt
                if e.code().0 as u32 & 0xFFFF == 1223 {
                    "cancelled".to_string()
                } else {
                    e.message().to_string()
                }
            })
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
