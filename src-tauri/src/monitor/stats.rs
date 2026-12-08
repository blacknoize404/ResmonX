// Long-range statistics: min / average / max of the headline metrics over the
// last 10 minutes, hour, day or week. Every snapshot tick is one sample; the
// last 10 minutes are kept raw, older data as one bucket per minute (sum, min,
// max, so buckets merge exactly). Finished minutes are appended to
// %LOCALAPPDATA%\ResmonX\stats.jsonl, so the week survives restarts; time the
// app wasn't running simply has no buckets.
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;

/// cpu %, memory %, gpu %, disk read B/s, disk write B/s, net down B/s, net up B/s
pub const METRICS: usize = 7;
pub type Sample = [f64; METRICS];

const MINUTE: u64 = 60_000;
const RAW_KEEP: u64 = 10 * MINUTE;
const KEEP: u64 = 7 * 24 * 60 * MINUTE;
const MAX_MINUTES: usize = (KEEP / MINUTE) as usize;

#[derive(Serialize, Deserialize, Clone)]
struct Bucket {
    /// start, unix ms
    t: u64,
    n: u32,
    s: Sample,
    lo: Sample,
    hi: Sample,
}

impl Bucket {
    fn new(t: u64) -> Self {
        Self { t, n: 0, s: [0.0; METRICS], lo: [f64::MAX; METRICS], hi: [f64::MIN; METRICS] }
    }
    fn merge(&mut self, o: &Bucket) {
        self.n += o.n;
        for i in 0..METRICS {
            self.s[i] += o.s[i];
            self.lo[i] = self.lo[i].min(o.lo[i]);
            self.hi[i] = self.hi[i].max(o.hi[i]);
        }
    }
    fn add(&mut self, v: &Sample) {
        self.n += 1;
        for i in 0..METRICS {
            self.s[i] += v[i];
            self.lo[i] = self.lo[i].min(v[i]);
            self.hi[i] = self.hi[i].max(v[i]);
        }
    }
    fn agg(&self) -> Agg {
        let n = self.n.max(1) as f64;
        Agg { t: self.t, n: self.n, avg: self.s.map(|x| x / n), lo: self.lo, hi: self.hi }
    }
}

/// One point of the series (or the whole range, for the summary).
#[derive(Serialize)]
pub struct Agg {
    t: u64,
    /// samples behind it
    n: u32,
    avg: Sample,
    lo: Sample,
    hi: Sample,
}

#[derive(Serialize)]
pub struct StatsReport {
    /// unix ms; the window is [from, to)
    from: u64,
    to: u64,
    /// width of each point in ms
    step: u64,
    /// None when there's no data in the range
    summary: Option<Agg>,
    /// only points that have data, oldest first
    points: Vec<Agg>,
}

pub struct Stats {
    raw: VecDeque<(u64, Sample)>,
    minutes: VecDeque<Bucket>,
    cur: Option<Bucket>,
    path: Option<PathBuf>,
    /// lines in the file, to know when to compact it
    lines: usize,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn data_path() -> Option<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("ResmonX");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("stats.jsonl"))
}

impl Stats {
    pub fn new() -> Self {
        let path = data_path();
        let cutoff = now_ms().saturating_sub(KEEP);
        let mut minutes = VecDeque::new();
        let mut lines = 0;
        if let Some(f) = path.as_ref().and_then(|p| File::open(p).ok()) {
            for line in BufReader::new(f).lines().map_while(Result::ok) {
                lines += 1;
                if let Ok(b) = serde_json::from_str::<Bucket>(&line) {
                    // in order, newer than the cutoff (a clock change can break order)
                    if b.t >= cutoff && minutes.back().is_none_or(|l: &Bucket| b.t > l.t) {
                        minutes.push_back(b);
                    }
                }
            }
        }
        let mut s = Self { raw: VecDeque::new(), minutes, cur: None, path, lines };
        if s.lines > s.minutes.len() {
            s.rewrite();
        }
        s
    }

    fn rewrite(&mut self) {
        let Some(path) = &self.path else { return };
        let mut out = String::new();
        for b in &self.minutes {
            if let Ok(line) = serde_json::to_string(b) {
                out.push_str(&line);
                out.push('\n');
            }
        }
        if std::fs::write(path, out).is_ok() {
            self.lines = self.minutes.len();
        }
    }

    fn finish(&mut self, b: Bucket) {
        if let (Some(path), Ok(line)) = (&self.path, serde_json::to_string(&b)) {
            if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
                if writeln!(f, "{line}").is_ok() {
                    self.lines += 1;
                }
            }
        }
        self.minutes.push_back(b);
        let cutoff = now_ms().saturating_sub(KEEP);
        while self.minutes.front().is_some_and(|b| b.t < cutoff) || self.minutes.len() > MAX_MINUTES {
            self.minutes.pop_front();
        }
        // compact once a day's worth of stale lines piled up
        if self.lines > self.minutes.len() + 1440 {
            self.rewrite();
        }
    }

    pub fn observe(&mut self, v: Sample) {
        let now = now_ms();
        self.raw.push_back((now, v));
        while self.raw.front().is_some_and(|(t, _)| *t + RAW_KEEP < now) {
            self.raw.pop_front();
        }
        let minute = now / MINUTE * MINUTE;
        if self.cur.as_ref().is_some_and(|c| c.t != minute) {
            let done = self.cur.take().unwrap();
            self.finish(done);
        }
        self.cur.get_or_insert_with(|| Bucket::new(minute)).add(&v);
    }

    /// The last `range_s` seconds, as a summary plus a series of about
    /// 60–170 points (raw samples merged per 5 s up to 10 minutes; minutes
    /// merged per 1, 10 or 60 minutes beyond).
    pub fn report(&self, range_s: u64) -> StatsReport {
        let to = now_ms();
        let range = (range_s.max(60) * 1000).min(KEEP);
        let step = match range {
            r if r <= RAW_KEEP => 5_000,
            r if r <= 60 * MINUTE => MINUTE,
            r if r <= 24 * 60 * MINUTE => 10 * MINUTE,
            _ => 60 * MINUTE,
        };
        let from = (to - range) / step * step;

        let mut points: Vec<Bucket> = Vec::new();
        let mut put = |b: &Bucket| {
            if b.n == 0 || b.t < from {
                return;
            }
            let t = b.t / step * step;
            match points.last_mut() {
                Some(p) if p.t == t => p.merge(b),
                _ => {
                    let mut p = Bucket::new(t);
                    p.merge(b);
                    points.push(p);
                }
            }
        };
        if range <= RAW_KEEP {
            for (t, v) in &self.raw {
                let mut b = Bucket::new(*t);
                b.add(v);
                put(&b);
            }
        } else {
            self.minutes.iter().for_each(&mut put);
            if let Some(c) = &self.cur {
                put(c);
            }
        }

        let summary = points.iter().fold(None::<Bucket>, |acc, p| {
            let mut a = acc.unwrap_or_else(|| Bucket::new(from));
            a.merge(p);
            Some(a)
        });
        StatsReport {
            from,
            to,
            step,
            summary: summary.map(|s| s.agg()),
            points: points.iter().map(Bucket::agg).collect(),
        }
    }

    pub fn clear(&mut self) {
        self.raw.clear();
        self.minutes.clear();
        self.cur = None;
        self.rewrite();
    }
}
