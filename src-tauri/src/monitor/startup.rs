// Startup manager: what Windows launches at sign-in from the Run registry keys
// and the Startup folders, with the same enabled/disabled switch Task Manager
// uses (the StartupApproved keys, so a change here shows up there too), plus
// scheduled tasks with a sign-in or boot trigger (schedtasks.rs), switched on
// and off in the Task Scheduler itself.
use serde::Serialize;
use windows::core::{Interface, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, FILETIME};
use windows::Win32::Storage::FileSystem::WIN32_FIND_DATAW;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, IPersistFile, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED, STGM_READ,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegDeleteValueW, RegEnumValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW,
    HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_SET_VALUE, KEY_WOW64_64KEY,
    REG_BINARY, REG_EXPAND_SZ, REG_SAM_FLAGS, REG_SZ, REG_VALUE_TYPE,
};
use windows::Win32::System::SystemInformation::GetSystemTimeAsFileTime;
use windows::Win32::UI::Shell::{
    IShellLinkW, SHFileOperationW, SHGetKnownFolderPath, ShellLink, FOF_ALLOWUNDO,
    FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOLDERID_CommonStartup, FOLDERID_Startup,
    FO_DELETE, KF_FLAG_DEFAULT, SHFILEOPSTRUCTW,
};

const RUN: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN32: &str = "SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run";
const APPROVED: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved";

/// Where an entry lives. The machine-wide ones need admin rights to change.
#[derive(Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    RunUser,
    RunMachine,
    RunMachine32,
    FolderUser,
    FolderMachine,
    /// scheduled task; most are machine-wide, so changes go through the helper
    Task,
}

impl Source {
    const ALL: [Source; 6] = [
        Source::RunUser,
        Source::RunMachine,
        Source::RunMachine32,
        Source::FolderUser,
        Source::FolderMachine,
        Source::Task,
    ];

    pub fn machine(self) -> bool {
        !matches!(self, Source::RunUser | Source::FolderUser)
    }

    fn hive(self) -> HKEY {
        if self.machine() {
            HKEY_LOCAL_MACHINE
        } else {
            HKEY_CURRENT_USER
        }
    }

    /// StartupApproved subkey that holds this source's on/off switches.
    fn approved_key(self) -> String {
        let sub = match self {
            Source::RunUser | Source::RunMachine => "Run",
            Source::RunMachine32 => "Run32",
            Source::FolderUser | Source::FolderMachine => "StartupFolder",
            // tasks keep their switch in the Task Scheduler, not here
            Source::Task => "",
        };
        format!("{APPROVED}\\{sub}")
    }

    fn parse(s: &str) -> Option<Source> {
        Source::ALL.into_iter().find(|x| {
            serde_json::to_value(x).ok().and_then(|v| v.as_str().map(|v| v == s)) == Some(true)
        })
    }
}

#[derive(Serialize)]
pub struct StartupItem {
    /// "<source>|<name>": what the actions take to find the entry again
    id: String,
    source: Source,
    /// registry value name, or the shortcut / file name in the folder
    name: String,
    /// full command line as Windows will run it
    command: String,
    /// resolved executable path ("" when it couldn't be worked out)
    target: String,
    /// registry key or folder that holds the entry
    location: String,
    enabled: bool,
    /// when it was disabled (unix seconds), if Windows recorded it
    disabled_at: Option<u64>,
    description: String,
    company: String,
    /// false when the target executable no longer exists (a leftover)
    exists: bool,
    /// tasks only: "logon" (at sign-in) or "boot" (at startup); "" otherwise
    trigger: String,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn from_wide(buf: &[u16]) -> String {
    let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..n])
}

