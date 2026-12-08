// Errors and warnings from the System and Application event logs, for the
// History section. Each poll asks for the records newer than the last one seen
// (EvtQuery with an XPath on EventRecordID); it starts at "now", so the backlog
// already in the logs is not imported.
use std::collections::HashMap;
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::System::EventLog::{
    EvtClose, EvtCreateRenderContext, EvtFormatMessage, EvtFormatMessageEvent, EvtNext, EvtOpenPublisherMetadata,
    EvtQuery, EvtQueryChannelPath, EvtQueryForwardDirection, EvtQueryReverseDirection, EvtRender,
    EvtRenderContextSystem, EvtRenderEventValues, EvtSystemEventID, EvtSystemEventRecordId, EvtSystemLevel,
    EvtSystemProcessID, EvtSystemProviderName, EvtSystemTimeCreated, EVT_HANDLE, EVT_VARIANT,
};

pub struct SysEvent {
    pub log: &'static str,
    /// 1 critical, 2 error, 3 warning
    pub level: u8,
    pub provider: String,
    pub id: u32,
    pub pid: u32,
    pub message: String,
    /// unix milliseconds
    pub ts: u64,
}

const CHANNELS: [&str; 2] = ["System", "Application"];
// a flood (a crashing service logging in a loop) must not stall a tick
const MAX_PER_POLL: usize = 100;
const MAX_MESSAGE: usize = 600;

struct Handle(EVT_HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            let _ = EvtClose(self.0);
        }
    }
}
// event log handles may be used from any thread
unsafe impl Send for Handle {}

pub struct EventLogWatch {
    ctx: Option<Handle>,
    /// last record id seen per channel; None until the starting point is known
    last: [Option<u64>; 2],
    publishers: HashMap<String, Option<Handle>>,
}

/// System properties of one event, as rendered by the system context.
struct Props {
    provider: String,
    id: u32,
    level: u8,
    record: u64,
    pid: u32,
    ts: u64,
}

fn render(ctx: &Handle, ev: EVT_HANDLE) -> Option<Props> {
    unsafe {
        let mut used = 0u32;
        let mut count = 0u32;
        let _ = EvtRender(Some(ctx.0), ev, EvtRenderEventValues.0, 0, None, &mut used, &mut count);
        if used == 0 {
            return None;
        }
        let mut buf = vec![0u64; (used as usize).div_ceil(8)];
        EvtRender(
            Some(ctx.0),
            ev,
            EvtRenderEventValues.0,
            used,
            Some(buf.as_mut_ptr() as *mut _),
            &mut used,
            &mut count,
        )
        .ok()?;
        let vals = std::slice::from_raw_parts(buf.as_ptr() as *const EVT_VARIANT, count as usize);
        let at = |i: i32| vals.get(i as usize);
        let provider = at(EvtSystemProviderName.0)
            .filter(|v| !v.Anonymous.StringVal.is_null())
            .map(|v| v.Anonymous.StringVal.to_string().unwrap_or_default())
            .unwrap_or_default();
        let ft = at(EvtSystemTimeCreated.0).map_or(0, |v| v.Anonymous.FileTimeVal);
        Some(Props {
            provider,
            id: at(EvtSystemEventID.0).map_or(0, |v| v.Anonymous.UInt16Val as u32),
            level: at(EvtSystemLevel.0).map_or(0, |v| v.Anonymous.ByteVal),
            record: at(EvtSystemEventRecordId.0).map_or(0, |v| v.Anonymous.UInt64Val),
            pid: at(EvtSystemProcessID.0).map_or(0, |v| v.Anonymous.UInt32Val),
            ts: (ft / 10_000).saturating_sub(11_644_473_600_000),
        })
    }
}

/// Every event of `channel` matching `xpath`, oldest first (reverse: newest first).
fn query(channel: &str, xpath: &str, reverse: bool, max: usize) -> Vec<Handle> {
    let mut out = Vec::new();
    unsafe {
        let dir = if reverse { EvtQueryReverseDirection } else { EvtQueryForwardDirection };
        let Ok(rs) = EvtQuery(None, &HSTRING::from(channel), &HSTRING::from(xpath), EvtQueryChannelPath.0 | dir.0)
        else {
            return out;
        };
        let rs = Handle(rs);
        let mut batch = [0isize; 32];
        while out.len() < max {
            let mut got = 0u32;
            if EvtNext(rs.0, &mut batch, 0, 0, &mut got).is_err() || got == 0 {
                break;
            }
            out.extend(batch[..got as usize].iter().map(|&h| Handle(EVT_HANDLE(h))));
        }
    }
    out.truncate(max);
    out
}

fn one_line(s: &str) -> String {
    let mut out = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if out.len() > MAX_MESSAGE {
        let mut cut = MAX_MESSAGE;
        while !out.is_char_boundary(cut) {
            cut -= 1;
        }
        out.truncate(cut);
        out.push('…');
    }
    out
}

impl EventLogWatch {
    pub fn new() -> Self {
        let ctx = unsafe { EvtCreateRenderContext(None, EvtRenderContextSystem.0) }.ok().map(Handle);
        let mut w = Self { ctx, last: [None, None], publishers: HashMap::new() };
        for i in 0..CHANNELS.len() {
            w.last[i] = w.newest(CHANNELS[i]);
        }
        w
    }

    fn newest(&self, channel: &str) -> Option<u64> {
        let ctx = self.ctx.as_ref()?;
        let ev = query(channel, "*", true, 1).into_iter().next();
        // an empty log starts at 0
        Some(ev.and_then(|e| render(ctx, e.0)).map_or(0, |p| p.record))
    }

    fn message(&mut self, provider: &str, ev: EVT_HANDLE) -> String {
        let meta = self
            .publishers
            .entry(provider.to_string())
            .or_insert_with(|| {
                unsafe { EvtOpenPublisherMetadata(None, &HSTRING::from(provider), PCWSTR::null(), 0, 0) }
                    .ok()
                    .map(Handle)
            });
        let Some(meta) = meta else {
            return String::new();
        };
        unsafe {
            let mut used = 0u32;
            let _ = EvtFormatMessage(Some(meta.0), Some(ev), 0, None, EvtFormatMessageEvent.0, None, &mut used);
            if used == 0 {
                return String::new();
            }
            let mut buf = vec![0u16; used as usize];
            if EvtFormatMessage(Some(meta.0), Some(ev), 0, None, EvtFormatMessageEvent.0, Some(&mut buf), &mut used)
                .is_err()
            {
                return String::new();
            }
            let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            one_line(&String::from_utf16_lossy(&buf[..n]))
        }
    }

    /// Critical, error and warning events logged since the last poll.
    pub fn poll(&mut self) -> Vec<SysEvent> {
        let mut out = Vec::new();
        for (i, channel) in CHANNELS.iter().enumerate() {
            let Some(last) = self.last[i] else {
                self.last[i] = self.newest(channel);
                continue;
            };
            let xpath = format!("*[System[(Level=1 or Level=2 or Level=3) and EventRecordID > {last}]]");
            for ev in query(channel, &xpath, false, MAX_PER_POLL) {
                let Some(p) = self.ctx.as_ref().and_then(|ctx| render(ctx, ev.0)) else {
                    continue;
                };
                self.last[i] = Some(self.last[i].unwrap_or(0).max(p.record));
                let message = self.message(&p.provider, ev.0);
                out.push(SysEvent {
                    log: channel,
                    level: p.level,
                    provider: p.provider,
                    id: p.id,
                    pid: p.pid,
                    message,
                    ts: p.ts,
                });
            }
        }
        out
    }
}
