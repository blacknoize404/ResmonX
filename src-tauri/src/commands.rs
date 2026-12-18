// Tauri command layer. Dispatches to the local backend (monitor in-process,
// when already elevated) or the remote one (elevated helper over the pipe).
use crate::ipc::{self, PipeClient};
use crate::monitor::MonitorState;
use serde::Serialize;
use serde_json::Value;
use std::sync::{RwLock, RwLockReadGuard};
use tauri::{AppHandle, Manager, State};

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

/// Runs `f` on the blocking pool. Tauri runs a sync command on the window's
/// thread, so a slow one (a helper round trip queued behind a handle walk, an
/// eject, a service stop) used to freeze the whole UI; here it only waits.
async fn run<R: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&Backend) -> R + Send + 'static,
) -> Result<R, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // the backend is managed once setup has started it (after the UAC
        // prompt); the page can call before that, and just tries again
        let shared = app.try_state::<Shared>().ok_or_else(|| "backend not ready".to_string())?;
        let guard = shared.get();
        Ok(f(&guard))
    })
    .await
    .map_err(|e| e.to_string())?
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
pub async fn get_snapshot(app: AppHandle) -> Result<Value, String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(s) => serde_json::to_value(s.snapshot()).unwrap_or(Value::Null),
            Backend::Remote(c) => c.snapshot(),
        }
    })
    .await
}

#[tauri::command]
pub async fn kill_process(app: AppHandle, pid: u32) -> Result<(), String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::control::kill_process(pid),
            Backend::Remote(c) => c.kill(pid),
        }
    })
    .await?
}

#[tauri::command]
pub async fn kill_process_tree(app: AppHandle, pid: u32) -> Result<(), String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::control::kill_process_tree(pid),
            Backend::Remote(c) => c.kill_tree(pid),
        }
    })
    .await?
}

#[tauri::command]
pub async fn suspend_process(app: AppHandle, pid: u32) -> Result<(), String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::control::suspend_process(pid),
            Backend::Remote(c) => c.suspend(pid),
        }
    })
    .await?
}

#[tauri::command]
pub async fn resume_process(app: AppHandle, pid: u32) -> Result<(), String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::control::resume_process(pid),
            Backend::Remote(c) => c.resume(pid),
        }
    })
    .await?
}

#[tauri::command]
pub async fn close_connection(app: AppHandle, pid: u32, local: String, remote: String) -> Result<(), String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::control::close_connection(pid, &local, &remote),
            Backend::Remote(c) => c.close_conn(pid, local, remote),
        }
    })
    .await?
}

#[tauri::command]
pub async fn block_process_net(app: AppHandle, pid: u32, exe: String, label: String) -> Result<(), String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::firewall::block_process(pid, &exe, &label),
            Backend::Remote(c) => c.block_process(pid, exe, label),
        }
    })
    .await?
}

#[tauri::command]
pub async fn block_remote_ip(app: AppHandle, ip: String) -> Result<(), String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::firewall::block_ip(&ip),
            Backend::Remote(c) => c.block_ip(ip),
        }
    })
    .await?
}

#[tauri::command]
pub async fn remove_firewall_rule(app: AppHandle, id: u64) -> Result<(), String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::firewall::unblock(id),
            Backend::Remote(c) => c.unblock(id),
        }
    })
    .await?
}

#[tauri::command]
pub async fn get_icon(app: AppHandle, path: String) -> Result<Option<String>, String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::icons::get_icon(path),
            Backend::Remote(c) => c.icon(path),
        }
    })
    .await
}

#[tauri::command]
pub async fn eject_drive(app: AppHandle, mount: String) -> Result<(), String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::eject::eject(&mount),
            Backend::Remote(c) => c.eject(mount),
        }
    })
    .await?
}

// On demand, not in the snapshot: walking every handle in the system is too
// heavy for each poll. Runs off the main thread (async command).
#[tauri::command]
pub async fn list_open_files(app: AppHandle) -> Result<Value, String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => serde_json::to_value(crate::monitor::handles::open_files())
                .map_err(|e| e.to_string()),
            Backend::Remote(c) => c.open_files(),
        }
    })
    .await?
}

// Modules loaded by one process, for the detail panel. Through the helper when
// there is one: other users' processes refuse an unelevated caller.
#[tauri::command]
pub async fn list_modules(app: AppHandle, pid: u32) -> Result<Value, String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::modules::modules(pid)
                .and_then(|m| serde_json::to_value(m).map_err(|e| e.to_string())),
            Backend::Remote(c) => c.modules(pid),
        }
    })
    .await?
}

// Kernel drivers; the helper sees load addresses and serviceless images
#[tauri::command]
pub async fn list_drivers(app: AppHandle) -> Result<Value, String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => serde_json::to_value(crate::monitor::drivers::list()).map_err(|e| e.to_string()),
            Backend::Remote(c) => c.drivers(),
        }
    })
    .await?
}

