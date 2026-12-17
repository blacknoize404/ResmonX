//! Replace Task Manager: an Image File Execution Options `Debugger` value on
//! taskmgr.exe makes Windows run ResmonX instead (Ctrl+Shift+Esc, the taskbar
//! menu, `taskmgr`). Windows appends the taskmgr path and its arguments, which
//! `parse_launch` ignores. Reading needs no rights; writing HKLM goes through
//! the elevated helper. Another tool's value is only replaced when the user
//! confirms, and is kept in `ResmonXPrevious` so turning off (or uninstalling,
//! hooks.nsh → `--restore-taskmgr`) puts it back.

use serde::Serialize;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, WIN32_ERROR};
use windows::Win32::System::Registry::{
    RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_LOCAL_MACHINE, REG_SZ, RRF_RT_REG_SZ,
    RRF_SUBKEY_WOW6464KEY,
};

const PREVIOUS: &str = "ResmonXPrevious";
const KEY: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe";

#[derive(Serialize)]
pub struct TaskmgrStatus {
    /// the Debugger value points at this .exe
    pub ours: bool,
    /// someone else's replacement (Process Explorer, System Explorer…), as registered
    pub other: Option<String>,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn debugger() -> Option<String> {
    read("Debugger")
}

fn read(name: &str) -> Option<String> {
    let (k, v) = (wide(KEY), wide(name));
    let mut buf = vec![0u16; 1024];
    let mut len = (buf.len() * 2) as u32;
    let r = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(k.as_ptr()),
            PCWSTR(v.as_ptr()),
            RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY,
            None,
            Some(buf.as_mut_ptr() as *mut _),
            Some(&mut len),
        )
    };
    if r != ERROR_SUCCESS {
        return None;
    }
    let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    Some(String::from_utf16_lossy(&buf[..n]).trim().to_string()).filter(|s| !s.is_empty())
}

/// The program a Debugger value runs: the quoted path, or up to ".exe".
fn exe_of(cmd: &str) -> String {
    if let Some(rest) = cmd.strip_prefix('"') {
        return rest.split('"').next().unwrap_or("").to_string();
    }
    let lower = cmd.to_ascii_lowercase();
    match lower.find(".exe") {
        Some(i) => cmd[..i + 4].to_string(),
        None => cmd.split_whitespace().next().unwrap_or("").to_string(),
    }
}

fn own_exe() -> Option<String> {
    std::env::current_exe().ok().map(|p| p.to_string_lossy().into_owned())
}

pub fn status() -> TaskmgrStatus {
    let Some(cmd) = debugger() else {
        return TaskmgrStatus { ours: false, other: None };
    };
    let ours = own_exe().is_some_and(|me| exe_of(&cmd).eq_ignore_ascii_case(&me));
    TaskmgrStatus { ours, other: (!ours).then_some(cmd) }
}

fn write(exe: &str) -> Result<(), String> {
    // straight to Processes when Windows opens us in Task Manager's place
    set_value("Debugger", &format!("\"{exe}\" --tab processes"))
}

fn set_value(name: &str, value: &str) -> Result<(), String> {
    let (k, v, data) = (wide(KEY), wide(name), wide(value));
    let r = unsafe {
        RegSetKeyValueW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(k.as_ptr()),
            PCWSTR(v.as_ptr()),
            REG_SZ.0,
            Some(data.as_ptr() as *const _),
            (data.len() * 2) as u32,
        )
    };
    if r != ERROR_SUCCESS {
        return Err(format!("no se pudo escribir en el Registro ({})", r.0));
    }
    Ok(())
}

fn delete_value(name: &str) -> WIN32_ERROR {
    let (k, v) = (wide(KEY), wide(name));
    unsafe { RegDeleteKeyValueW(HKEY_LOCAL_MACHINE, PCWSTR(k.as_ptr()), PCWSTR(v.as_ptr())) }
}

