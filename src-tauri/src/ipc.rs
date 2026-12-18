// UI/helper split: the window runs unelevated (so ASUS "Target Mode" keeps it
// lit) while an elevated helper does the monitoring over a named pipe.
use crate::monitor::{control, firewall, icons, MonitorState};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::ffi::c_void;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::sync::Mutex;
use std::time::Duration;
use windows::core::{GUID, HRESULT, PCWSTR};
use windows::Win32::Foundation::{
    CloseHandle, LocalFree, ERROR_PIPE_CONNECTED, HANDLE, HLOCAL, INVALID_HANDLE_VALUE,
};
use windows::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows::Win32::Security::{
    GetTokenInformation, TokenElevation, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES,
    TOKEN_ELEVATION, TOKEN_QUERY,
};
use windows::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX};
use windows::Win32::System::Com::{CoCreateGuid, CoInitializeEx, COINIT_APARTMENTTHREADED};
use windows::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, GetNamedPipeClientProcessId,
    GetNamedPipeServerProcessId, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE,
    PIPE_WAIT,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegDeleteValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetProcessId, OpenProcess, OpenProcessToken, WaitForSingleObject, INFINITE,
    PROCESS_SYNCHRONIZE,
};
use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

// Pipe protocol: one request and one response per line (compact JSON).
#[derive(Serialize, Deserialize)]
enum Req {
    Snapshot,
    Kill(u32),
    KillTree(u32),
    Suspend(u32),
    Resume(u32),
    CloseConn {
        pid: u32,
        local: String,
        remote: String,
    },
    BlockProcess {
        pid: u32,
        exe: String,
        label: String,
    },
    BlockIp(String),
    Unblock(u64),
    Icon(String),
    Eject(String),
    OpenFiles,
    CloseFile { pid: u32, path: String },
    GetPriority(u32),
    Service { name: String, action: String },
    SetPriority { pid: u32, class: String },
    GetTuning(u32),
    SetTuning { pid: u32, kind: String, value: String },
    StartupSet { id: String, enabled: bool },
    StartupRemove(String),
    SetTaskmgr { on: bool, replace: bool },
    OpenWindowsTaskmgr,
    Modules(u32),
    Drivers,
    History(u64),
    HistoryClear,
    Stats(u64),
    StatsClear,
    Shutdown,
}

#[derive(Serialize, Deserialize)]
enum Resp {
    Snapshot(Value),
    Action(Result<(), String>),
    Icon(Option<String>),
    Value(Result<Value, String>),
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// True if the current process is elevated (token has elevation).
pub fn is_elevated() -> bool {
    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut ret_len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elevation as *mut _ as *mut c_void),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        );
        let _ = CloseHandle(token);
        ok.is_ok() && elevation.TokenIsElevated != 0
    }
}

/// Random pipe name (cryptographic GUID) so it isn't predictable.
pub fn gen_pipe_name() -> String {
    let guid = unsafe { CoCreateGuid() }.unwrap_or_else(|_| GUID::zeroed());
    let tail: String = guid.data4.iter().map(|b| format!("{b:02x}")).collect();
    format!(
        r"\\.\pipe\resmonx-{:08x}{:04x}{:04x}{tail}",
        guid.data1, guid.data2, guid.data3
    )
}

/// Removes the RUNASADMIN compatibility layer from our own .exe if left over
/// from an old version that self-elevated: it forces elevation and stops Target
/// Mode from lighting the window. Takes effect on the next launch.
pub fn clear_own_runasadmin_layer() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let exe_w = to_wide(&exe.to_string_lossy());
    let subkey = to_wide(r"Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers");
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            Some(0),
            KEY_SET_VALUE,
            &mut hkey,
        )
        .is_ok()
        {
            let _ = RegDeleteValueW(hkey, PCWSTR(exe_w.as_ptr()));
            let _ = RegCloseKey(hkey);
        }
    }
}

pub enum SpawnErr {
    Cancelled,
    Other,
}

/// Relaunches this same .exe as an elevated helper (triggers UAC). Passes the
/// UI PID so it only accepts that client. Returns the helper PID.
pub fn spawn_helper_elevated(pipe: &str, parent_pid: u32) -> Result<u32, SpawnErr> {
    let exe = std::env::current_exe().map_err(|_| SpawnErr::Other)?;
    let exe_w = to_wide(&exe.to_string_lossy());
    let verb_w = to_wide("runas");
    // the helper writes history/stats where the window decided (portable)
    let data = crate::paths::data_dir();
    let params_w = to_wide(&format!(
        "--helper --pipe {pipe} --parent {parent_pid} --data \"{}\"",
        data.to_string_lossy()
    ));
    unsafe {
        // ShellExecuteEx may delegate to COM shell extensions; COM isn't
        // initialized yet at this point. STA is what WebView2 will want later.
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let mut sei = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS,
            lpVerb: PCWSTR(verb_w.as_ptr()),
            lpFile: PCWSTR(exe_w.as_ptr()),
            lpParameters: PCWSTR(params_w.as_ptr()),
            nShow: SW_HIDE.0,
            ..Default::default()
        };
        match ShellExecuteExW(&mut sei) {
            Ok(()) => {
                let pid = GetProcessId(sei.hProcess);
                let _ = CloseHandle(sei.hProcess);
                Ok(pid)
            }
            // 1223 = user cancelled the UAC prompt
            Err(e) if e.code().0 as u32 & 0xFFFF == 1223 => Err(SpawnErr::Cancelled),
            Err(_) => Err(SpawnErr::Other),
        }
    }
}