#[tauri::command]
pub async fn close_file_handle(app: AppHandle, pid: u32, path: String) -> Result<Value, String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::handles::close_file(pid, &path).map(Value::from),
            Backend::Remote(c) => c.close_file(pid, path),
        }
    })
    .await?
}

/// Service action: start, stop, restart, or a start type (auto, delayed,
/// manual, disabled).
#[tauri::command]
pub async fn service_control(app: AppHandle, name: String, action: String) -> Result<(), String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(s) => s.service_control(&name, &action),
            Backend::Remote(c) => c.service(name, action),
        }
    })
    .await?
}

// Priority class by name: realtime, high, above, normal, below, idle.
#[tauri::command]
pub async fn get_priority(app: AppHandle, pid: u32) -> Result<Value, String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::control::get_priority(pid).map(Value::from),
            Backend::Remote(c) => c.get_priority(pid),
        }
    })
    .await?
}

// I/O priority, memory priority and efficiency mode (monitor/tuning.rs)
#[tauri::command]
pub async fn get_tuning(app: AppHandle, pid: u32) -> Result<Value, String> {
    run(app, move |backend| match backend {
        Backend::Local(_) => crate::monitor::tuning::get(pid)
            .and_then(|t| serde_json::to_value(t).map_err(|e| e.to_string())),
        Backend::Remote(c) => c.get_tuning(pid),
    })
    .await?
}

#[tauri::command]
pub async fn set_tuning(app: AppHandle, pid: u32, kind: String, value: String) -> Result<(), String> {
    run(app, move |backend| match backend {
        Backend::Local(_) => crate::monitor::tuning::set(pid, &kind, &value),
        Backend::Remote(c) => c.set_tuning(pid, kind, value),
    })
    .await?
}

/// Returns the class Windows applied (realtime can fall back to high).
#[tauri::command]
pub async fn set_priority(app: AppHandle, pid: u32, class: String) -> Result<Value, String> {
    run(app, move |backend| {
        match backend {
            Backend::Local(_) => crate::monitor::control::set_priority(pid, &class).map(Value::from),
            Backend::Remote(c) => c.set_priority(pid, class),
        }
    })
    .await?
}

// Static hardware inventory. Needs no elevation, so it always runs here in the
// UI process instead of going through the helper.
#[tauri::command]
pub async fn get_hardware_info() -> Result<crate::monitor::hardware::HardwareInfo, String> {
    tauri::async_runtime::spawn_blocking(crate::monitor::hardware::collect)
        .await
        .map_err(|e| e.to_string())
}

// History log: events newer than `after` (0 = everything kept).
#[tauri::command]
pub async fn get_history(app: AppHandle, after: u64) -> Result<Value, String> {
    run(app, move |backend| match backend {
        Backend::Local(s) => serde_json::to_value(s.history_since(after)).map_err(|e| e.to_string()),
        Backend::Remote(c) => c.history(after),
    })
    .await?
}

#[tauri::command]
pub async fn clear_history(app: AppHandle) -> Result<(), String> {
    run(app, move |backend| match backend {
        Backend::Local(s) => {
            s.history_clear();
            Ok(())
        }
        Backend::Remote(c) => c.history_clear(),
    })
    .await?
}

// Long-range statistics over the last `range_s` seconds.
#[tauri::command]
pub async fn get_stats(app: AppHandle, range_s: u64) -> Result<Value, String> {
    run(app, move |backend| match backend {
        Backend::Local(s) => serde_json::to_value(s.stats(range_s)).map_err(|e| e.to_string()),
        Backend::Remote(c) => c.stats(range_s),
    })
    .await?
}

#[tauri::command]
pub async fn clear_stats(app: AppHandle) -> Result<(), String> {
    run(app, move |backend| match backend {
        Backend::Local(s) => {
            s.stats_clear();
            Ok(())
        }
        Backend::Remote(c) => c.stats_clear(),
    })
    .await?
}

// Present devices for the Drivers section's device tree; no elevation needed.
#[tauri::command]
pub async fn list_devices() -> Result<Vec<crate::monitor::devices::DeviceInfo>, String> {
    tauri::async_runtime::spawn_blocking(crate::monitor::devices::list)
        .await
        .map_err(|e| e.to_string())
}

