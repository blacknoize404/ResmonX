//! Windows 11 snap layouts on the custom maximize button.
//!
//! The flyout only opens over a window that answers WM_NCHITTEST with
//! HTMAXBUTTON, and the web page can't. So a transparent child window (no redirection bitmap) sits on
//! top of the page's maximize button (the page reports where it is with
//! `set_max_button`) and answers HTMAXBUTTON itself, like Windows Terminal's
//! drag bar. The page no longer gets the mouse there, so this window reports
//! hover / pressed back as the `maxbtn` event and toggles maximize on click.

use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter, Manager};
use windows::core::w;
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::{TrackMouseEvent, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, GetParent, GetWindowLongPtrW, IsZoomed, LoadCursorW, RegisterClassW,
    SetWindowPos, ShowWindow, GWLP_HINSTANCE, HTMAXBUTTON, HWND_TOP, IDC_ARROW,
    SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_MAXIMIZE, SW_RESTORE, WM_NCHITTEST,
    WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WM_NCRBUTTONDOWN,
    WM_NCRBUTTONUP, WNDCLASSW, WS_CHILD, WS_CLIPSIBLINGS, WS_EX_NOREDIRECTIONBITMAP,
};

static APP: OnceLock<AppHandle> = OnceLock::new();
static SINK: AtomicIsize = AtomicIsize::new(0);
static HOVER: AtomicBool = AtomicBool::new(false);

fn emit(state: &str) {
    if let Some(app) = APP.get() {
        let _ = app.emit("maxbtn", state);
    }
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_NCHITTEST => LRESULT(HTMAXBUTTON as isize),
        WM_NCMOUSEMOVE => {
            if !HOVER.swap(true, Ordering::Relaxed) {
                let mut t = TRACKMOUSEEVENT {
                    cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE | TME_NONCLIENT,
                    hwndTrack: hwnd,
                    dwHoverTime: 0,
                };
                let _ = unsafe { TrackMouseEvent(&mut t) };
                emit("hover");
            }
            LRESULT(0)
        }
        WM_NCMOUSELEAVE => {
            HOVER.store(false, Ordering::Relaxed);
            emit("none");
            LRESULT(0)
        }
        // handled here: DefWindowProc would run its own caption-button tracking
        WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
            emit("pressed");
            LRESULT(0)
        }
        WM_NCLBUTTONUP => {
            emit("hover");
            if let Ok(top) = unsafe { GetParent(hwnd) } {
                let zoomed = unsafe { IsZoomed(top) }.as_bool();
                let _ = unsafe { ShowWindow(top, if zoomed { SW_RESTORE } else { SW_MAXIMIZE }) };
            }
            LRESULT(0)
        }
        WM_NCRBUTTONDOWN | WM_NCRBUTTONUP => LRESULT(0),
        _ => unsafe { DefWindowProcW(hwnd, msg, wp, lp) },
    }
}

/// Create the (hidden) sink over the main window; the page places it.
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
    let Some(win) = app.get_webview_window("main") else { return };
    let Ok(parent) = win.hwnd() else { return };
    let parent = HWND(parent.0 as _);
    unsafe {
        let inst = HINSTANCE(GetWindowLongPtrW(parent, GWLP_HINSTANCE) as _);
        let class = WNDCLASSW {
            lpfnWndProc: Some(proc),
            hInstance: inst,
            lpszClassName: w!("ResmonXMaxButton"),
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            crate::debuglog::line(format!("snap layouts: RegisterClassW: {}", windows::core::Error::from_thread()));
        }
        // No redirection bitmap: nothing is drawn, yet it takes the mouse. Adding
        // WS_EX_LAYERED makes Windows refuse the child window (no error code).
        let sink = match CreateWindowExW(
            WS_EX_NOREDIRECTIONBITMAP,
            w!("ResmonXMaxButton"),
            w!(""),
            WS_CHILD | WS_CLIPSIBLINGS,
            0,
            0,
            1,
            1,
            Some(parent),
            None,
            Some(inst),
            None,
        ) {
            Ok(h) => h,
            Err(e) => {
                crate::debuglog::line(format!("snap layouts: CreateWindowExW: {e}"));
                return;
            }
        };
        SINK.store(sink.0 as isize, Ordering::Relaxed);
    }
}

/// Where the page's maximize button is, in physical client pixels; w = 0 hides it.
/// Sync command: runs on the main thread, which owns the sink window.
#[tauri::command]
pub fn set_max_button(x: i32, y: i32, w: i32, h: i32) {
    let raw = SINK.load(Ordering::Relaxed);
    if raw == 0 {
        return;
    }
    let sink = HWND(raw as _);
    let flags = SWP_NOACTIVATE | if w > 0 && h > 0 { SWP_SHOWWINDOW } else { SWP_HIDEWINDOW };
    // HWND_TOP: above the webview, which shares the same parent
    let _ = unsafe { SetWindowPos(sink, Some(HWND_TOP), x, y, w, h, flags) };
}
