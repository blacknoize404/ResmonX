// History section: a log of processes started / ended, connections and
// listening ports opened / closed, sustained high CPU and Windows errors and
// warnings. Fed once per snapshot tick; kept in memory (newest MAX_EVENTS) and
// appended to %LOCALAPPDATA%\ResmonX\history.jsonl, which is rewritten from
// memory when it passes MAX_FILE, so it survives restarts with a size cap.
//
// Processes: with ETW (admin mode) Kernel-Process reports every start / stop,
// short-lived ones included; snapshot diffs fill in when ETW is off and are
// skipped for PIDs ETW already reported.
use super::{etw::ProcEvent, eventlog::EventLogWatch, net::Connection, ProcessSnapshot};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;

const MAX_EVENTS: usize = 10_000;
const MAX_FILE: u64 = 10 * 1024 * 1024;
// sustained high CPU: share of the whole machine, for this long
const HOT_PCT: f32 = 30.0;
const HOT_MS: u64 = 10_000;
// back under this ends the episode (hysteresis, so it doesn't flap)
const COOL_PCT: f32 = 20.0;

/// One history entry. Field meaning by kind:
/// - proc_start: detail = command line, extra = parent PID
/// - proc_end: num = lifetime in seconds (0 unknown), extra = exit code
/// - conn_open / conn_close: detail = remote, extra = "TCP local"
/// - listen_open / listen_close: detail = local, extra = protocol
/// - high_cpu: num = peak %, extra = seconds it lasted when reported
/// - sys: name = provider, detail = message, extra = log, num = event id, level
#[derive(Serialize, Deserialize, Clone)]
pub struct HistoryEvent {
    pub id: u64,
    /// unix milliseconds
    pub ts: u64,
    pub kind: String,
    #[serde(default)]
    pub pid: u32,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub extra: String,
    #[serde(default)]
    pub num: f64,
    #[serde(default)]
    pub level: u8,
}

struct ProcSeen {
    start: u64,
    name: String,
    exe: String,
}

struct Hot {
    since: u64,
    peak: f32,
    reported: bool,
}

pub struct History {
    ring: VecDeque<HistoryEvent>,
    next_id: u64,
    path: Option<PathBuf>,
    file: Option<File>,
    file_bytes: u64,
    /// state of the previous tick; None before the first one (nothing is "new")
    procs: Option<HashMap<u32, ProcSeen>>,
    conns: HashSet<(String, String, u32)>,
    listens: HashSet<(String, String, u32)>,
    hot: HashMap<u32, Hot>,
    /// PIDs ETW reported, so the snapshot diff doesn't repeat them
    etw_started: HashSet<u32>,
    etw_ended: HashSet<u32>,
    /// path and start (unix ms) of processes ETW saw start, for their stop
    /// event: a process that lives less than a tick is never in a snapshot
    etw_images: HashMap<u32, (String, u64)>,
    events: EventLogWatch,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn data_path() -> Option<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("ResmonX");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("history.jsonl"))
}

fn file_name(path: &str) -> String {
    path.rsplit(['\\', '/']).next().unwrap_or(path).to_string()
}

impl History {
    pub fn new() -> Self {
        let path = data_path();
        let mut ring = VecDeque::new();
        if let Some(f) = path.as_ref().and_then(|p| File::open(p).ok()) {
            for line in BufReader::new(f).lines().map_while(Result::ok) {
                if let Ok(e) = serde_json::from_str::<HistoryEvent>(&line) {
                    ring.push_back(e);
                    if ring.len() > MAX_EVENTS {
                        ring.pop_front();
                    }
                }
            }
        }
        let next_id = ring.back().map_or(1, |e| e.id + 1);
        let mut h = Self {
            ring,
            next_id,
            path,
            file: None,
            file_bytes: 0,
            procs: None,
            conns: HashSet::new(),
            listens: HashSet::new(),
            hot: HashMap::new(),
            etw_started: HashSet::new(),
            etw_ended: HashSet::new(),
            etw_images: HashMap::new(),
            events: EventLogWatch::new(),
        };
        h.rewrite();
        h
    }

