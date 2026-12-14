// Per-process facts that never change while the process lives (owner) and
// per-executable ones (description and company from the version resource).
// Read once and cached: per (pid, start time) and per exe path, pruned as
// processes exit.
use std::collections::{HashMap, HashSet};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::Security::{
    GetLengthSid, GetTokenInformation, LookupAccountSidW, TokenUser, PSID, SID_NAME_USE,
    TOKEN_QUERY, TOKEN_USER,
};
use windows::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows::Win32::System::Threading::{
    OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};

#[derive(Clone, Default)]
pub struct ExeInfo {
    pub description: String,
    pub company: String,
}

#[derive(Default)]
pub struct Cache {
    users: HashMap<(u32, u64), String>,
    // SID bytes -> account name: a few accounts own hundreds of processes
    accounts: HashMap<Vec<u8>, String>,
    exes: HashMap<String, ExeInfo>,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

impl Cache {
    /// Account that owns the process ("SYSTEM", "LOCAL SERVICE", the user's
    /// name); empty when the token can't be opened (protected, no admin).
    pub fn user(&mut self, pid: u32, start: u64) -> String {
        if let Some(u) = self.users.get(&(pid, start)) {
            return u.clone();
        }
        let name = self.lookup_user(pid).unwrap_or_default();
        self.users.insert((pid, start), name.clone());
        name
    }

    fn lookup_user(&mut self, pid: u32) -> Option<String> {
        unsafe {
            let proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut token = HANDLE::default();
            let opened = OpenProcessToken(proc, TOKEN_QUERY, &mut token);
            let _ = CloseHandle(proc);
            opened.ok()?;
            let mut len = 0u32;
            let _ = GetTokenInformation(token, TokenUser, None, 0, &mut len);
            // u64 backing keeps TOKEN_USER aligned
            let mut buf = vec![0u64; (len as usize).div_ceil(8).max(1)];
            let got = GetTokenInformation(token, TokenUser, Some(buf.as_mut_ptr() as *mut _), len, &mut len);
            let _ = CloseHandle(token);
            got.ok()?;
            let sid: PSID = (*(buf.as_ptr() as *const TOKEN_USER)).User.Sid;
            let sid_bytes =
                std::slice::from_raw_parts(sid.0 as *const u8, GetLengthSid(sid) as usize).to_vec();
            if let Some(n) = self.accounts.get(&sid_bytes) {
                return Some(n.clone());
            }
            let mut name = [0u16; 256];
            let mut domain = [0u16; 256];
            let (mut nl, mut dl) = (name.len() as u32, domain.len() as u32);
            let mut kind = SID_NAME_USE::default();
            LookupAccountSidW(
                PCWSTR::null(),
                sid,
                Some(PWSTR(name.as_mut_ptr())),
                &mut nl,
                Some(PWSTR(domain.as_mut_ptr())),
                &mut dl,
                &mut kind,
            )
            .ok()?;
            let n = String::from_utf16_lossy(&name[..nl as usize]);
            self.accounts.insert(sid_bytes, n.clone());
            Some(n)
        }
    }

    /// FileDescription and CompanyName of an executable.
    pub fn exe(&mut self, path: &str) -> ExeInfo {
        if path.is_empty() {
            return ExeInfo::default();
        }
        if let Some(i) = self.exes.get(path) {
            return i.clone();
        }
        let info = version_strings(path);
        self.exes.insert(path.to_string(), info.clone());
        info
    }

    /// Forget processes that exited (their PIDs get reused).
    pub fn prune(&mut self, live: &HashSet<(u32, u64)>) {
        self.users.retain(|k, _| live.contains(k));
    }
}

pub(crate) fn version_strings(path: &str) -> ExeInfo {
    let v = version_fields(path, &["FileDescription", "CompanyName"]);
    let mut it = v.into_iter();
    ExeInfo { description: it.next().unwrap_or_default(), company: it.next().unwrap_or_default() }
}

/// String fields of an executable's version resource (one per name asked for,
/// "" when missing), in the language of its first translation.
pub(crate) fn version_fields(path: &str, fields: &[&str]) -> Vec<String> {
    let empty = || vec![String::new(); fields.len()];
    let p = wide(path);
    unsafe {
        let size = GetFileVersionInfoSizeW(PCWSTR(p.as_ptr()), None);
        if size == 0 {
            return empty();
        }
        let mut data = vec![0u8; size as usize];
        if GetFileVersionInfoW(PCWSTR(p.as_ptr()), None, size, data.as_mut_ptr() as *mut _).is_err() {
            return empty();
        }
        let query = |sub: &str| -> Option<(*const u8, u32)> {
            let q = wide(sub);
            let mut ptr = std::ptr::null_mut();
            let mut len = 0u32;
            VerQueryValueW(data.as_ptr() as *const _, PCWSTR(q.as_ptr()), &mut ptr, &mut len)
                .as_bool()
                .then_some((ptr as *const u8, len))
        };
        // language + code page of the first translation; US English as a fallback
        let lang = query("\\VarFileInfo\\Translation")
            .filter(|(_, len)| *len >= 4)
            .map(|(ptr, _)| {
                let w = std::slice::from_raw_parts(ptr as *const u16, 2);
                format!("{:04x}{:04x}", w[0], w[1])
            })
            .unwrap_or_else(|| "040904b0".into());
        fields
            .iter()
            .map(|field| {
                query(&format!("\\StringFileInfo\\{lang}\\{field}"))
                    .filter(|(_, len)| *len > 0)
                    .map(|(ptr, len)| {
                        let s = std::slice::from_raw_parts(ptr as *const u16, len as usize);
                        String::from_utf16_lossy(s).trim_end_matches('\0').trim().to_string()
                    })
                    .unwrap_or_default()
            })
            .collect()
    }
}

