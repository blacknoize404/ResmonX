// Open files per process (what locks a file) and closing those handles, the
// way Process Explorer does it: list every handle in the system, keep the ones
// of the "File" object type that point at a disk file, and resolve their paths
// from a duplicate. Needs the elevated helper to see other users' processes.
use serde::Serialize;
use std::collections::HashMap;
use std::os::windows::ffi::OsStrExt;
use windows::core::PCWSTR;
use windows::Wdk::System::SystemInformation::{NtQuerySystemInformation, SYSTEM_INFORMATION_CLASS};
use windows::Win32::Foundation::{
    CloseHandle, DuplicateHandle, DUPLICATE_CLOSE_SOURCE, DUPLICATE_SAME_ACCESS, HANDLE,
    STATUS_INFO_LENGTH_MISMATCH,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, GetFileType, GetFinalPathNameByHandleW, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_NAME_NORMALIZED, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TYPE_DISK,
    OPEN_EXISTING,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, OpenProcess, PROCESS_DUP_HANDLE,
};

const SYSTEM_EXTENDED_HANDLE_INFORMATION: SYSTEM_INFORMATION_CLASS = SYSTEM_INFORMATION_CLASS(64);

// Access masks of handles whose name query can block forever (synchronous
// named pipes and the like). Skipped on top of the GetFileType check.
const HANGING_ACCESS: [u32; 5] = [0x0012_019f, 0x001a_019f, 0x0012_0189, 0x0010_0000, 0x0016_019f];

#[repr(C)]
#[derive(Clone, Copy)]
struct HandleEntry {
    object: usize,
    pid: usize,
    handle: usize,
    access: u32,
    _backtrace: u16,
    type_index: u16,
    _attributes: u32,
    _reserved: u32,
}

#[derive(Serialize)]
pub struct OpenFile {
    pid: u32,
    path: String,
}

struct Proc(HANDLE);
impl Drop for Proc {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

fn system_handles() -> Vec<HandleEntry> {
    unsafe {
        // u64 backing: the entries hold pointer-sized fields
        let mut buf = vec![0u64; (4 << 20) / 8];
        loop {
            let mut len = 0u32;
            let st = NtQuerySystemInformation(
                SYSTEM_EXTENDED_HANDLE_INFORMATION,
                buf.as_mut_ptr() as *mut _,
                (buf.len() * 8) as u32,
                &mut len,
            );
            if st == STATUS_INFO_LENGTH_MISMATCH {
                let bytes = (len as usize).max(buf.len() * 16) + (1 << 20);
                buf = vec![0u64; bytes / 8];
                continue;
            }
            if st.is_err() {
                return Vec::new();
            }
            break;
        }
        // header: NumberOfHandles, Reserved; then the entries
        let count = *(buf.as_ptr() as *const usize);
        let first = (buf.as_ptr() as *const u8).add(2 * std::mem::size_of::<usize>()) as *const HandleEntry;
        let max = (buf.len() * 8 - 2 * std::mem::size_of::<usize>()) / std::mem::size_of::<HandleEntry>();
        std::slice::from_raw_parts(first, count.min(max)).to_vec()
    }
}

/// Object type index of "File" on this boot: open a file ourselves and look up
/// our own handle's type (the index isn't fixed across Windows versions).
fn file_type_index(handles: &[HandleEntry]) -> Option<u16> {
    let exe = std::env::current_exe().ok()?;
    let w: Vec<u16> = exe.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    unsafe {
        let h = CreateFileW(
            PCWSTR(w.as_ptr()),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            None,
        )
        .ok()?;
        let me = GetCurrentProcessId() as usize;
        // the snapshot was taken before this handle existed: take a fresh one
        let fresh = system_handles();
        let idx = fresh
            .iter()
            .chain(handles.iter())
            .find(|e| e.pid == me && e.handle == h.0 as usize)
            .map(|e| e.type_index);
        let _ = CloseHandle(h);
        idx
    }
}

/// Path of a handle owned by `proc`, or None if it isn't a disk file.
fn path_of(proc: &Proc, e: &HandleEntry) -> Option<String> {
    if HANGING_ACCESS.contains(&e.access) {
        return None;
    }
    unsafe {
        let mut dup = HANDLE::default();
        DuplicateHandle(
            proc.0,
            HANDLE(e.handle as *mut _),
            GetCurrentProcess(),
            &mut dup,
            0,
            false,
            DUPLICATE_SAME_ACCESS,
        )
        .ok()?;
        let dup = Proc(dup);
        if GetFileType(dup.0) != FILE_TYPE_DISK {
            return None;
        }
        let mut buf = vec![0u16; 1024];
        let n = GetFinalPathNameByHandleW(dup.0, &mut buf, FILE_NAME_NORMALIZED) as usize;
        if n == 0 || n >= buf.len() {
            return None;
        }
        let p = String::from_utf16_lossy(&buf[..n]);
        // "\\?\C:\x" -> "C:\x"; "\\?\UNC\srv\x" -> "\\srv\x"
        Some(if let Some(rest) = p.strip_prefix("\\\\?\\UNC\\") {
            format!("\\\\{rest}")
        } else {
            p.strip_prefix("\\\\?\\").unwrap_or(&p).to_string()
        })
    }
}

fn open_proc(pid: u32) -> Option<Proc> {
    unsafe { OpenProcess(PROCESS_DUP_HANDLE, false, pid).ok().map(Proc) }
}

/// Every file open by any process (one row per process and path).
pub fn open_files() -> Vec<OpenFile> {
    let handles = system_handles();
    let Some(file_type) = file_type_index(&handles) else {
        return Vec::new();
    };
    let me = unsafe { GetCurrentProcessId() } as usize;
    let mut procs: HashMap<usize, Option<Proc>> = HashMap::new();
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for e in handles.iter().filter(|e| e.type_index == file_type) {
        // System (4) and Idle (0) can't be duplicated from; skip ourselves too
        if e.pid <= 4 || e.pid == me {
            continue;
        }
        let proc = procs.entry(e.pid).or_insert_with(|| open_proc(e.pid as u32));
        let Some(proc) = proc else { continue };
        if let Some(path) = path_of(proc, e) {
            if seen.insert((e.pid, path.to_lowercase())) {
                out.push(OpenFile { pid: e.pid as u32, path });
            }
        }
    }
    out
}

/// Closes every handle `pid` holds on `path` (case-insensitive). Returns how
/// many were closed. The process may misbehave or crash when it next uses one.
pub fn close_file(pid: u32, path: &str) -> Result<u32, String> {
    let handles = system_handles();
    let file_type = file_type_index(&handles).ok_or("no se pudo leer la tabla de handles")?;
    let proc = open_proc(pid).ok_or("no se pudo abrir el proceso (¿permisos?)")?;
    let want = path.to_lowercase();
    let mut closed = 0;
    for e in handles
        .iter()
        .filter(|e| e.pid == pid as usize && e.type_index == file_type)
    {
        if path_of(&proc, e).is_some_and(|p| p.to_lowercase() == want) {
            unsafe {
                let mut none = HANDLE::default();
                if DuplicateHandle(
                    proc.0,
                    HANDLE(e.handle as *mut _),
                    GetCurrentProcess(),
                    &mut none,
                    0,
                    false,
                    DUPLICATE_CLOSE_SOURCE,
                )
                .is_ok()
                {
                    let _ = CloseHandle(none);
                    closed += 1;
                }
            }
        }
    }
    if closed == 0 {
        Err("el proceso ya no tiene ese archivo abierto".into())
    } else {
        Ok(closed)
    }
}