    /// Writes the file again from memory: trims it to MAX_EVENTS and drops lines
    /// that didn't parse. Appends continue on the new file.
    fn rewrite(&mut self) {
        self.file = None;
        let Some(path) = &self.path else {
            return;
        };
        let mut text = String::new();
        for e in &self.ring {
            if let Ok(line) = serde_json::to_string(e) {
                text.push_str(&line);
                text.push('\n');
            }
        }
        if std::fs::write(path, &text).is_ok() {
            self.file_bytes = text.len() as u64;
            self.file = OpenOptions::new().append(true).open(path).ok();
        }
    }

    fn push(&mut self, mut e: HistoryEvent) {
        e.id = self.next_id;
        self.next_id += 1;
        if let (Some(f), Ok(line)) = (self.file.as_mut(), serde_json::to_string(&e)) {
            if writeln!(f, "{line}").is_ok() {
                self.file_bytes += line.len() as u64 + 1;
            }
        }
        self.ring.push_back(e);
        if self.ring.len() > MAX_EVENTS {
            self.ring.pop_front();
        }
    }

    fn ev(kind: &str, ts: u64, pid: u32, name: String, path: String) -> HistoryEvent {
        HistoryEvent {
            id: 0,
            ts,
            kind: kind.into(),
            pid,
            name,
            path,
            detail: String::new(),
            extra: String::new(),
            num: 0.0,
            level: 0,
        }
    }

    /// Events newer than `after`, oldest first (after = 0: everything kept).
    pub fn since(&self, after: u64) -> Vec<HistoryEvent> {
        let skip = self.ring.partition_point(|e| e.id <= after);
        self.ring.iter().skip(skip).cloned().collect()
    }

    pub fn clear(&mut self) {
        self.ring.clear();
        self.rewrite();
    }