/// On: this .exe replaces Task Manager. Another tool's value is refused with
/// Err("other") unless `replace`, and then saved to put back later.
/// Off: only undoes our own value, restoring the saved one if any.
pub fn set(on: bool, replace: bool) -> Result<(), String> {
    let exe = own_exe().ok_or("no se encontró la ruta de ResmonX")?;
    let st = status();
    if on {
        if let Some(other) = st.other.filter(|c| !stale_resmonx(c)) {
            if !replace {
                return Err("other".into());
            }
            set_value(PREVIOUS, &other)?;
        }
        return write(&exe);
    }
    if !st.ours {
        return Ok(());
    }
    if let Some(prev) = read(PREVIOUS) {
        set_value("Debugger", &prev)?;
        let _ = delete_value(PREVIOUS);
        return Ok(());
    }
    let r = delete_value("Debugger");
    if r != ERROR_SUCCESS && r != ERROR_FILE_NOT_FOUND {
        return Err(format!("no se pudo borrar el valor del Registro ({})", r.0));
    }
    Ok(())
}

fn system_taskmgr() -> String {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    format!(r"{root}\System32\Taskmgr.exe")
}

/// Windows' own Task Manager, past any IFEO Debugger: Windows skips that value
/// for a process started under a debugger, so start it as one and detach at
/// once. Task Manager wants admin rights, so this runs elevated (helper).
pub fn open_windows() -> Result<(), String> {
    use windows::core::PWSTR;
    use windows::Win32::System::Diagnostics::Debug::{DebugActiveProcessStop, DebugSetProcessKillOnExit};
    use windows::Win32::System::Threading::{
        CreateProcessW, DEBUG_ONLY_THIS_PROCESS, PROCESS_INFORMATION, STARTUPINFOW,
    };
    let exe = system_taskmgr();
    let mut cmd = wide(&format!("\"{exe}\""));
    let exe_w = wide(&exe);
    let si = STARTUPINFOW { cb: std::mem::size_of::<STARTUPINFOW>() as u32, ..Default::default() };
    let mut pi = PROCESS_INFORMATION::default();
    unsafe {
        CreateProcessW(
            PCWSTR(exe_w.as_ptr()),
            Some(PWSTR(cmd.as_mut_ptr())),
            None,
            None,
            false,
            DEBUG_ONLY_THIS_PROCESS,
            None,
            None,
            &si,
            &mut pi,
        )
        .map_err(|e| e.message().to_string())?;
        // detaching (same thread that created it) lets it run on its own
        let _ = DebugSetProcessKillOnExit(false);
        let r = DebugActiveProcessStop(pi.dwProcessId);
        let _ = CloseHandle(pi.hThread);
        let _ = CloseHandle(pi.hProcess);
        r.map_err(|e| e.message().to_string())
    }
}

/// From the unelevated window: with no replacement in place, run it normally
/// (UAC asks as usual); with one, starting it past the Debugger needs the helper.
pub fn open_windows_unelevated() -> Result<(), String> {
    if debugger().is_some() {
        return Err("admin".into());
    }
    crate::commands::shell_run(&system_taskmgr(), false)
}

/// A value left by a resmonx.exe that no longer exists (moved or reinstalled).
fn stale_resmonx(cmd: &str) -> bool {
    let path = exe_of(cmd);
    let p = std::path::Path::new(&path);
    p.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case("resmonx.exe")) && !p.exists()
}

/// Elevated start: if the value points at a resmonx.exe that no longer exists
/// (installed to another folder), point it here so Ctrl+Shift+Esc keeps working.
/// Not in portable mode: a copy on a USB stick must not take over.
pub fn repair() {
    if crate::paths::portable() {
        return;
    }
    let Some(cmd) = debugger() else { return };
    if stale_resmonx(&cmd) {
        let path = exe_of(&cmd);
        // our own stale value: rewriting it keeps any saved ResmonXPrevious
        if let Some(exe) = own_exe() {
            let r = write(&exe);
            crate::debuglog::line(format!("taskmgr replacement pointed at missing {path}; repaired: {r:?}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::exe_of;

    #[test]
    fn exe_paths() {
        assert_eq!(exe_of(r#""C:\A B\resmonx.exe" --tab processes"#), r"C:\A B\resmonx.exe");
        assert_eq!(exe_of(r"C:\Tools\procexp64.exe /e"), r"C:\Tools\procexp64.exe");
    }
}
