// Where ResmonX keeps its files: %LOCALAPPDATA%\ResmonX normally, or a `data`
// folder next to the exe in portable mode (`resmonx.portable` beside the exe,
// or `--portable`), so a copy on a USB stick or in a tools folder leaves
// nothing on the machine. The elevated helper gets the folder as `--data`.
use std::path::PathBuf;
use std::sync::OnceLock;

struct Data {
    dir: PathBuf,
    portable: bool,
}

static DATA: OnceLock<Data> = OnceLock::new();

fn arg_value(args: &[String], key: &str) -> Option<String> {
    let i = args.iter().position(|a| a == key)?;
    args.get(i + 1).cloned()
}

fn compute(args: &[String]) -> Data {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|p| p.to_path_buf()))
        .unwrap_or_default();
    let portable = args.iter().any(|a| a == "--portable") || exe_dir.join("resmonx.portable").exists();
    let dir = match arg_value(args, "--data") {
        // the helper: the window already decided
        Some(d) => PathBuf::from(d),
        None if portable => exe_dir.join("data"),
        None => std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join("ResmonX"),
    };
    Data { dir, portable }
}

/// Decide the data folder once, from the command line and the marker file.
pub fn init(args: &[String]) {
    let _ = DATA.set(compute(args));
}

fn data() -> &'static Data {
    DATA.get_or_init(|| compute(&std::env::args().collect::<Vec<_>>()))
}

/// The data folder, created on first use.
pub fn data_dir() -> PathBuf {
    let dir = data().dir.clone();
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn portable() -> bool {
    data().portable
}
