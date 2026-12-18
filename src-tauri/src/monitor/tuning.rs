//! Process tuning beyond the priority class: I/O priority, memory priority and
//! efficiency mode (EcoQoS), for the process menu and the per-program rules.
//! Runs where the other process actions run (the helper, when there is one).

use serde::Serialize;
use std::ffi::c_void;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::Threading::{
    GetProcessInformation, OpenProcess, ProcessMemoryPriority, ProcessPowerThrottling,
    SetPriorityClass, SetProcessInformation, IDLE_PRIORITY_CLASS, MEMORY_PRIORITY_INFORMATION,
    NORMAL_PRIORITY_CLASS, PROCESS_ACCESS_RIGHTS, PROCESS_INFORMATION_CLASS,
    PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
    PROCESS_POWER_THROTTLING_STATE, PROCESS_QUERY_INFORMATION, PROCESS_SET_INFORMATION,
};

// I/O priority has no Win32 API: it is ProcessIoPriority (33) through ntdll.
const PROCESS_IO_PRIORITY: u32 = 33;
#[link(name = "ntdll")]
extern "system" {
    fn NtQueryInformationProcess(h: HANDLE, class: u32, info: *mut c_void, len: u32, ret: *mut u32) -> i32;
    fn NtSetInformationProcess(h: HANDLE, class: u32, info: *const c_void, len: u32) -> i32;
}

// I/O priority hints Windows lets a program set; high and critical are reserved
const IO_LEVELS: [(&str, u32); 3] = [("verylow", 0), ("low", 1), ("normal", 2)];
// MEMORY_PRIORITY_* values, lowest first
const MEM_LEVELS: [(&str, u32); 5] = [("verylow", 1), ("low", 2), ("medium", 3), ("below", 4), ("normal", 5)];

#[derive(Serialize)]
pub struct Tuning {
    /// "verylow" | "low" | "normal" | "high" | "" (unreadable)
    pub io: String,
    /// "verylow" | "low" | "medium" | "below" | "normal" | ""
    pub memory: String,
    /// efficiency mode on (EcoQoS execution-speed throttling)
    pub eco: bool,
}

struct Proc(HANDLE);
impl Drop for Proc {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}
fn open(pid: u32, access: PROCESS_ACCESS_RIGHTS) -> Result<Proc, String> {
    unsafe { OpenProcess(access, false, pid) }
        .map(Proc)
        .map_err(|e| format!("OpenProcess: {}", e.message()))
}

fn get_info<T: Default>(h: HANDLE, class: PROCESS_INFORMATION_CLASS) -> Option<T> {
    let mut v = T::default();
    unsafe { GetProcessInformation(h, class, &mut v as *mut T as *mut c_void, std::mem::size_of::<T>() as u32) }
        .ok()
        .map(|_| v)
}

fn set_info<T>(h: HANDLE, class: PROCESS_INFORMATION_CLASS, v: &T) -> Result<(), String> {
    unsafe { SetProcessInformation(h, class, v as *const T as *const c_void, std::mem::size_of::<T>() as u32) }
        .map_err(|e| e.message().to_string())
}

pub fn get(pid: u32) -> Result<Tuning, String> {
    let p = open(pid, PROCESS_QUERY_INFORMATION)?;
    let mut io = u32::MAX;
    let st = unsafe { NtQueryInformationProcess(p.0, PROCESS_IO_PRIORITY, &mut io as *mut u32 as *mut c_void, 4, std::ptr::null_mut()) };
    let io = match (st, io) {
        (0, 3..=4) => "high".to_string(),
        (0, v) => IO_LEVELS.iter().find(|(_, x)| *x == v).map(|(n, _)| n.to_string()).unwrap_or_default(),
        _ => String::new(),
    };
    let memory = get_info::<MEMORY_PRIORITY_INFORMATION>(p.0, ProcessMemoryPriority)
        .and_then(|m| MEM_LEVELS.iter().find(|(_, x)| *x == m.MemoryPriority.0).map(|(n, _)| n.to_string()))
        .unwrap_or_default();
    let speed = PROCESS_POWER_THROTTLING_EXECUTION_SPEED;
    let eco = get_info::<PROCESS_POWER_THROTTLING_STATE>(p.0, ProcessPowerThrottling)
        .is_some_and(|s| s.ControlMask & speed != 0 && s.StateMask & speed != 0);
    Ok(Tuning { io, memory, eco })
}

/// kind "io" / "memory" take a level name; "eco" takes "on" / "off". Efficiency
/// mode also sets the priority class, as Task Manager does: idle on, normal off.
pub fn set(pid: u32, kind: &str, value: &str) -> Result<(), String> {
    let p = open(pid, PROCESS_SET_INFORMATION)?;
    match kind {
        "io" => {
            let (_, v) = IO_LEVELS.iter().find(|(n, _)| *n == value).ok_or("prioridad de E/S no válida")?;
            let st = unsafe { NtSetInformationProcess(p.0, PROCESS_IO_PRIORITY, v as *const u32 as *const c_void, 4) };
            if st != 0 {
                return Err(format!("Windows no aceptó la prioridad de E/S (0x{st:08X})"));
            }
            Ok(())
        }
        "memory" => {
            let (_, v) = MEM_LEVELS.iter().find(|(n, _)| *n == value).ok_or("prioridad de memoria no válida")?;
            let info = MEMORY_PRIORITY_INFORMATION { MemoryPriority: windows::Win32::System::Threading::MEMORY_PRIORITY(*v) };
            set_info(p.0, ProcessMemoryPriority, &info)
        }
        "eco" => {
            let on = value == "on";
            let speed = PROCESS_POWER_THROTTLING_EXECUTION_SPEED;
            // off hands the decision back to Windows instead of forbidding throttling
            let state = PROCESS_POWER_THROTTLING_STATE {
                Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
                ControlMask: if on { speed } else { 0 },
                StateMask: if on { speed } else { 0 },
            };
            set_info(p.0, ProcessPowerThrottling, &state)?;
            let class = if on { IDLE_PRIORITY_CLASS } else { NORMAL_PRIORITY_CLASS };
            unsafe { SetPriorityClass(p.0, class) }.map_err(|e| e.message().to_string())
        }
        _ => Err(format!("ajuste desconocido: {kind}")),
    }
}