// ---------------------------------------------------------------------------
// Client (UI process, unelevated)
// ---------------------------------------------------------------------------

pub struct PipeClient {
    conn: Mutex<BufReader<File>>,
}

/// The pipe server must be the helper we launched (not an impostor that
/// squatted the name). GetNamedPipeServerProcessId is reported by the kernel.
fn server_matches(f: &File, expected_pid: u32) -> bool {
    unsafe {
        let h = HANDLE(f.as_raw_handle());
        let mut pid = 0u32;
        GetNamedPipeServerProcessId(h, &mut pid).is_ok() && pid == expected_pid
    }
}

impl PipeClient {
    /// Connects to the helper's pipe, retrying while it starts (~10 s), and
    /// verifies the server is the expected PID (not an impostor).
    pub fn connect(pipe: &str, server_pid: u32) -> Option<PipeClient> {
        for _ in 0..100 {
            if let Ok(f) = OpenOptions::new().read(true).write(true).open(pipe) {
                return server_matches(&f, server_pid).then(|| PipeClient {
                    conn: Mutex::new(BufReader::new(f)),
                });
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        None
    }

    fn call(&self, req: &Req) -> Option<Resp> {
        let mut guard = self.conn.lock().ok()?;
        let mut line = serde_json::to_string(req).ok()?;
        line.push('\n');
        guard.get_mut().write_all(line.as_bytes()).ok()?;
        guard.get_mut().flush().ok()?;
        let mut resp = String::new();
        if guard.read_line(&mut resp).ok()? == 0 {
            return None;
        }
        serde_json::from_str(resp.trim_end()).ok()
    }

    pub fn snapshot(&self) -> Value {
        match self.call(&Req::Snapshot) {
            Some(Resp::Snapshot(v)) => v,
            _ => Value::Null,
        }
    }

    fn action(&self, req: Req) -> Result<(), String> {
        match self.call(&req) {
            Some(Resp::Action(r)) => r,
            _ => Err("sin respuesta del ayudante".into()),
        }
    }

    pub fn kill(&self, pid: u32) -> Result<(), String> {
        self.action(Req::Kill(pid))
    }
    pub fn kill_tree(&self, pid: u32) -> Result<(), String> {
        self.action(Req::KillTree(pid))
    }
    pub fn suspend(&self, pid: u32) -> Result<(), String> {
        self.action(Req::Suspend(pid))
    }
    pub fn resume(&self, pid: u32) -> Result<(), String> {
        self.action(Req::Resume(pid))
    }
    pub fn close_conn(&self, pid: u32, local: String, remote: String) -> Result<(), String> {
        self.action(Req::CloseConn { pid, local, remote })
    }
    pub fn block_process(&self, pid: u32, exe: String, label: String) -> Result<(), String> {
        self.action(Req::BlockProcess { pid, exe, label })
    }
    pub fn block_ip(&self, ip: String) -> Result<(), String> {
        self.action(Req::BlockIp(ip))
    }
    pub fn unblock(&self, id: u64) -> Result<(), String> {
        self.action(Req::Unblock(id))
    }
    pub fn eject(&self, mount: String) -> Result<(), String> {
        self.action(Req::Eject(mount))
    }
    fn value(&self, req: Req) -> Result<Value, String> {
        match self.call(&req) {
            Some(Resp::Value(r)) => r,
            _ => Err("sin respuesta del ayudante".into()),
        }
    }
    pub fn open_files(&self) -> Result<Value, String> {
        self.value(Req::OpenFiles)
    }
    pub fn close_file(&self, pid: u32, path: String) -> Result<Value, String> {
        self.value(Req::CloseFile { pid, path })
    }
    pub fn service(&self, name: String, action: String) -> Result<(), String> {
        self.action(Req::Service { name, action })
    }
    pub fn get_priority(&self, pid: u32) -> Result<Value, String> {
        self.value(Req::GetPriority(pid))
    }
    pub fn set_priority(&self, pid: u32, class: String) -> Result<Value, String> {
        self.value(Req::SetPriority { pid, class })
    }
    pub fn get_tuning(&self, pid: u32) -> Result<Value, String> {
        self.value(Req::GetTuning(pid))
    }
    pub fn set_tuning(&self, pid: u32, kind: String, value: String) -> Result<(), String> {
        self.action(Req::SetTuning { pid, kind, value })
    }
    pub fn modules(&self, pid: u32) -> Result<Value, String> {
        self.value(Req::Modules(pid))
    }
    pub fn drivers(&self) -> Result<Value, String> {
        self.value(Req::Drivers)
    }
    pub fn history(&self, after: u64) -> Result<Value, String> {
        self.value(Req::History(after))
    }
    pub fn history_clear(&self) -> Result<(), String> {
        self.action(Req::HistoryClear)
    }
    pub fn stats(&self, range_s: u64) -> Result<Value, String> {
        self.value(Req::Stats(range_s))
    }
    pub fn stats_clear(&self) -> Result<(), String> {
        self.action(Req::StatsClear)
    }
    pub fn startup_set(&self, id: String, enabled: bool) -> Result<(), String> {
        self.action(Req::StartupSet { id, enabled })
    }
    pub fn startup_remove(&self, id: String) -> Result<(), String> {
        self.action(Req::StartupRemove(id))
    }
    pub fn set_taskmgr(&self, on: bool, replace: bool) -> Result<(), String> {
        self.action(Req::SetTaskmgr { on, replace })
    }
    pub fn open_windows_taskmgr(&self) -> Result<(), String> {
        self.action(Req::OpenWindowsTaskmgr)
    }
    // Ask the helper to exit so the updater can replace the locked .exe.
    pub fn shutdown(&self) -> Result<(), String> {
        self.action(Req::Shutdown)
    }

    pub fn icon(&self, path: String) -> Option<String> {
        match self.call(&Req::Icon(path)) {
            Some(Resp::Icon(v)) => v,
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// Server (helper process, elevated)
// ---------------------------------------------------------------------------

fn handle_req(req: Req, state: &MonitorState) -> Resp {
    match req {
        Req::Snapshot => {
            Resp::Snapshot(serde_json::to_value(state.snapshot()).unwrap_or(Value::Null))
        }
        Req::Kill(pid) => Resp::Action(control::kill_process(pid)),
        Req::KillTree(pid) => Resp::Action(control::kill_process_tree(pid)),
        Req::Suspend(pid) => Resp::Action(control::suspend_process(pid)),
        Req::Resume(pid) => Resp::Action(control::resume_process(pid)),
        Req::CloseConn { pid, local, remote } => {
            Resp::Action(control::close_connection(pid, &local, &remote))
        }
        Req::BlockProcess { pid, exe, label } => {
            Resp::Action(firewall::block_process(pid, &exe, &label))
        }
        Req::BlockIp(ip) => Resp::Action(firewall::block_ip(&ip)),
        Req::Unblock(id) => Resp::Action(firewall::unblock(id)),
        Req::Icon(path) => Resp::Icon(icons::get_icon(path)),
        Req::Eject(mount) => Resp::Action(crate::monitor::eject::eject(&mount)),
        Req::OpenFiles => Resp::Value(
            serde_json::to_value(crate::monitor::handles::open_files()).map_err(|e| e.to_string()),
        ),
        Req::CloseFile { pid, path } => Resp::Value(
            crate::monitor::handles::close_file(pid, &path).map(Value::from),
        ),
        Req::Service { name, action } => Resp::Action(state.service_control(&name, &action)),
        Req::StartupSet { id, enabled } => Resp::Action(crate::monitor::startup::set_enabled(&id, enabled)),
        Req::Modules(pid) => Resp::Value(
            crate::monitor::modules::modules(pid).and_then(|m| serde_json::to_value(m).map_err(|e| e.to_string())),
        ),
        Req::History(after) => {
            Resp::Value(serde_json::to_value(state.history_since(after)).map_err(|e| e.to_string()))
        }
        Req::HistoryClear => {
            state.history_clear();
            Resp::Action(Ok(()))
        }
        Req::Stats(range_s) => Resp::Value(serde_json::to_value(state.stats(range_s)).map_err(|e| e.to_string())),
        Req::StatsClear => {
            state.stats_clear();
            Resp::Action(Ok(()))
        }
        Req::Drivers => Resp::Value(serde_json::to_value(crate::monitor::drivers::list()).map_err(|e| e.to_string())),
        Req::StartupRemove(id) => Resp::Action(crate::monitor::startup::remove(&id)),
        Req::SetTaskmgr { on, replace } => Resp::Action(crate::monitor::taskmgr::set(on, replace)),
        Req::OpenWindowsTaskmgr => Resp::Action(crate::monitor::taskmgr::open_windows()),
        Req::GetPriority(pid) => Resp::Value(control::get_priority(pid).map(Value::from)),
        Req::SetPriority { pid, class } => {
            Resp::Value(control::set_priority(pid, &class).map(Value::from))
        }
        Req::GetTuning(pid) => Resp::Value(
            crate::monitor::tuning::get(pid).and_then(|t| serde_json::to_value(t).map_err(|e| e.to_string())),
        ),
        Req::SetTuning { pid, kind, value } => Resp::Action(crate::monitor::tuning::set(pid, &kind, &value)),
        Req::Shutdown => Resp::Action(Ok(())),
    }
}

fn serve(file: File, state: &MonitorState) {
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break, // client closed (UI closed)
            Ok(_) => {}
        }
        let Ok(req) = serde_json::from_str::<Req>(line.trim_end()) else {
            continue;
        };
        let shutdown = matches!(req, Req::Shutdown);
        let resp = handle_req(req, state);
        let mut out = serde_json::to_string(&resp).unwrap_or_else(|_| "null".into());
        out.push('\n');
        if reader.get_mut().write_all(out.as_bytes()).is_err() {
            break;
        }
        let _ = reader.get_mut().flush();
        // Exit cleanly (return, not process::exit) so Drop stops the ETW session.
        if shutdown {
            return;
        }
    }
}

/// The legitimate client is the UI process, whose PID was passed when launching
/// the helper. GetNamedPipeClientProcessId is kernel-reported; not spoofable.
unsafe fn client_trusted(pipe: HANDLE, parent_pid: u32) -> bool {
    let mut pid = 0u32;
    if GetNamedPipeClientProcessId(pipe, &mut pid).is_err() {
        return false;
    }
    pid == parent_pid
}

/// Creates the pipe with an explicit DACL (interactive users + SYSTEM) so the
/// medium-integrity UI can open it, and FILE_FLAG_FIRST_PIPE_INSTANCE to fail
/// if another process already took the name (squatting).
fn create_pipe(name: &str) -> Option<HANDLE> {
    let name_w = to_wide(name);
    let sddl_w = to_wide("D:P(A;;GA;;;IU)(A;;GA;;;SY)");
    unsafe {
        let mut psd = PSECURITY_DESCRIPTOR::default();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            PCWSTR(sddl_w.as_ptr()),
            SDDL_REVISION_1,
            &mut psd,
            None,
        )
        .is_err()
        {
            return None;
        }
        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: psd.0,
            bInheritHandle: false.into(),
        };
        let h = CreateNamedPipeW(
            PCWSTR(name_w.as_ptr()),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            64 * 1024,
            64 * 1024,
            0,
            Some(&sa),
        );
        let _ = LocalFree(Some(HLOCAL(psd.0)));
        if h == INVALID_HANDLE_VALUE {
            None
        } else {
            Some(h)
        }
    }
}

/// Exits the process if the UI (parent) dies, to avoid becoming an orphan.
fn watch_parent(parent_pid: u32) {
    std::thread::spawn(move || unsafe {
        if let Ok(h) = OpenProcess(PROCESS_SYNCHRONIZE, false, parent_pid) {
            WaitForSingleObject(h, INFINITE);
            let _ = CloseHandle(h);
        }
        std::process::exit(0);
    });
}

/// Helper loop: creates the pipe, serves the trusted client, and exits when the
/// UI closes. Avoids `process::exit` on the normal path so `Drop` runs (clean
/// ETW session shutdown).
pub fn run_server(pipe: &str, parent_pid: u32) {
    watch_parent(parent_pid);
    crate::monitor::taskmgr::repair();
    let state = MonitorState::new();
    loop {
        // If create fails (e.g. name already taken), don't serve: exit.
        let Some(handle) = create_pipe(pipe) else {
            crate::debuglog::line(format!("could not create pipe {pipe}; helper exits"));
            return;
        };
        unsafe {
            // ERROR_PIPE_CONNECTED = the client already connected in the race
            // window; that also counts as a valid connection.
            let connected = match ConnectNamedPipe(handle, None) {
                Ok(()) => true,
                Err(e) => e.code() == HRESULT::from_win32(ERROR_PIPE_CONNECTED.0),
            };
            if !connected {
                let _ = CloseHandle(handle);
                continue;
            }
            if client_trusted(handle, parent_pid) {
                let file = File::from_raw_handle(handle.0 as *mut c_void);
                serve(file, &state); // until the client closes
                crate::debuglog::line("window disconnected; helper exits");
                return; // UI closed -> exit
            }
            // untrusted client: discard and wait for the real one
            crate::debuglog::line("rejected a pipe client that isn't this exe");
            let _ = DisconnectNamedPipe(handle);
            let _ = CloseHandle(handle);
        }
    }
}
