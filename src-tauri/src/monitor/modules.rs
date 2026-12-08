// Modules (exe + DLLs) loaded by one process, for the process detail panel.
// On demand, not in the snapshot. Other users' and protected processes need
// the elevated helper; protected ones (antivirus, csrss…) refuse even then.
use serde::Serialize;
use windows::Win32::Foundation::{CloseHandle, ERROR_BAD_LENGTH};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Module32FirstW, Module32NextW, MODULEENTRY32W, TH32CS_SNAPMODULE,
    TH32CS_SNAPMODULE32,
};

#[derive(Serialize)]
pub struct ModuleInfo {
    name: String,
    path: String,
    base: u64,
    size: u32,
    description: String,
    company: String,
}

fn from_wide(buf: &[u16]) -> String {
    let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..n])
}

pub fn modules(pid: u32) -> Result<Vec<ModuleInfo>, String> {
    unsafe {
        // ERROR_BAD_LENGTH: the module list changed mid-snapshot, try again
        let mut snap = None;
        for _ in 0..5 {
            match CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, pid) {
                Ok(h) => {
                    snap = Some(h);
                    break;
                }
                Err(e) if e.code() == ERROR_BAD_LENGTH.to_hresult() => continue,
                Err(e) => return Err(e.message().to_string()),
            }
        }
        let snap = snap.ok_or("la lista de módulos cambió mientras se leía")?;
        let mut out = Vec::new();
        let mut e = MODULEENTRY32W { dwSize: size_of::<MODULEENTRY32W>() as u32, ..Default::default() };
        let mut ok = Module32FirstW(snap, &mut e).is_ok();
        while ok {
            let path = from_wide(&e.szExePath);
            let info = super::procinfo::version_strings(&path);
            out.push(ModuleInfo {
                name: from_wide(&e.szModule),
                path,
                base: e.modBaseAddr as u64,
                size: e.modBaseSize,
                description: info.description,
                company: info.company,
            });
            ok = Module32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
        Ok(out)
    }
}
