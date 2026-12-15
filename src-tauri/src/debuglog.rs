// Debug log for support: `resmonx.log` in the data folder (paths.rs), with
// lifecycle lines and failures from the window and the elevated helper —
// fallbacks, ETW not starting, and panics, which in the helper would
// otherwise vanish silently. Errors only, so it stays small; past 1 MB it
// rolls over to `resmonx.old.log`.
use std::io::Write;
use std::sync::{Mutex, OnceLock};
use windows::Win32::System::SystemInformation::GetLocalTime;

const MAX: u64 = 1024 * 1024;

static ROLE: OnceLock<&'static str> = OnceLock::new();
static LOCK: Mutex<()> = Mutex::new(());

pub fn path() -> std::path::PathBuf {
    crate::paths::data_dir().join("resmonx.log")
}

/// Append one line: "2026-12-15 01:30:12 [ui] message".
pub fn line(msg: impl std::fmt::Display) {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let p = path();
    if std::fs::metadata(&p).is_ok_and(|m| m.len() > MAX) {
        let _ = std::fs::rename(&p, p.with_file_name("resmonx.old.log"));
    }
    let t = unsafe { GetLocalTime() };
    let role = ROLE.get().copied().unwrap_or("?");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p) {
        let _ = writeln!(
            f,
            "{:04}-{:02}-{:02} {:02}:{:02}:{:02} [{role}] {msg}",
            t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond
        );
    }
}

/// Name this process in the log ("ui" or "helper") and record panics there,
/// keeping the default panic output too.
pub fn init(role: &'static str) {
    let _ = ROLE.set(role);
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        line(format!("panic: {info}"));
        default(info);
    }));
    line(format!("start {} v{}", if crate::paths::portable() { "portable" } else { "installed" }, env!("CARGO_PKG_VERSION")));
}
