// Scheduled tasks that run at sign-in or at boot (logon / boot triggers), for
// the Startup section, through the Task Scheduler COM API. Enabling,
// disabling and deleting go through the same API; most tasks are machine-wide,
// so those changes need the elevated helper.
use windows::core::{Interface, BSTR, PCWSTR};
use windows::Win32::Foundation::VARIANT_BOOL;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::TaskScheduler::{
    IExecAction, IRegisteredTask, ITaskFolder, ITaskService, TaskScheduler, TASK_ACTION_EXEC,
    TASK_ACTION_TYPE, TASK_ENUM_HIDDEN, TASK_TRIGGER_BOOT, TASK_TRIGGER_LOGON, TASK_TRIGGER_TYPE2,
};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Shell::SHLoadIndirectString;

pub struct TaskEntry {
    /// full path, e.g. "\Microsoft\Windows\Foo\Bar"
    pub path: String,
    pub name: String,
    /// folder that holds it, e.g. "\Microsoft\Windows\Foo"
    pub folder: String,
    pub enabled: bool,
    /// "logon" or "boot"
    pub trigger: &'static str,
    /// first exec action: program and arguments ("" for COM-handler tasks)
    pub program: String,
    pub arguments: String,
    pub description: String,
    pub author: String,
}

fn service() -> Result<ITaskService, String> {
    unsafe {
        // the thread may already be in COM: ignore "changed mode"
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let svc: ITaskService =
            CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER).map_err(|e| e.message().to_string())?;
        let none = VARIANT::default();
        svc.Connect(&none, &none, &none, &none).map_err(|e| e.message().to_string())?;
        Ok(svc)
    }
}

// "$(@%SystemRoot%\system32\foo.dll,-604)" and "@foo.dll,-1" point at resources
fn resolve(s: String) -> String {
    let inner = s.strip_prefix("$(").and_then(|x| x.strip_suffix(')')).unwrap_or(&s);
    if !inner.starts_with('@') {
        return s;
    }
    let src: Vec<u16> = inner.encode_utf16().chain(std::iter::once(0)).collect();
    let mut out = [0u16; 1024];
    unsafe {
        if SHLoadIndirectString(PCWSTR(src.as_ptr()), &mut out, None).is_ok() {
            let end = out.iter().position(|&c| c == 0).unwrap_or(0);
            return String::from_utf16_lossy(&out[..end]);
        }
    }
    String::new()
}

/// The task's sign-in / boot trigger, if it has an enabled one.
fn startup_trigger(task: &IRegisteredTask) -> Option<&'static str> {
    unsafe {
        let triggers = task.Definition().ok()?.Triggers().ok()?;
        let mut n = 0;
        triggers.Count(&mut n).ok()?;
        for i in 1..=n {
            let Ok(t) = triggers.get_Item(i) else { continue };
            let mut kind = TASK_TRIGGER_TYPE2::default();
            let mut on = VARIANT_BOOL::default();
            if t.Type(&mut kind).is_err() || t.Enabled(&mut on).is_err() || !on.as_bool() {
                continue;
            }
            if kind == TASK_TRIGGER_LOGON {
                return Some("logon");
            }
            if kind == TASK_TRIGGER_BOOT {
                return Some("boot");
            }
        }
        None
    }
}

fn entry(task: &IRegisteredTask, folder: &str, trigger: &'static str) -> Option<TaskEntry> {
    unsafe {
        let def = task.Definition().ok()?;
        let (mut program, mut arguments) = (String::new(), String::new());
        if let Ok(actions) = def.Actions() {
            let mut n = 0;
            let _ = actions.Count(&mut n);
            for i in 1..=n {
                let Ok(a) = actions.get_Item(i) else { continue };
                let mut kind = TASK_ACTION_TYPE::default();
                if a.Type(&mut kind).is_ok() && kind == TASK_ACTION_EXEC {
                    if let Ok(exec) = a.cast::<IExecAction>() {
                        let mut p = BSTR::new();
                        let mut args = BSTR::new();
                        let _ = exec.Path(&mut p);
                        let _ = exec.Arguments(&mut args);
                        program = p.to_string();
                        arguments = args.to_string();
                    }
                    break;
                }
            }
        }
        let (mut description, mut author) = (BSTR::new(), BSTR::new());
        if let Ok(info) = def.RegistrationInfo() {
            let _ = info.Description(&mut description);
            let _ = info.Author(&mut author);
        }
        Some(TaskEntry {
            path: task.Path().ok()?.to_string(),
            name: task.Name().ok()?.to_string(),
            folder: folder.to_string(),
            enabled: task.Enabled().map(|e| e.as_bool()).unwrap_or(false),
            trigger,
            program: program.trim_matches('"').to_string(),
            arguments,
            description: resolve(description.to_string()),
            author: resolve(author.to_string()),
        })
    }
}

fn walk(folder: &ITaskFolder, out: &mut Vec<TaskEntry>) {
    unsafe {
        let path = folder.Path().map(|p| p.to_string()).unwrap_or_default();
        if let Ok(tasks) = folder.GetTasks(TASK_ENUM_HIDDEN.0) {
            let n = tasks.Count().unwrap_or(0);
            for i in 1..=n {
                let Ok(task) = tasks.get_Item(&VARIANT::from(i)) else { continue };
                if let Some(trigger) = startup_trigger(&task) {
                    if let Some(e) = entry(&task, &path, trigger) {
                        out.push(e);
                    }
                }
            }
        }
        if let Ok(subs) = folder.GetFolders(0) {
            let n = subs.Count().unwrap_or(0);
            for i in 1..=n {
                if let Ok(sub) = subs.get_Item(&VARIANT::from(i)) {
                    walk(&sub, out);
                }
            }
        }
    }
}

/// Every task with an enabled sign-in or boot trigger, across all folders.
/// Tasks the caller isn't allowed to read are skipped.
pub fn list() -> Vec<TaskEntry> {
    let mut out = Vec::new();
    if let Ok(svc) = service() {
        if let Ok(root) = unsafe { svc.GetFolder(&BSTR::from("\\")) } {
            walk(&root, &mut out);
        }
    }
    out
}

fn task(path: &str) -> Result<(ITaskService, IRegisteredTask), String> {
    let svc = service()?;
    let t = unsafe {
        svc.GetFolder(&BSTR::from("\\"))
            .and_then(|root| root.GetTask(&BSTR::from(path)))
            .map_err(|e| e.message().to_string())?
    };
    Ok((svc, t))
}

pub fn set_enabled(path: &str, enabled: bool) -> Result<(), String> {
    let (_svc, t) = task(path)?;
    unsafe { t.SetEnabled(enabled.into()) }.map_err(|e| e.message().to_string())
}

/// Deletes the task from the Task Scheduler (no Recycle Bin for tasks).
pub fn remove(path: &str) -> Result<(), String> {
    let svc = service()?;
    let (folder, name) = path.rsplit_once('\\').ok_or("ruta de tarea no válida")?;
    let folder = if folder.is_empty() { "\\" } else { folder };
    unsafe {
        svc.GetFolder(&BSTR::from(folder))
            .and_then(|f| f.DeleteTask(&BSTR::from(name), 0))
            .map_err(|e| e.message().to_string())
    }
}