/// Expands %VAR% references (Run values are often REG_EXPAND_SZ).
fn expand(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(i) = rest.find('%') {
        out.push_str(&rest[..i]);
        let tail = &rest[i + 1..];
        match tail.find('%') {
            Some(j) => match std::env::var(&tail[..j]) {
                Ok(v) if j > 0 => {
                    out.push_str(&v);
                    rest = &tail[j + 1..];
                }
                _ => {
                    out.push('%');
                    rest = tail;
                }
            },
            None => {
                out.push('%');
                rest = tail;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Executable path out of a command line: the quoted part, or everything up
/// to the first ".exe" for the unquoted paths with spaces Run keys often hold.
fn exe_of(command: &str) -> String {
    let c = expand(command.trim());
    if let Some(rest) = c.strip_prefix('"') {
        return rest.split('"').next().unwrap_or("").to_string();
    }
    let lower = c.to_lowercase();
    if let Some(i) = lower.find(".exe") {
        return c[..i + 4].to_string();
    }
    c.split_whitespace().next().unwrap_or("").to_string()
}

/// A bare program name ("powershell.exe"), as tasks often give it, resolved
/// against PATH the way Windows will; anything else is returned as is.
fn on_path(program: String) -> String {
    if program.is_empty() || program.contains(['\\', '/']) {
        return program;
    }
    let with_ext = if std::path::Path::new(&program).extension().is_some() {
        program.clone()
    } else {
        format!("{program}.exe")
    };
    std::env::var_os("PATH")
        .and_then(|p| std::env::split_paths(&p).map(|d| d.join(&with_ext)).find(|f| f.is_file()))
        .map(|f| f.to_string_lossy().into_owned())
        .unwrap_or(program)
}

// ---------- registry helpers ----------

struct Key(HKEY);
impl Drop for Key {
    fn drop(&mut self) {
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}

fn open_key(hive: HKEY, path: &str, access: REG_SAM_FLAGS) -> Result<Key, String> {
    let p = wide(path);
    let mut k = HKEY::default();
    let r = unsafe { RegOpenKeyExW(hive, PCWSTR(p.as_ptr()), None, access | KEY_WOW64_64KEY, &mut k) };
    if r == ERROR_SUCCESS {
        Ok(Key(k))
    } else if hive == HKEY_LOCAL_MACHINE && access.0 & KEY_SET_VALUE.0 != 0 {
        Err("hace falta el modo administrador para cambiar las entradas de todos los usuarios".into())
    } else {
        Err(format!("no se pudo abrir la clave ({})", r.0))
    }
}

/// (name, type, raw bytes) of every value in a key.
fn values(k: &Key) -> Vec<(String, REG_VALUE_TYPE, Vec<u8>)> {
    let mut out = Vec::new();
    let mut i = 0;
    loop {
        let mut name = vec![0u16; 16384];
        let mut name_len = name.len() as u32;
        let mut ty = 0u32;
        let mut data = vec![0u8; 8192];
        let mut data_len = data.len() as u32;
        let r = unsafe {
            RegEnumValueW(
                k.0,
                i,
                Some(PWSTR(name.as_mut_ptr())),
                &mut name_len,
                None,
                Some(&mut ty),
                Some(data.as_mut_ptr()),
                Some(&mut data_len),
            )
        };
        i += 1;
        if r != ERROR_SUCCESS {
            // ERROR_MORE_DATA on an oversized value: skip it, keep going
            if r.0 == 234 {
                continue;
            }
            break;
        }
        data.truncate(data_len as usize);
        out.push((String::from_utf16_lossy(&name[..name_len as usize]), REG_VALUE_TYPE(ty), data));
    }
    out
}

fn reg_string(data: &[u8]) -> String {
    let w: Vec<u16> = data.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    from_wide(&w)
}

/// (enabled, disabled_at) from a StartupApproved value. No value = enabled.
/// Byte 0 is even when enabled (02/06) and odd when disabled (03/07); bytes
/// 4..12 are the FILETIME of when it was turned off.
fn approval(source: Source, name: &str) -> (bool, Option<u64>) {
    let Ok(k) = open_key(source.hive(), &source.approved_key(), KEY_READ) else {
        return (true, None);
    };
    let n = wide(name);
    let mut data = [0u8; 12];
    let mut len = data.len() as u32;
    let r = unsafe {
        RegQueryValueExW(k.0, PCWSTR(n.as_ptr()), None, None, Some(data.as_mut_ptr()), Some(&mut len))
    };
    if r != ERROR_SUCCESS || len < 1 {
        return (true, None);
    }
    let enabled = data[0] & 1 == 0;
    let ft = if len >= 12 { u64::from_le_bytes(data[4..12].try_into().unwrap()) } else { 0 };
    // FILETIME: 100 ns ticks since 1601
    let at = (!enabled && ft > 0).then(|| (ft / 10_000_000).saturating_sub(11_644_473_600));
    (enabled, at)
}

// ---------- shortcuts ----------

fn known_folder(id: &windows::core::GUID) -> Option<String> {
    unsafe {
        let p = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const _));
        s
    }
}

/// (target, arguments) of a .lnk shortcut.
fn resolve_lnk(path: &str) -> Option<(String, String)> {
    unsafe {
        // the calling thread may already be in COM: ignore "changed mode"
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let file: IPersistFile = link.cast().ok()?;
        file.Load(&HSTRING::from(path), STGM_READ).ok()?;
        let mut target = [0u16; 1024];
        let mut fd = WIN32_FIND_DATAW::default();
        link.GetPath(&mut target, &mut fd, 0).ok()?;
        let mut args = [0u16; 2048];
        let _ = link.GetArguments(&mut args);
        Some((from_wide(&target), from_wide(&args)))
    }
}

fn folder_of(source: Source) -> Option<String> {
    match source {
        Source::FolderUser => known_folder(&FOLDERID_Startup),
        Source::FolderMachine => known_folder(&FOLDERID_CommonStartup),
        _ => None,
    }
}

// ---------- list ----------

fn hive_name(source: Source) -> &'static str {
    if source.machine() {
        "HKLM"
    } else {
        "HKCU"
    }
}

pub fn list() -> Vec<StartupItem> {
    let mut out = Vec::new();
    let mut push = |source: Source, name: String, command: String, target: String, location: String| {
        let (enabled, disabled_at) = approval(source, &name);
        let exists = !target.is_empty() && std::path::Path::new(&target).exists();
        let info = if exists { super::procinfo::version_strings(&target) } else { Default::default() };
        out.push(StartupItem {
            id: format!("{}|{name}", serde_json::to_value(source).unwrap().as_str().unwrap()),
            source,
            name,
            command,
            target,
            location,
            enabled,
            disabled_at,
            description: info.description,
            company: info.company,
            exists,
            trigger: String::new(),
        });
    };

    for (source, path) in [
        (Source::RunUser, RUN),
        (Source::RunMachine, RUN),
        (Source::RunMachine32, RUN32),
    ] {
        let Ok(k) = open_key(source.hive(), path, KEY_READ) else { continue };
        for (name, ty, data) in values(&k) {
            if name.is_empty() || !(ty == REG_SZ || ty == REG_EXPAND_SZ) {
                continue;
            }
            let command = reg_string(&data);
            let target = exe_of(&command);
            push(source, name, command, target, format!("{}\\{path}", hive_name(source)));
        }
    }

    for source in [Source::FolderUser, Source::FolderMachine] {
        let Some(dir) = folder_of(source) else { continue };
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            // desktop.ini is the folder's own metadata
            if name.eq_ignore_ascii_case("desktop.ini") || e.path().is_dir() {
                continue;
            }
            let full = e.path().to_string_lossy().into_owned();
            let (target, command) = if name.to_lowercase().ends_with(".lnk") {
                match resolve_lnk(&full) {
                    Some((t, a)) if a.is_empty() => (t.clone(), format!("\"{t}\"")),
                    Some((t, a)) => (t.clone(), format!("\"{t}\" {a}")),
                    None => (String::new(), full.clone()),
                }
            } else {
                (full.clone(), format!("\"{full}\""))
            };
            push(source, name, command, target, dir.clone());
        }
    }

    for t in super::schedtasks::list() {
        let target = on_path(expand(&t.program));
        // COM-handler tasks have no program to check
        let exists = target.is_empty() || std::path::Path::new(&target).exists();
        let info = if !target.is_empty() && exists {
            super::procinfo::version_strings(&target)
        } else {
            Default::default()
        };
        let command = match (t.program.is_empty(), t.arguments.is_empty()) {
            (true, _) => String::new(),
            (false, true) => format!("\"{}\"", t.program),
            (false, false) => format!("\"{}\" {}", t.program, t.arguments),
        };
        out.push(StartupItem {
            id: format!("task|{}", t.path),
            source: Source::Task,
            name: t.name,
            command,
            target,
            location: t.folder,
            enabled: t.enabled,
            disabled_at: None,
            description: if info.description.is_empty() { t.description } else { info.description },
            company: if info.company.is_empty() { t.author } else { info.company },
            exists,
            trigger: t.trigger.to_string(),
        });
    }
    out
}

// ---------- actions ----------

fn parse_id(id: &str) -> Result<(Source, &str), String> {
    let (s, name) = id.split_once('|').ok_or("entrada no válida")?;
    Ok((Source::parse(s).ok_or("origen no válido")?, name))
}

/// True when the action on this entry needs the elevated helper.
pub fn needs_admin(id: &str) -> bool {
    parse_id(id).is_ok_and(|(s, _)| s.machine())
}

pub fn set_enabled(id: &str, enabled: bool) -> Result<(), String> {
    let (source, name) = parse_id(id)?;
    if source == Source::Task {
        return super::schedtasks::set_enabled(name, enabled);
    }
    let k = open_key(source.hive(), &source.approved_key(), KEY_SET_VALUE);
    // the StartupApproved subkey may not exist yet on a fresh profile
    let k = match k {
        Ok(k) => k,
        Err(e) => {
            let p = wide(&source.approved_key());
            let mut h = HKEY::default();
            let r = unsafe {
                windows::Win32::System::Registry::RegCreateKeyExW(
                    source.hive(),
                    PCWSTR(p.as_ptr()),
                    None,
                    PCWSTR::null(),
                    windows::Win32::System::Registry::REG_OPTION_NON_VOLATILE,
                    KEY_SET_VALUE | KEY_WOW64_64KEY,
                    None,
                    &mut h,
                    None,
                )
            };
            if r != ERROR_SUCCESS {
                return Err(e);
            }
            Key(h)
        }
    };
    let mut data = [0u8; 12];
    if enabled {
        data[0] = 0x02;
    } else {
        data[0] = 0x03;
        let ft: FILETIME = unsafe { GetSystemTimeAsFileTime() };
        let v = ((ft.dwHighDateTime as u64) << 32) | ft.dwLowDateTime as u64;
        data[4..12].copy_from_slice(&v.to_le_bytes());
    }
    let n = wide(name);
    let r = unsafe { RegSetValueExW(k.0, PCWSTR(n.as_ptr()), None, REG_BINARY, Some(&data)) };
    if r == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(format!("no se pudo guardar el cambio ({})", r.0))
    }
}

