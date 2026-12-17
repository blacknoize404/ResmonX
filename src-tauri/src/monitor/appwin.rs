// Which processes are "apps": they own a visible top-level window, using the
// same tests as Alt+Tab (visible, unowned, not a tool window, has a title, not
// cloaked). Everything else is a background process. The elevated helper runs
// on the user's desktop, so it sees the same windows as the UI.
use std::collections::HashMap;
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, EnumWindows, GetClassNameW, GetWindow, GetWindowLongW,
    GetWindowTextLengthW, GetWindowThreadProcessId, IsHungAppWindow, IsIconic, IsWindowVisible,
    IsZoomed, PostMessageW, SetForegroundWindow, ShowWindow, GWL_EXSTYLE, GW_OWNER, SW_MAXIMIZE,
    SW_MINIMIZE, SW_RESTORE, WM_CLOSE, WS_EX_TOOLWINDOW,
};

// shell surfaces that are always visible but aren't apps (desktop, taskbar)
const SHELL_CLASSES: [&str; 4] = ["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"];

/// An app's main window: the first one in Z order (the most recently active).
#[derive(Clone, Copy)]
pub struct AppWindow {
    hwnd: isize,
    /// Windows' own "Not responding" test: no message pumped for ~5 s
    pub hung: bool,
}

fn class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

fn pid_of(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

fn is_app_window(hwnd: HWND) -> bool {
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() {
            return false;
        }
        if GetWindow(hwnd, GW_OWNER).is_ok_and(|o| !o.is_invalid()) {
            return false;
        }
        if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0 {
            return false;
        }
        if GetWindowTextLengthW(hwnd) == 0 {
            return false;
        }
        // cloaked: suspended UWP frames and other hidden-but-"visible" windows
        let mut cloaked = 0u32;
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut _ as *mut _,
            std::mem::size_of::<u32>() as u32,
        )
        .is_ok()
            && cloaked != 0
        {
            return false;
        }
    }
    !SHELL_CLASSES.contains(&class_name(hwnd).as_str())
}

struct Ctx {
    frame_pid: u32,
    found: u32,
}

// UWP apps draw inside an ApplicationFrameHost window; the real app owns the
// CoreWindow child, so credit that process instead of the frame host.
unsafe extern "system" fn find_core(child: HWND, lp: LPARAM) -> BOOL {
    let ctx = unsafe { &mut *(lp.0 as *mut Ctx) };
    let pid = pid_of(child);
    if pid != ctx.frame_pid && class_name(child) == "Windows.UI.Core.CoreWindow" {
        ctx.found = pid;
        return false.into();
    }
    true.into()
}

unsafe extern "system" fn collect(hwnd: HWND, lp: LPARAM) -> BOOL {
    let apps = unsafe { &mut *(lp.0 as *mut HashMap<u32, AppWindow>) };
    if is_app_window(hwnd) {
        let mut pid = pid_of(hwnd);
        if class_name(hwnd) == "ApplicationFrameWindow" {
            let mut ctx = Ctx { frame_pid: pid, found: 0 };
            unsafe {
                let _ = EnumChildWindows(Some(hwnd), Some(find_core), LPARAM(&mut ctx as *mut _ as isize));
            }
            pid = ctx.found;
        }
        if pid != 0 {
            let hung = unsafe { IsHungAppWindow(hwnd).as_bool() };
            apps.entry(pid).or_insert(AppWindow { hwnd: hwnd.0 as isize, hung });
        }
    }
    true.into()
}

/// Main app window per PID.
pub fn app_windows() -> HashMap<u32, AppWindow> {
    let mut apps = HashMap::new();
    unsafe {
        let _ = EnumWindows(Some(collect), LPARAM(&mut apps as *mut _ as isize));
    }
    apps
}

/// The main window's state, for the Window submenu: "min", "max" or "normal".
pub fn window_state(pid: u32) -> Option<&'static str> {
    let w = app_windows().get(&pid).copied()?;
    let hwnd = HWND(w.hwnd as *mut _);
    Some(unsafe {
        if IsIconic(hwnd).as_bool() {
            "min"
        } else if IsZoomed(hwnd).as_bool() {
            "max"
        } else {
            "normal"
        }
    })
}

/// Window submenu: restore, minimize, maximize or close (WM_CLOSE, so the app
/// can still ask to save). Windows ignores these from our unelevated window
/// when the app runs as administrator.
pub fn window_action(pid: u32, action: &str) -> Result<(), String> {
    let w = app_windows().get(&pid).copied().ok_or("el proceso no tiene ventana")?;
    let hwnd = HWND(w.hwnd as *mut _);
    unsafe {
        match action {
            "restore" => {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            }
            "minimize" => {
                let _ = ShowWindow(hwnd, SW_MINIMIZE);
            }
            "maximize" => {
                let _ = ShowWindow(hwnd, SW_MAXIMIZE);
            }
            "close" => PostMessageW(Some(hwnd), WM_CLOSE, Default::default(), Default::default())
                .map_err(|e| e.message().to_string())?,
            _ => return Err(format!("acción desconocida: {action}")),
        }
    }
    Ok(())
}

/// Bring a process's main window to the front ("Switch to"), restoring it if
/// minimized. Runs in the UI process: it is in the foreground right after the
/// click, which is what lets Windows hand the focus over.
pub fn activate(pid: u32) -> Result<(), String> {
    let w = app_windows().get(&pid).copied().ok_or("el proceso no tiene ventana")?;
    let hwnd = HWND(w.hwnd as *mut _);
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        if !SetForegroundWindow(hwnd).as_bool() {
            return Err("Windows no permitió traer la ventana al frente".into());
        }
    }
    Ok(())
}
