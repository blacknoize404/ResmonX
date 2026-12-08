// Per-process thread facts from one NtQuerySystemInformation call (the list
// Task Manager reads): how many threads, and whether every one of them is
// suspended. That catches processes suspended by ResmonX, by other tools and
// by Windows itself (UWP apps in the background).
use std::collections::HashMap;
use windows::Wdk::System::SystemInformation::{NtQuerySystemInformation, SYSTEM_INFORMATION_CLASS};
use windows::Win32::Foundation::STATUS_INFO_LENGTH_MISMATCH;

const SYSTEM_PROCESS_INFORMATION: SYSTEM_INFORMATION_CLASS = SYSTEM_INFORMATION_CLASS(5);

// Layout of SYSTEM_PROCESS_INFORMATION / SYSTEM_THREAD_INFORMATION on x64
// (the only target ResmonX ships). The windows crate only exposes the partial
// winternl.h versions, so the fields are read by offset.
const PROC_THREADS: usize = 0x04; // NumberOfThreads: u32
const PROC_PID: usize = 0x50; // UniqueProcessId: HANDLE
const PROC_SIZE: usize = 0x100; // thread array starts right after
const THREAD_SIZE: usize = 0x50;
const THREAD_STATE: usize = 0x44; // KTHREAD_STATE: u32
const THREAD_WAIT_REASON: usize = 0x48; // KWAIT_REASON: u32
const STATE_WAITING: u32 = 5;
const WAIT_SUSPENDED: u32 = 5;

#[derive(Default, Clone, Copy)]
pub struct ThreadInfo {
    pub count: u32,
    /// every thread is waiting with reason "Suspended"
    pub suspended: bool,
}

fn read_u32(buf: &[u8], at: usize) -> u32 {
    buf.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).unwrap_or(0)
}

fn read_usize(buf: &[u8], at: usize) -> usize {
    buf.get(at..at + 8)
        .map(|b| u64::from_le_bytes(b.try_into().unwrap()) as usize)
        .unwrap_or(0)
}

/// Thread count and suspended state per PID.
pub fn scan() -> HashMap<u32, ThreadInfo> {
    let mut map = HashMap::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let mut needed = 0u32;
        let st = unsafe {
            NtQuerySystemInformation(
                SYSTEM_PROCESS_INFORMATION,
                buf.as_mut_ptr() as *mut _,
                buf.len() as u32,
                &mut needed,
            )
        };
        if st == STATUS_INFO_LENGTH_MISMATCH {
            // processes may start between calls: leave some room
            buf = vec![0u8; needed as usize + (64 << 10)];
            continue;
        }
        if st.is_err() {
            return map;
        }
        break;
    }
    let mut off = 0usize;
    loop {
        let next = read_u32(&buf, off) as usize;
        let count = read_u32(&buf, off + PROC_THREADS);
        let pid = read_usize(&buf, off + PROC_PID) as u32;
        let threads = off + PROC_SIZE;
        let suspended = count > 0
            && (0..count as usize).all(|i| {
                let t = threads + i * THREAD_SIZE;
                read_u32(&buf, t + THREAD_STATE) == STATE_WAITING
                    && read_u32(&buf, t + THREAD_WAIT_REASON) == WAIT_SUSPENDED
            });
        map.insert(pid, ThreadInfo { count, suspended });
        if next == 0 || off + next >= buf.len() {
            break;
        }
        off += next;
    }
    map
}