/// Removes the entry: the registry value, or the file in the Startup folder
/// (sent to the Recycle Bin). Its StartupApproved switch goes too.
pub fn remove(id: &str) -> Result<(), String> {
    let (source, name) = parse_id(id)?;
    if source == Source::Task {
        return super::schedtasks::remove(name);
    }
    let n = wide(name);
    match source {
        Source::RunUser | Source::RunMachine | Source::RunMachine32 => {
            let path = if source == Source::RunMachine32 { RUN32 } else { RUN };
            let k = open_key(source.hive(), path, KEY_SET_VALUE)?;
            let r = unsafe { RegDeleteValueW(k.0, PCWSTR(n.as_ptr())) };
            if r != ERROR_SUCCESS && r != ERROR_FILE_NOT_FOUND {
                return Err(format!("no se pudo eliminar la entrada ({})", r.0));
            }
        }
        // handled at the top: tasks live in the Task Scheduler
        Source::Task => {}
        Source::FolderUser | Source::FolderMachine => {
            let dir = folder_of(source).ok_or("no se encontró la carpeta Inicio")?;
            let full = std::path::Path::new(&dir).join(name);
            if !full.exists() {
                return Err("el archivo ya no está en la carpeta Inicio".into());
            }
            // double-NUL terminated list of one path
            let mut from: Vec<u16> = full.to_string_lossy().encode_utf16().collect();
            from.extend([0, 0]);
            let mut op = SHFILEOPSTRUCTW {
                wFunc: FO_DELETE,
                pFrom: PCWSTR(from.as_ptr()),
                fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI).0 as u16,
                ..Default::default()
            };
            let r = unsafe { SHFileOperationW(&mut op) };
            if r != 0 || op.fAnyOperationsAborted.as_bool() {
                return Err(if source.machine() {
                    "hace falta el modo administrador para quitar accesos de todos los usuarios".into()
                } else {
                    format!("no se pudo mover a la Papelera ({r})")
                });
            }
        }
    }
    if let Ok(k) = open_key(source.hive(), &source.approved_key(), KEY_SET_VALUE) {
        unsafe {
            let _ = RegDeleteValueW(k.0, PCWSTR(n.as_ptr()));
        }
    }
    Ok(())
}
