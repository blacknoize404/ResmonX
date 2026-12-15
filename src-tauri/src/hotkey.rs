// Global hotkey that shows or hides the main window. RegisterHotKey ties a
// hotkey to the thread that registered it, and that thread has to pump
// messages to get WM_HOTKEY, so it lives on a thread of its own; changes reach
// it as a thread message. Plain Win32: no plugin, so Tauri's version stays put.
use serde::{Deserialize, Serialize};
use std::sync::mpsc;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_NOREPEAT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_APP, WM_HOTKEY, WM_USER,
};

/// A key combination: `mods` are MOD_ALT (1) | MOD_CONTROL (2) | MOD_SHIFT (4)
/// | MOD_WIN (8), `vk` a virtual-key code; `label` is what Options shows.
#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub struct Hotkey {
    pub mods: u32,
    pub vk: u32,
    pub label: String,
}

const ID: i32 = 1;
const WM_SET: u32 = WM_APP + 1;

struct Worker {
    thread: u32,
    // the combination to apply on the next WM_SET, and whether it took
    pending: Mutex<Option<Hotkey>>,
    done: Mutex<mpsc::Receiver<bool>>,
}

static WORKER: OnceLock<Worker> = OnceLock::new();

/// Start the hotkey thread; `on_press` runs (on that thread) for each press.
pub fn start(on_press: impl Fn() + Send + 'static) {
    let (tid_tx, tid_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();
    std::thread::spawn(move || unsafe {
        let mut msg = MSG::default();
        // create the message queue before anyone posts to it
        let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
        let _ = tid_tx.send(GetCurrentThreadId());
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            match msg.message {
                WM_HOTKEY => on_press(),
                WM_SET => {
                    let _ = UnregisterHotKey(None, ID);
                    let next = WORKER.get().and_then(|w| w.pending.lock().unwrap().take());
                    let ok = match next {
                        Some(h) => RegisterHotKey(None, ID, HOT_KEY_MODIFIERS(h.mods) | MOD_NOREPEAT, h.vk).is_ok(),
                        None => true,
                    };
                    let _ = done_tx.send(ok);
                }
                _ => {}
            }
        }
    });
    if let Ok(thread) = tid_rx.recv_timeout(Duration::from_secs(2)) {
        let _ = WORKER.set(Worker { thread, pending: Mutex::new(None), done: Mutex::new(done_rx) });
    }
}

/// Register `hk` (or clear the hotkey with None). False when Windows refuses:
/// another app already holds that combination.
pub fn set(hk: Option<Hotkey>) -> bool {
    let Some(w) = WORKER.get() else { return false };
    let clearing = hk.is_none();
    *w.pending.lock().unwrap() = hk;
    let done = w.done.lock().unwrap();
    // drop a stale answer from a call that timed out
    while done.try_recv().is_ok() {}
    if unsafe { PostThreadMessageW(w.thread, WM_SET, WPARAM(0), LPARAM(0)) }.is_err() {
        return clearing;
    }
    done.recv_timeout(Duration::from_secs(2)).unwrap_or(false)
}
