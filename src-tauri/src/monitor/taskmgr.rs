//! Replace Task Manager: an Image File Execution Options `Debugger` value on
//! taskmgr.exe makes Windows run ResmonX instead (Ctrl+Shift+Esc, the taskbar
//! menu, `taskmgr`). Windows appends the taskmgr path and its arguments, which
//! `parse_launch` ignores. Reading needs no rights; writing HKLM goes through
//! the elevated helper. The NSIS uninstaller removes the value (hooks.nsh).

use serde::Serialize;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows::Win32::System::Registry::{
    RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_LOCAL_MACHINE, REG_SZ, RRF_RT_REG_SZ,
    RRF_SUBKEY_WOW6464KEY,
};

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
    let (k, v) = (wide(KEY), wide("Debugger"));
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
    let (k, v, data) = (wide(KEY), wide("Debugger"), wide(&format!("\"{exe}\" --tab processes")));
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

/// On: this .exe replaces Task Manager (overwrites another tool's value).
/// Off: removes the value only if it is ours, so another tool keeps its own.
pub fn set(on: bool) -> Result<(), String> {
    let exe = own_exe().ok_or("no se encontró la ruta de ResmonX")?;
    if on {
        return write(&exe);
    }
    if !status().ours {
        return Ok(());
    }
    let (k, v) = (wide(KEY), wide("Debugger"));
    let r = unsafe { RegDeleteKeyValueW(HKEY_LOCAL_MACHINE, PCWSTR(k.as_ptr()), PCWSTR(v.as_ptr())) };
    if r != ERROR_SUCCESS && r != ERROR_FILE_NOT_FOUND {
        return Err(format!("no se pudo borrar el valor del Registro ({})", r.0));
    }
    Ok(())
}

/// Elevated start: if the value points at a resmonx.exe that no longer exists
/// (installed to another folder), point it here so Ctrl+Shift+Esc keeps working.
/// Not in portable mode: a copy on a USB stick must not take over.
pub fn repair() {
    if crate::paths::portable() {
        return;
    }
    let Some(cmd) = debugger() else { return };
    let path = exe_of(&cmd);
    let is_resmonx = std::path::Path::new(&path)
        .file_name()
        .is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case("resmonx.exe"));
    if is_resmonx && !std::path::Path::new(&path).exists() {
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
