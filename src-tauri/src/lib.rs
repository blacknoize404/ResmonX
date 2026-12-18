mod commands;
mod debuglog;
mod export;
mod hotkey;
mod ipc;
mod monitor;
mod paths;
mod snap;

use commands::{Backend, Shared};
use monitor::MonitorState;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

// Tray menu item handles: autostart sync + retitling on language change.
struct TrayMenu {
    widget: MenuItem<tauri::Wry>,
    show_main: MenuItem<tauri::Wry>,
    autostart: CheckMenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

// Translated labels sent by the frontend on startup and language change.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct UiLabels {
    widget: String,
    show_main: String,
    autostart: String,
    quit: String,
    title: String,
}

fn arg_value(args: &[String], key: &str) -> Option<String> {
    let i = args.iter().position(|a| a == key)?;
    args.get(i + 1).cloned()
}

// Sections a launch can open with --tab (TabId in src/lib/tabs.ts).
const TABS: [&str; 16] = [
    "overview", "cpu", "memory", "disk", "network", "processes", "services", "startup",
    "programs", "drivers", "history", "stats", "gpu", "battery", "hardware", "options",
];

/// What the command line asks for, on a first launch or forwarded by a second one:
/// `--tab <section>`, `--pid <n>` (open that process's detail panel), `--tray`
/// (stay in the tray; `--autostart` implies it) and `--minimized`. With none of them the window is shown and focused. Only the
/// first launch's `--no-elevate` (skip the UAC prompt at startup) and
/// `--no-updates` (no update check or button) count.
#[derive(Default)]
struct LaunchArgs {
    tab: Option<String>,
    pid: Option<u32>,
    /// --name <exe>: that process's details (or Processes filtered if several)
    name: Option<String>,
    /// --path <file>: Disk > In use filtered by it ("who holds this file")
    path: Option<String>,
    /// --filter <text>: typed into the section's filter
    filter: Option<String>,
    /// --widget: show the floating widget
    widget: bool,
    tray: bool,
    minimized: bool,
    no_elevate: bool,
    no_updates: bool,
}

fn parse_launch(args: &[String]) -> LaunchArgs {
    LaunchArgs {
        tab: arg_value(args, "--tab")
            .map(|t| t.to_ascii_lowercase())
            .filter(|t| TABS.contains(&t.as_str())),
        pid: arg_value(args, "--pid").and_then(|p| p.trim().parse().ok()),
        name: arg_value(args, "--name").map(|n| n.trim().to_string()).filter(|n| !n.is_empty()),
        path: arg_value(args, "--path").map(|n| n.trim().to_string()).filter(|n| !n.is_empty()),
        filter: arg_value(args, "--filter").filter(|n| !n.is_empty()),
        widget: args.iter().any(|a| a == "--widget"),
        tray: args.iter().any(|a| a == "--tray" || a == "--autostart"),
        minimized: args.iter().any(|a| a == "--minimized"),
        no_elevate: args.iter().any(|a| a == "--no-elevate"),
        no_updates: args.iter().any(|a| a == "--no-updates"),
    }
}

// Preferences Rust needs before the page loads, in <app config dir>/launch.json
// (the data folder in portable mode). The rest of the settings live in the
// frontend's localStorage.
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct LaunchConfig {
    elevate_on_start: bool,
    /// global show/hide hotkey, off by default
    hotkey: Option<hotkey::Hotkey>,
}

impl Default for LaunchConfig {
    fn default() -> Self {
        Self { elevate_on_start: true, hotkey: None }
    }
}

fn config_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    if paths::portable() {
        return Some(paths::data_dir().join("launch.json"));
    }
    app.path().app_config_dir().ok().map(|d| d.join("launch.json"))
}

