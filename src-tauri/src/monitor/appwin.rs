// Which processes are "apps": they own a visible top-level window, using the
// same tests as Alt+Tab (visible, unowned, not a tool window, has a title, not
// cloaked). Everything else is a background process. The elevated helper runs
// on the user's desktop, so it sees the same windows as the UI.
use std::collections::HashSet;
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, EnumWindows, GetClassNameW, GetWindow, GetWindowLongW,
    GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible, GWL_EXSTYLE, GW_OWNER,
    WS_EX_TOOLWINDOW,
};

// shell surfaces that are always visible but aren't apps (desktop, taskbar)
const SHELL_CLASSES: [&str; 4] = ["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"];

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
    let pids = unsafe { &mut *(lp.0 as *mut HashSet<u32>) };
    if is_app_window(hwnd) {
        let pid = pid_of(hwnd);
        if class_name(hwnd) == "ApplicationFrameWindow" {
            let mut ctx = Ctx { frame_pid: pid, found: 0 };
            unsafe {
                let _ = EnumChildWindows(Some(hwnd), Some(find_core), LPARAM(&mut ctx as *mut _ as isize));
            }
            if ctx.found != 0 {
                pids.insert(ctx.found);
            }
        } else if pid != 0 {
            pids.insert(pid);
        }
    }
    true.into()
}

/// PIDs that own at least one app window.
pub fn app_pids() -> HashSet<u32> {
    let mut pids = HashSet::new();
    unsafe {
        let _ = EnumWindows(Some(collect), LPARAM(&mut pids as *mut _ as isize));
    }
    pids
}