    pub fn observe(&mut self, procs: &[ProcessSnapshot], conns: &[Connection], etw: Vec<ProcEvent>) {
        let now = now_ms();
        let by_pid: HashMap<u32, &ProcessSnapshot> = procs.iter().map(|p| (p.pid, p)).collect();
        let first = self.procs.is_none();

        // ETW process events, in the order they happened
        let (mut etw_started, mut etw_ended) = (HashSet::new(), HashSet::new());
        for e in etw {
            if e.start {
                etw_started.insert(e.pid);
                if self.etw_images.len() > 4096 {
                    self.etw_images.clear();
                }
                self.etw_images.insert(e.pid, (e.image.clone(), e.ts));
                let mut ev = Self::ev("proc_start", e.ts, e.pid, file_name(&e.image), e.image);
                if let Some(p) = by_pid.get(&e.pid) {
                    ev.detail = p.cmdline.clone();
                }
                ev.extra = e.parent.to_string();
                self.push(ev);
            } else {
                etw_ended.insert(e.pid);
                let seen = self.procs.as_ref().and_then(|m| m.get(&e.pid));
                let started = self.etw_images.remove(&e.pid);
                let path = seen
                    .map(|s| s.exe.clone())
                    .filter(|p| !p.is_empty())
                    .or_else(|| started.as_ref().map(|s| s.0.clone()))
                    .unwrap_or_default();
                let name = if e.image.is_empty() { seen.map(|s| s.name.clone()).unwrap_or_default() } else { e.image };
                let mut ev = Self::ev("proc_end", e.ts, e.pid, name, path);
                // lifetime from ETW's own start when it saw one (ms precision), else the snapshot's
                ev.num = match (&started, seen) {
                    (Some((_, t0)), _) => e.ts.saturating_sub(*t0) as f64 / 1000.0,
                    (None, Some(s)) => (e.ts / 1000).saturating_sub(s.start) as f64,
                    _ => 0.0,
                };
                ev.extra = e.exit_code.map(|c| format!("{c:#x}")).unwrap_or_default();
                self.push(ev);
            }
        }

        // snapshot diff for what ETW didn't report (all of it without ETW)
        let cur: HashMap<u32, ProcSeen> = procs
            .iter()
            .map(|p| (p.pid, ProcSeen { start: p.start_time, name: p.name.clone(), exe: p.exe.clone() }))
            .collect();
        if let Some(prev) = &self.procs {
            let mut ended = Vec::new();
            for (pid, old) in prev {
                let gone = cur.get(pid).is_none_or(|c| c.start != old.start);
                if gone && !etw_ended.contains(pid) && !self.etw_ended.contains(pid) {
                    let mut ev = Self::ev("proc_end", now, *pid, old.name.clone(), old.exe.clone());
                    ev.num = (now / 1000).saturating_sub(old.start) as f64;
                    ended.push(ev);
                }
            }
            let mut started = Vec::new();
            for p in procs {
                let new = prev.get(&p.pid).is_none_or(|o| o.start != p.start_time);
                if new && !etw_started.contains(&p.pid) && !self.etw_started.contains(&p.pid) {
                    let mut ev = Self::ev("proc_start", now, p.pid, p.name.clone(), p.exe.clone());
                    ev.detail = p.cmdline.clone();
                    ev.extra = p.parent.to_string();
                    started.push(ev);
                }
            }
            for ev in ended.into_iter().chain(started) {
                self.push(ev);
            }
        }
        self.procs = Some(cur);
        // keep one tick of memory: an ETW event can land just before or after
        // the snapshot that shows the same change
        self.etw_started = etw_started;
        self.etw_ended = etw_ended;

        // connections and listening ports
        let mut conns_now = HashSet::new();
        let mut listens_now = HashSet::new();
        for c in conns {
            if c.protocol == "UDP" || c.state.eq_ignore_ascii_case("listen") {
                listens_now.insert((c.protocol.clone(), c.local.clone(), c.pid));
            } else if c.state.eq_ignore_ascii_case("established") {
                conns_now.insert((format!("{} {}", c.protocol, c.local), c.remote.clone(), c.pid));
            }
        }
        if !first {
            let proc_of = |pid: u32| {
                by_pid.get(&pid).map(|p| (p.name.clone(), p.exe.clone())).unwrap_or_default()
            };
            let mut evs = Vec::new();
            for (kind, now_set, prev_set) in [("conn", &conns_now, &self.conns), ("listen", &listens_now, &self.listens)] {
                for (open, a, b) in [(true, now_set, prev_set), (false, prev_set, now_set)] {
                    for k in a.difference(b) {
                        let (name, path) = proc_of(k.2);
                        let mut ev =
                            Self::ev(&format!("{kind}_{}", if open { "open" } else { "close" }), now, k.2, name, path);
                        ev.detail = k.1.clone();
                        ev.extra = k.0.clone();
                        evs.push(ev);
                    }
                }
            }
            for ev in evs {
                self.push(ev);
            }
        }
        self.conns = conns_now;
        self.listens = listens_now;

        // sustained high CPU, one entry per episode
        let mut hot_evs = Vec::new();
        self.hot.retain(|pid, _| by_pid.contains_key(pid));
        for p in procs {
            if p.cpu >= HOT_PCT {
                let h = self.hot.entry(p.pid).or_insert(Hot { since: now, peak: 0.0, reported: false });
                h.peak = h.peak.max(p.cpu);
                if !h.reported && now - h.since >= HOT_MS {
                    h.reported = true;
                    let mut ev = Self::ev("high_cpu", now, p.pid, p.name.clone(), p.exe.clone());
                    ev.num = (h.peak * 10.0).round() as f64 / 10.0;
                    ev.extra = ((now - h.since) / 1000).to_string();
                    hot_evs.push(ev);
                }
            } else if p.cpu < COOL_PCT {
                self.hot.remove(&p.pid);
            }
        }
        for ev in hot_evs {
            self.push(ev);
        }

        // Windows errors and warnings
        for e in self.events.poll() {
            let (name, path) = by_pid.get(&e.pid).map(|p| (p.name.clone(), p.exe.clone())).unwrap_or_default();
            let mut ev = Self::ev("sys", e.ts, e.pid, e.provider, path);
            ev.detail = e.message;
            ev.extra = format!("{}{}", e.log, if name.is_empty() { String::new() } else { format!(" · {name}") });
            ev.num = e.id as f64;
            ev.level = e.level;
            self.push(ev);
        }

        if self.file_bytes > MAX_FILE {
            self.rewrite();
        }
    }
}