fn write_config(app: &AppHandle, cfg: &LaunchConfig) -> Result<(), String> {
    let path = config_path(app).ok_or("no config dir")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string(cfg).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

fn read_config(app: &AppHandle) -> LaunchConfig {
    config_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

#[tauri::command]
fn get_elevate_on_start(app: AppHandle) -> bool {
    read_config(&app).elevate_on_start
}

#[tauri::command]
fn set_elevate_on_start(app: AppHandle, enabled: bool) -> Result<(), String> {
    let mut cfg = read_config(&app);
    cfg.elevate_on_start = enabled;
    write_config(&app, &cfg)
}

#[tauri::command]
fn get_hotkey(app: AppHandle) -> Option<hotkey::Hotkey> {
    read_config(&app).hotkey
}

/// Register the show/hide hotkey (None clears it) and save it. Err("taken")
/// when another app already holds the combination; the old one stays then.
#[tauri::command]
fn set_hotkey(app: AppHandle, hotkey: Option<hotkey::Hotkey>) -> Result<(), String> {
    let mut cfg = read_config(&app);
    if !hotkey::set(hotkey.clone()) {
        // put the previous one back
        hotkey::set(cfg.hotkey.clone());
        return Err("taken".into());
    }
    cfg.hotkey = hotkey;
    write_config(&app, &cfg)
}

/// The data folder when running portable, None otherwise.
#[tauri::command]
fn get_portable() -> Option<String> {
    paths::portable().then(|| paths::data_dir().to_string_lossy().into_owned())
}

/// Hotkey press: bring the window up, or hide it when it's already in front.
fn toggle_main(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else { return };
    let shown = win.is_visible().unwrap_or(false) && !win.is_minimized().unwrap_or(false);
    if shown && win.is_focused().unwrap_or(false) {
        let _ = win.hide();
    } else {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

// Started with --no-updates (e.g. by a package manager that owns the binary).
struct UpdatesLocked(bool);

#[tauri::command]
fn updates_locked(locked: State<UpdatesLocked>) -> bool {
    locked.0
}

// Tab and process asked for on the first launch, parked before any window
// exists. The page collects them once it mounts: it can mount while setup
// still waits on the UAC prompt (the prompt pumps messages), so an event or a
// value set in setup could arrive too late or too early.
#[derive(Default, Clone, serde::Serialize)]
struct LaunchTarget {
    tab: Option<String>,
    pid: Option<u32>,
    name: Option<String>,
    path: Option<String>,
    filter: Option<String>,
}

impl LaunchTarget {
    fn of(l: &LaunchArgs) -> Self {
        Self {
            tab: l.tab.clone(),
            pid: l.pid,
            name: l.name.clone(),
            path: l.path.clone(),
            filter: l.filter.clone(),
        }
    }
}

struct PendingLaunch(Mutex<LaunchTarget>);

#[tauri::command]
fn take_launch(pending: State<PendingLaunch>) -> LaunchTarget {
    std::mem::take(&mut *pending.0.lock().unwrap())
}

/// Show the main window the way `launch` asks; `first` is the app's own launch,
/// otherwise a second launch forwarded by the single-instance plugin.
fn apply_launch(app: &AppHandle, launch: &LaunchArgs, first: bool) {
    // the first launch's target is already parked in PendingLaunch; later ones
    // reach the open window as one event
    if !first {
        let _ = app.emit("launch", LaunchTarget::of(launch));
    }
    if launch.widget {
        match app.get_webview_window("widget") {
            Some(w) => {
                let _ = w.show();
            }
            None => build_widget(app),
        }
    }
    let Some(win) = app.get_webview_window("main") else { return };
    if launch.tray {
        return; // first launch: stays hidden; later: leave the window as it is
    }
    let _ = win.show();
    if launch.minimized {
        let _ = win.minimize();
    } else {
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

// If already elevated (e.g. dev in an admin terminal), or told not to ask,
// monitor in-process. Otherwise spawn the elevated helper and talk over the
// pipe; if the user cancels the UAC prompt or it can't connect, fall back to
// local unelevated (everything but ETW). The `elevate` command can still
// start the helper later.
fn start_backend(elevate: bool) -> Backend {
    if ipc::is_elevated() || !elevate {
        if ipc::is_elevated() {
            monitor::taskmgr::repair();
        }
        return Backend::Local(MonitorState::new());
    }
    let pipe = ipc::gen_pipe_name();
    match ipc::spawn_helper_elevated(&pipe, std::process::id()) {
        Ok(helper_pid) => match ipc::PipeClient::connect(&pipe, helper_pid) {
            Some(c) => Backend::Remote(c),
            None => {
                debuglog::line(format!("helper {helper_pid} started but the pipe didn't connect; running unelevated"));
                Backend::Local(MonitorState::new())
            }
        },
        Err(ipc::SpawnErr::Cancelled) => {
            debuglog::line("UAC prompt declined; running unelevated");
            Backend::Local(MonitorState::new())
        }
        Err(ipc::SpawnErr::Other) => {
            debuglog::line("could not start the helper; running unelevated");
            Backend::Local(MonitorState::new())
        }
    }
}

/// Path of the debug log, for Options' "Open log folder".
#[tauri::command]
fn debug_log_path() -> String {
    debuglog::path().to_string_lossy().into_owned()
}

// Floating widget window, logical size (compact metrics + process list).
const WIDGET_W: f64 = 300.0;
const WIDGET_H: f64 = 480.0;

// Create the widget window near the top-right of the primary monitor.
fn build_widget(app: &tauri::AppHandle) {
    let (x, y) = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let w = m.size().width as f64 / m.scale_factor();
            ((w - WIDGET_W - 24.0).max(0.0), 48.0)
        })
        .unwrap_or((48.0, 48.0));
    let _ = WebviewWindowBuilder::new(
        app,
        "widget",
        WebviewUrl::App("index.html?view=widget".into()),
    )
    .title("ResmonX Widget")
    .inner_size(WIDGET_W, WIDGET_H)
    .position(x, y)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .min_inner_size(240.0, 200.0)
    .resizable(true)
    .shadow(false)
    .build();
}

// The borderless main window keeps square corners unless DWM rounds them
// (Win11 only; ignored on Win10). The widget window is transparent and skips this.
#[cfg(windows)]
fn round_window_corners(app: &AppHandle) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    };
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let Ok(hwnd) = win.hwnd() else { return };
    let pref = DWMWCP_ROUND;
    unsafe {
        let _ = DwmSetWindowAttribute(
            HWND(hwnd.0 as _),
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &pref as *const _ as *const _,
            std::mem::size_of_val(&pref) as u32,
        );
    }
}

#[cfg(not(windows))]
fn round_window_corners(_app: &AppHandle) {}

// Toggle the floating widget: create on first use, then show/hide.
#[tauri::command]
fn toggle_widget(app: tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("widget") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            let _ = win.show();
            let _ = win.set_focus();
        }
        return;
    }
    build_widget(&app);
}

