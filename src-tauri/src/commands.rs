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

// Static hardware inventory. Needs no elevation, so it always runs here in the
// UI process instead of going through the helper.
#[tauri::command]
pub async fn get_hardware_info() -> crate::monitor::hardware::HardwareInfo {
    crate::monitor::hardware::collect()
}

// Shut down the elevated helper before an update installs, so it stops holding
// the .exe open (the unelevated installer can't kill an elevated process).
#[tauri::command]
pub fn shutdown_helper(backend: State<Shared>) {
    if let Backend::Remote(c) = &*backend.get() {
        let _ = c.shutdown();
    }
}
