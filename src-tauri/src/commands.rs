// Tauri command layer. Dispatches to the local backend (monitor in-process,
// when already elevated) or the remote one (elevated helper over the pipe).
use crate::ipc::PipeClient;
use crate::monitor::MonitorState;
use serde_json::Value;
use tauri::State;

pub enum Backend {
    Local(MonitorState),
    Remote(PipeClient),
}

#[tauri::command]
pub fn get_snapshot(backend: State<Backend>) -> Value {
    match backend.inner() {
        Backend::Local(s) => serde_json::to_value(s.snapshot()).unwrap_or(Value::Null),
        Backend::Remote(c) => c.snapshot(),
    }
}

#[tauri::command]
pub fn kill_process(backend: State<Backend>, pid: u32) -> Result<(), String> {
    match backend.inner() {
        Backend::Local(_) => crate::monitor::control::kill_process(pid),
        Backend::Remote(c) => c.kill(pid),
    }
}

#[tauri::command]
pub fn kill_process_tree(backend: State<Backend>, pid: u32) -> Result<(), String> {
    match backend.inner() {
        Backend::Local(_) => crate::monitor::control::kill_process_tree(pid),
        Backend::Remote(c) => c.kill_tree(pid),
    }
}

#[tauri::command]
pub fn suspend_process(backend: State<Backend>, pid: u32) -> Result<(), String> {
    match backend.inner() {
        Backend::Local(_) => crate::monitor::control::suspend_process(pid),
        Backend::Remote(c) => c.suspend(pid),
    }
}

#[tauri::command]
pub fn resume_process(backend: State<Backend>, pid: u32) -> Result<(), String> {
    match backend.inner() {
        Backend::Local(_) => crate::monitor::control::resume_process(pid),
        Backend::Remote(c) => c.resume(pid),
    }
}

#[tauri::command]
pub fn close_connection(
    backend: State<Backend>,
    pid: u32,
    local: String,
    remote: String,
) -> Result<(), String> {
    match backend.inner() {
        Backend::Local(_) => crate::monitor::control::close_connection(pid, &local, &remote),
        Backend::Remote(c) => c.close_conn(pid, local, remote),
    }
}

#[tauri::command]
pub fn block_process_net(
    backend: State<Backend>,
    pid: u32,
    exe: String,
    label: String,
) -> Result<(), String> {
    match backend.inner() {
        Backend::Local(_) => crate::monitor::firewall::block_process(pid, &exe, &label),
        Backend::Remote(c) => c.block_process(pid, exe, label),
    }
}

#[tauri::command]
pub fn block_remote_ip(backend: State<Backend>, ip: String) -> Result<(), String> {
    match backend.inner() {
        Backend::Local(_) => crate::monitor::firewall::block_ip(&ip),
        Backend::Remote(c) => c.block_ip(ip),
    }
}

#[tauri::command]
pub fn remove_firewall_rule(backend: State<Backend>, id: u64) -> Result<(), String> {
    match backend.inner() {
        Backend::Local(_) => crate::monitor::firewall::unblock(id),
        Backend::Remote(c) => c.unblock(id),
    }
}

#[tauri::command]
pub fn get_icon(backend: State<Backend>, path: String) -> Option<String> {
    match backend.inner() {
        Backend::Local(_) => crate::monitor::icons::get_icon(path),
        Backend::Remote(c) => c.icon(path),
    }
}

#[tauri::command]
pub fn eject_drive(backend: State<Backend>, mount: String) -> Result<(), String> {
    match backend.inner() {
        Backend::Local(_) => crate::monitor::eject::eject(&mount),
        Backend::Remote(c) => c.eject(mount),
    }
}

// On demand, not in the snapshot: walking every handle in the system is too
// heavy for each poll. Runs off the main thread (async command).
#[tauri::command]
pub async fn list_open_files(backend: State<'_, Backend>) -> Result<Value, String> {
    match backend.inner() {
        Backend::Local(_) => serde_json::to_value(crate::monitor::handles::open_files())
            .map_err(|e| e.to_string()),
        Backend::Remote(c) => c.open_files(),
    }
}

#[tauri::command]
pub async fn close_file_handle(
    backend: State<'_, Backend>,
    pid: u32,
    path: String,
) -> Result<Value, String> {
    match backend.inner() {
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
pub fn shutdown_helper(backend: State<Backend>) {
    if let Backend::Remote(c) = backend.inner() {
        let _ = c.shutdown();
    }
}