// Startup entries. Reading needs no elevation, so it runs here; changing a
// machine-wide entry (HKLM, the common Startup folder) goes through the helper
// when there is one, and the user-scope ones always run here.
// File details (version, dates, signature) and SHA-256 for the detail panel and
// the File details dialogs; reading files needs no elevation, so they run here.
#[tauri::command]
pub async fn file_info(path: String) -> Result<crate::monitor::fileinfo::FileInfo, String> {
    tauri::async_runtime::spawn_blocking(move || crate::monitor::fileinfo::info(&path))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn file_sha256(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || crate::monitor::fileinfo::sha256(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_startup() -> Result<Vec<crate::monitor::startup::StartupItem>, String> {
    tauri::async_runtime::spawn_blocking(crate::monitor::startup::list)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_startup_enabled(app: AppHandle, id: String, enabled: bool) -> Result<(), String> {
    run(app, move |backend| {
        use crate::monitor::startup;
        match backend {
            Backend::Remote(c) if startup::needs_admin(&id) => c.startup_set(id, enabled),
            _ => startup::set_enabled(&id, enabled),
        }
    })
    .await?
}

#[tauri::command]
pub async fn remove_startup_item(app: AppHandle, id: String) -> Result<(), String> {
    run(app, move |backend| {
        use crate::monitor::startup;
        match backend {
            Backend::Remote(c) if startup::needs_admin(&id) => c.startup_remove(id),
            _ => startup::remove(&id),
        }
    })
    .await?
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

// Window submenu, also from the window process: "min" / "max" / "normal", or none
#[tauri::command]
pub fn window_state(pid: u32) -> Option<&'static str> {
    crate::monitor::appwin::window_state(pid)
}

#[tauri::command]
pub fn window_action(pid: u32, action: String) -> Result<(), String> {
    crate::monitor::appwin::window_action(pid, &action)
}

/// Split a Run-dialog style line into program and arguments: a quoted program,
/// a whole line that is an existing path (spaces and all), an unquoted path up
/// to ".exe" (uninstall strings often carry spaces without quotes), or the
/// first word.
fn split_command(cmd: &str) -> (String, String) {
    if let Some(rest) = cmd.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            return (rest[..end].to_string(), rest[end + 1..].trim().to_string());
        }
    }
    if std::path::Path::new(cmd).exists() {
        return (cmd.to_string(), String::new());
    }
    if let Some(i) = cmd.to_ascii_lowercase().find(".exe") {
        let (file, args) = cmd.split_at(i + 4);
        if std::path::Path::new(file).exists() {
            return (file.to_string(), args.trim().to_string());
        }
    }
    match cmd.split_once(char::is_whitespace) {
        Some((file, args)) => (file.to_string(), args.trim().to_string()),
        None => (cmd.to_string(), String::new()),
    }
}

/// Run a command line like the Run dialog (ShellExecuteEx), optionally as
/// administrator. Blocking: a UAC prompt waits for an answer. Err("cancelled")
/// when the prompt is declined.
pub(crate) fn shell_run(cmd: &str, admin: bool) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
    };
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let (file, args) = split_command(cmd.trim());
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
}

/// "New task": open a program, document, folder or URL like the Run dialog,
/// optionally as administrator (UAC). Err("cancelled") if the prompt is declined.
#[tauri::command]
pub async fn run_task(command: String, admin: bool) -> Result<(), String> {
    let cmd = command.trim().to_string();
    if cmd.is_empty() {
        return Err("empty".into());
    }
    // off the async runtime and the UI thread: a UAC prompt blocks until answered
    tauri::async_runtime::spawn_blocking(move || shell_run(&cmd, admin))
        .await
        .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------------------
// Programs section and "Open in Registry": window process, no helper. An
// uninstaller or Regedit asks for its own elevation.
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn list_programs() -> Result<Vec<crate::monitor::programs::Program>, String> {
    tauri::async_runtime::spawn_blocking(crate::monitor::programs::list)
        .await
        .map_err(|e| e.to_string())
}

/// Start a program's uninstaller (`modify`: its repair / change command).
#[tauri::command]
pub async fn run_uninstaller(id: String, modify: bool) -> Result<(), String> {
    use crate::monitor::programs::{modify_command, uninstall_command};
    tauri::async_runtime::spawn_blocking(move || {
        let cmd = if modify { modify_command(&id)? } else { uninstall_command(&id)? };
        shell_run(&cmd, false)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_registry(key: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::monitor::programs::open_in_regedit(&key))
        .await
        .map_err(|e| e.to_string())?
}

// Replace Task Manager (IFEO Debugger on taskmgr.exe). The status is read here,
// in the window process; writing HKLM needs the helper (or an elevated window).
#[tauri::command]
pub fn taskmgr_status() -> crate::monitor::taskmgr::TaskmgrStatus {
    crate::monitor::taskmgr::status()
}

#[tauri::command]
pub async fn set_taskmgr(app: AppHandle, on: bool, replace: bool) -> Result<(), String> {
    run(app, move |backend| match backend {
        Backend::Local(_) if !ipc::is_elevated() => Err("admin".to_string()),
        Backend::Local(_) => crate::monitor::taskmgr::set(on, replace),
        Backend::Remote(c) => c.set_taskmgr(on, replace),
    })
    .await?
}

// Windows' own Task Manager even while ResmonX replaces it. Task Manager asks
// for admin rights, so it starts from the helper (or an elevated window); an
// unelevated window without a replacement just runs it and lets UAC ask.
#[tauri::command]
pub async fn open_windows_taskmgr(app: AppHandle) -> Result<(), String> {
    run(app, move |backend| match backend {
        Backend::Local(_) if !ipc::is_elevated() => crate::monitor::taskmgr::open_windows_unelevated(),
        Backend::Local(_) => crate::monitor::taskmgr::open_windows(),
        Backend::Remote(c) => c.open_windows_taskmgr(),
    })
    .await?
}