#[tauri::command]
fn get_autostart(app: tauri::AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(
    app: tauri::AppHandle,
    tray: tauri::State<TrayMenu>,
    enabled: bool,
) -> Result<(), String> {
    let al = app.autolaunch();
    let res = if enabled { al.enable() } else { al.disable() };
    res.map_err(|e| e.to_string())?;
    let _ = tray.autostart.set_checked(enabled);
    Ok(())
}

#[tauri::command]
fn set_ui_language(app: tauri::AppHandle, labels: UiLabels) {
    if let Some(m) = app.try_state::<TrayMenu>() {
        let _ = m.widget.set_text(&labels.widget);
        let _ = m.show_main.set_text(&labels.show_main);
        let _ = m.autostart.set_text(&labels.autostart);
        let _ = m.quit.set_text(&labels.quit);
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_title(&labels.title);
    }
}

// Bring the main window forward and switch it to the given tab.
#[tauri::command]
fn open_main_tab(app: tauri::AppHandle, tab: String) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
    let _ = app.emit("switch-tab", tab);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    paths::init(&args);
    let helper = args.iter().any(|a| a == "--helper");
    debuglog::init(if helper { "helper" } else { "ui" });

    // Helper mode (elevated, no window): serves the monitoring over the pipe.
    // Uninstaller (hooks.nsh), elevated: undo the Task Manager replacement and exit.
    if args.iter().any(|a| a == "--restore-taskmgr") {
        let r = monitor::taskmgr::set(false, false);
        debuglog::line(format!("--restore-taskmgr: {r:?}"));
        return;
    }

    if helper {
        if let (Some(pipe), Some(parent)) = (
            arg_value(&args, "--pipe"),
            arg_value(&args, "--parent").and_then(|p| p.parse::<u32>().ok()),
        ) {
            ipc::run_server(&pipe, parent);
        }
        return;
    }

    // Self-heal: remove a stale RUNASADMIN layer on our .exe (from an old
    // version that self-elevated) that would force the window to high
    // integrity, which Target Mode won't light. Takes effect on the next launch.
    ipc::clear_own_runasadmin_layer();

    let launch = parse_launch(&args);

    // Portable: WebView2's own data (localStorage, cache) goes to the data
    // folder too. The variable wins over the folder Tauri passes.
    if paths::portable() {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", paths::data_dir().join("webview"));
    }

    tauri::Builder::default()
        // First, so a second launch hands its arguments to this instance and
        // exits before its setup runs: no second window, helper or UAC prompt.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            apply_launch(app, &parse_launch(&argv), false);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .manage(PendingLaunch(Mutex::new(LaunchTarget::of(&launch))))
        // a portable copy can't be updated in place by the installer
        .manage(UpdatesLocked(launch.no_updates || paths::portable()))
        .on_window_event(|window, event| {
            // Closing the main window minimizes to tray instead of quitting;
            // "Salir" in the tray is the only real exit.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(move |app| {
            // Here rather than before the builder, so only the instance that
            // survives the single-instance check spawns the helper (and asks UAC).
            let elevate = !launch.no_elevate && read_config(app.handle()).elevate_on_start;
            app.manage(Shared::new(start_backend(elevate)));
            // The window is created hidden (tauri.conf.json); show it unless the
            // launch asks for the tray (autostart does).
            apply_launch(app.handle(), &launch, true);
            round_window_corners(app.handle());
            snap::init(app.handle());

            // global show/hide hotkey, if one is set
            let handle = app.handle().clone();
            hotkey::start(move || {
                let h = handle.clone();
                let _ = handle.run_on_main_thread(move || toggle_main(&h));
            });
            if let Some(hk) = read_config(app.handle()).hotkey {
                hotkey::set(Some(hk));
            }

            // Tray: toggle widget, restore main, autostart, quit.
            let widget_i =
                MenuItem::with_id(app, "widget", "Mostrar/ocultar widget", true, None::<&str>)?;
            let main_i =
                MenuItem::with_id(app, "show_main", "Mostrar ResmonX", true, None::<&str>)?;
            let auto_on = app.autolaunch().is_enabled().unwrap_or(false);
            let auto_i = CheckMenuItem::with_id(
                app,
                "autostart",
                "Iniciar con Windows",
                true,
                auto_on,
                None::<&str>,
            )?;
            let sep = PredefinedMenuItem::separator(app)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit_i = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&widget_i, &main_i, &sep, &auto_i, &sep2, &quit_i])?;
            app.manage(TrayMenu {
                widget: widget_i,
                show_main: main_i,
                autostart: auto_i,
                quit: quit_i,
            });
            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("ResmonX")
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "widget" => toggle_widget(app.clone()),
                    "autostart" => {
                        // the check item toggles itself on click; apply that state
                        let on = app
                            .state::<TrayMenu>()
                            .autostart
                            .is_checked()
                            .unwrap_or(false);
                        let al = app.autolaunch();
                        let _ = if on { al.enable() } else { al.disable() };
                    }
                    "show_main" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon().cloned() {
                tray = tray.icon(icon);
            }
            tray.build(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_snapshot,
            commands::kill_process,
            commands::kill_process_tree,
            commands::suspend_process,
            commands::resume_process,
            commands::close_connection,
            commands::block_process_net,
            commands::block_remote_ip,
            commands::remove_firewall_rule,
            commands::get_icon,
            commands::eject_drive,
            commands::list_open_files,
            commands::list_modules,
            commands::close_file_handle,
            commands::get_hardware_info,
            commands::shutdown_helper,
            toggle_widget,
            open_main_tab,
            get_autostart,
            set_autostart,
            set_ui_language,
            take_launch,
            commands::get_admin_status,
            commands::elevate,
            get_elevate_on_start,
            set_elevate_on_start,
            updates_locked,
            get_hotkey,
            set_hotkey,
            get_portable,
            debug_log_path,
            commands::list_programs,
            commands::run_uninstaller,
            commands::open_registry,
            commands::taskmgr_status,
            snap::set_max_button,
            commands::set_taskmgr,
            commands::get_tuning,
            commands::set_tuning,
            commands::window_state,
            commands::window_action,
            commands::open_windows_taskmgr,
            commands::service_control,
            commands::list_drivers,
            commands::list_devices,
            commands::get_history,
            commands::clear_history,
            commands::get_stats,
            commands::clear_stats,
            commands::list_startup,
            commands::file_info,
            commands::file_sha256,
            commands::set_startup_enabled,
            commands::remove_startup_item,
            commands::get_priority,
            commands::set_priority,
            commands::switch_to_window,
            commands::run_task,
            export::export_pdf,
            export::save_bytes,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
