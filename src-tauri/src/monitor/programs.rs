// Installed programs (Programs section): the Uninstall registry keys — machine
// (64 and 32 bit) and current user — like Windows' "Installed apps", with the
// uninstaller and repair commands. Read from the window process: listing needs
// no admin, and an uninstaller asks for its own elevation. Also opens Regedit
// at a given key ("Open in Registry", used by other sections too).
use serde::Serialize;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW, RegSetKeyValueW, HKEY,
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY, REG_SZ, RRF_RT_REG_DWORD,
    RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RRF_NOEXPAND,
};

const UNINSTALL: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
const UNINSTALL32: &str = r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall";

#[derive(Serialize)]
pub struct Program {
    /// "<scope>|<subkey>": what the actions take to find it again
    id: String,
    /// machine, machine32 or user
    scope: &'static str,
    name: String,
    publisher: String,
    version: String,
    /// "YYYY-MM-DD", or "" when the installer didn't record it
    install_date: String,
    /// as the installer declared it (EstimatedSize), in bytes; 0 if unknown
    size: u64,
    location: String,
    uninstall: String,
    /// repair / change command, "" when there is none
    modify: String,
    /// executable whose icon represents it ("" if none)
    icon: String,
    /// full registry key, for "Open in Registry"
    key: String,
    /// Windows component or an update to another product: hidden by default
    system_component: bool,
    update: bool,
    /// false when the uninstaller no longer exists (a leftover entry)
    uninstaller_exists: bool,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

struct Key(HKEY);
impl Drop for Key {
    fn drop(&mut self) {
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}

fn open(hive: HKEY, path: &str) -> Option<Key> {
    let p = wide(path);
    let mut k = HKEY::default();
    (unsafe { RegOpenKeyExW(hive, PCWSTR(p.as_ptr()), None, KEY_READ | KEY_WOW64_64KEY, &mut k) } == ERROR_SUCCESS)
        .then_some(Key(k))
}

fn subkeys(k: &Key) -> Vec<String> {
    let mut out = Vec::new();
    for i in 0.. {
        let mut name = [0u16; 512];
        let mut len = name.len() as u32;
        let r = unsafe { RegEnumKeyExW(k.0, i, Some(PWSTR(name.as_mut_ptr())), &mut len, None, None, None, None) };
        if r != ERROR_SUCCESS {
            break;
        }
        out.push(String::from_utf16_lossy(&name[..len as usize]));
    }
    out
}

fn text(k: &Key, sub: &str, value: &str) -> String {
    let (s, v) = (wide(sub), wide(value));
    let mut buf = vec![0u16; 2048];
    let mut len = (buf.len() * 2) as u32;
    let r = unsafe {
        RegGetValueW(
            k.0,
            PCWSTR(s.as_ptr()),
            PCWSTR(v.as_ptr()),
            RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND,
            None,
            Some(buf.as_mut_ptr() as *mut _),
            Some(&mut len),
        )
    };
    if r != ERROR_SUCCESS {
        return String::new();
    }
    let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    expand(String::from_utf16_lossy(&buf[..n]).trim())
}

fn dword(k: &Key, sub: &str, value: &str) -> Option<u32> {
    let (s, v) = (wide(sub), wide(value));
    let mut out = 0u32;
    let mut len = 4u32;
    let r = unsafe {
        RegGetValueW(k.0, PCWSTR(s.as_ptr()), PCWSTR(v.as_ptr()), RRF_RT_REG_DWORD, None, Some(&mut out as *mut _ as *mut _), Some(&mut len))
    };
    (r == ERROR_SUCCESS).then_some(out)
}

/// %VAR% expansion (DisplayIcon and InstallLocation are often REG_EXPAND_SZ).
fn expand(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(i) = rest.find('%') {
        out.push_str(&rest[..i]);
        let tail = &rest[i + 1..];
        match tail.find('%').and_then(|j| std::env::var(&tail[..j]).ok().map(|v| (j, v))) {
            Some((j, v)) => {
                out.push_str(&v);
                rest = &tail[j + 1..];
            }
            None => {
                out.push('%');
                rest = tail;
            }
        }
    }
    out.push_str(rest);
    out
}

/// The executable a command line or DisplayIcon value points at.
fn exe_of(s: &str) -> String {
    let s = s.trim();
    if let Some(rest) = s.strip_prefix('"') {
        return rest.split('"').next().unwrap_or("").to_string();
    }
    let lower = s.to_ascii_lowercase();
    for ext in [".exe", ".ico", ".dll"] {
        if let Some(i) = lower.find(ext) {
            return s[..i + ext.len()].to_string();
        }
    }
    // "path,index" icons
    s.split(',').next().unwrap_or("").to_string()
}

fn scope_key(scope: &str) -> Option<(HKEY, &'static str, &'static str)> {
    match scope {
        "machine" => Some((HKEY_LOCAL_MACHINE, UNINSTALL, "HKEY_LOCAL_MACHINE")),
        "machine32" => Some((HKEY_LOCAL_MACHINE, UNINSTALL32, "HKEY_LOCAL_MACHINE")),
        "user" => Some((HKEY_CURRENT_USER, UNINSTALL, "HKEY_CURRENT_USER")),
        _ => None,
    }
}

pub fn list() -> Vec<Program> {
    let mut out = Vec::new();
    for scope in ["machine", "machine32", "user"] {
        let Some((hive, path, hive_name)) = scope_key(scope) else { continue };
        let Some(root) = open(hive, path) else { continue };
        for sub in subkeys(&root) {
            let name = text(&root, &sub, "DisplayName");
            if name.is_empty() {
                continue; // not shown by Windows either
            }
            let uninstall = text(&root, &sub, "UninstallString");
            let modify = if dword(&root, &sub, "NoModify") == Some(1) { String::new() } else { text(&root, &sub, "ModifyPath") };
            let date = text(&root, &sub, "InstallDate");
            let install_date = if date.len() == 8 && date.chars().all(|c| c.is_ascii_digit()) {
                format!("{}-{}-{}", &date[..4], &date[4..6], &date[6..])
            } else {
                String::new()
            };
            let icon = {
                let i = exe_of(&text(&root, &sub, "DisplayIcon"));
                if i.is_empty() { exe_of(&uninstall) } else { i }
            };
            let uninstaller = exe_of(&uninstall);
            out.push(Program {
                id: format!("{scope}|{sub}"),
                scope,
                publisher: text(&root, &sub, "Publisher"),
                version: text(&root, &sub, "DisplayVersion"),
                install_date,
                size: dword(&root, &sub, "EstimatedSize").unwrap_or(0) as u64 * 1024,
                location: text(&root, &sub, "InstallLocation").trim_end_matches('\\').to_string(),
                modify,
                // msiexec is always there; other uninstallers may be gone
                uninstaller_exists: uninstaller.is_empty()
                    || uninstaller.to_ascii_lowercase().ends_with("msiexec.exe")
                    || std::path::Path::new(&uninstaller).exists(),
                uninstall,
                icon,
                key: format!("{hive_name}\\{path}\\{sub}"),
                system_component: dword(&root, &sub, "SystemComponent") == Some(1),
                update: !text(&root, &sub, "ParentKeyName").is_empty(),
                name,
            });
        }
    }
    out
}

fn find(id: &str) -> Result<(Key, String), String> {
    let (scope, sub) = id.split_once('|').ok_or("entrada no válida")?;
    let (hive, path, _) = scope_key(scope).ok_or("ámbito no válido")?;
    let root = open(hive, path).ok_or("no se pudo abrir el registro")?;
    Ok((root, sub.to_string()))
}

/// Command that uninstalls a program: Windows Installer products by their
/// product code (`msiexec /x`), the rest by their own UninstallString.
pub fn uninstall_command(id: &str) -> Result<String, String> {
    let (root, sub) = find(id)?;
    if dword(&root, &sub, "WindowsInstaller") == Some(1) && sub.starts_with('{') {
        return Ok(format!("msiexec.exe /x {sub}"));
    }
    let cmd = text(&root, &sub, "UninstallString");
    if cmd.is_empty() {
        return Err("el programa no indica cómo desinstalarse".into());
    }
    Ok(cmd)
}

/// Repair / change command (ModifyPath), when the program has one.
pub fn modify_command(id: &str) -> Result<String, String> {
    let (root, sub) = find(id)?;
    let cmd = text(&root, &sub, "ModifyPath");
    if cmd.is_empty() {
        return Err("el programa no se puede modificar".into());
    }
    Ok(cmd)
}

/// Open Regedit at `key` ("HKEY_LOCAL_MACHINE\…", or the HKLM / HKCU short
/// forms). Regedit opens wherever it was last left (its LastKey value), so set
/// that first, keeping the localized root name ("Equipo", "Computer") the
/// user's Regedit already wrote there; /m opens a new window even if one is
/// running. Regedit asks for its own elevation.
pub fn open_in_regedit(key: &str) -> Result<(), String> {
    let full = key
        .replacen("HKLM\\", "HKEY_LOCAL_MACHINE\\", 1)
        .replacen("HKCU\\", "HKEY_CURRENT_USER\\", 1);
    let applet = r"Software\Microsoft\Windows\CurrentVersion\Applets\Regedit";
    let root_name = open(HKEY_CURRENT_USER, applet)
        .map(|k| text(&k, "", "LastKey"))
        .and_then(|last| last.split('\\').next().map(str::to_string))
        .filter(|first| !first.is_empty() && !first.starts_with("HKEY_"));
    let value = match root_name {
        Some(r) => format!("{r}\\{full}"),
        None => full,
    };
    let (sub, name, data) = (wide(applet), wide("LastKey"), wide(&value));
    let r = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            PCWSTR(sub.as_ptr()),
            PCWSTR(name.as_ptr()),
            REG_SZ.0,
            Some(data.as_ptr() as *const _),
            (data.len() * 2) as u32,
        )
    };
    if r != ERROR_SUCCESS {
        return Err(format!("no se pudo preparar el Editor del Registro ({})", r.0));
    }
    crate::commands::shell_run("regedit.exe /m", false)
}

