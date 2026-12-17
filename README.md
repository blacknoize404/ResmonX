# ResmonX

A modern resource monitor for Windows — a lightweight alternative to Resource Monitor (`resmon`) and Task Manager, built with Tauri and Rust.

ResmonX polls the system every 1.5 s (adjustable in Options) and renders live CPU, memory, disk, network, GPU and battery metrics with rolling-history sparklines, severity-colored readings, and sortable per-process and per-service tables.

**Website:** https://zierchz.github.io/ResmonX/ — [download the latest installer](https://github.com/Zierchz/ResmonX/releases/latest/download/ResmonX-Setup.exe) (Windows 10/11).

## Features

Fourteen sections plus Options, each backed by a single snapshot pulled from the Rust backend. Most sections use a two-column layout: sticky summary cards on the left, detailed tables and grids on the right.

- **Overview** — Summary cards for every resource plus a Task Manager–style process list (CPU, RAM, disk, network, threads) and a service list.
- **CPU** — Global usage and *effective* frequency (measured via PDH, not just the base clock), the logical cores as load-colored bars or as mini history graphs, top processes by CPU, and the Windows service list with state badges.
- **Memory** — Physical composition bar (in use / modified / standby / free), committed charge vs. limit, cache, hard faults/sec, and processes by working set / virtual size, plus a **Kernel memory** card (non-paged pool with its graph — one that keeps growing points at a driver leak — paged pool and total handles).
- **Disk** — Aggregate read/write throughput and four subtabs:
  - **Storage** — one block per physical disk with its model, type (NVMe SSD / SSD / HDD), bus and size; activity and transfer graphs; and the partitions that belong to it (EFI, Microsoft reserved, recovery, data), drawn as a proportional strip and listed with drive letter, file system, size and free space. USB drives and SD cards get an **Eject** button (safe removal, like the Windows tray icon).
  - **In use** — every open file and the app holding it. **Release file** closes just that handle inside the app; **Close app** ends it. Use it when Windows refuses to delete or move a file.
  - **By file** — per-file read/write activity (ETW).
  - **Processes** — top processes by disk I/O.
- **Network** — Summary throughput and connections, per-interface RX/TX, per-process network activity (ETW, listing every process so rows don't come and go between refreshes), active TCP connections, listening ports, and the active block rules. Process rows show the app's icon.
- **Processes** — Sortable, filterable table of every process: description, user, threads, CPU %, RAM, virtual size, disk read/write per second, plus company, start time, path and command line from the **Columns** picker (your choice is remembered). The filter also matches description and user. Right-click for actions (see below). See [Process list and tree](#process-list-and-tree).
- **Services** — Every Windows service with its state, start type and description. Start, stop and restart a service, or change its start type (automatic, delayed, manual, disabled).
- **Startup** — The programs that run at sign-in, from the registry Run keys, the Startup folders and scheduled tasks with a sign-in or boot trigger (Windows' own `\Microsoft\` tasks behind a **Windows tasks** switch). Enable or disable each one the way Task Manager does (`StartupApproved`; tasks are switched in Task Scheduler itself), open its location, or remove it (Startup folder shortcuts go to the Recycle Bin; a removed task is deleted). Entries whose program is gone are flagged; machine-wide entries need admin mode.
- **Programs** — The installed programs, from the Uninstall registry keys (all users, 32-bit and this user): publisher, version, install date, size, and leftovers whose uninstaller is gone. **Uninstall** runs the program's own uninstaller (Windows Installer products through `msiexec /x`), **Repair or change** its modify command; Windows components and updates sit behind a switch. **Open in Registry** — here and in the Services, Drivers and Startup menus — opens Regedit at the entry's key.
- **Drivers** — Every kernel driver with its state, start type, file, description and company, which ones are loaded in memory and which point to a missing file; start, stop or change the start type (drivers Windows needs to boot stay locked). A **Devices** view shows the hardware as a tree by class, like Device Manager, with problem devices marked.
- **History** — A log of processes started and ended (lifetime, exit code), TCP connections and listening ports opened and closed, sustained high CPU (over 30 % of the machine for 10 s), and Windows errors and warnings from the System and Application logs. With admin mode, ETW catches even processes that live a few milliseconds; without it, processes are found by comparing refreshes. Kept on disk (`%LOCALAPPDATA%ResmonXhistory.jsonl`, capped at 10 MB), filterable by category and text, and clearable.
- **Statistics** — Minimum, average and maximum of CPU, memory, GPU, disk read/write and network down/up over the last 10 minutes, hour, day or week, each drawn as a min–max band with the average on top; hover for any point's values. Data is kept for 7 days in `%LOCALAPPDATA%ResmonXstats.jsonl`; time ResmonX wasn't running stays blank.
- **GPU** — Every adapter, integrated graphics included: usage by engine, dedicated and shared memory, and the processes using it, for any vendor. On NVIDIA cards it adds core/memory clocks, temperature, power draw and performance state (P-state).
- **Battery** — Charge level and state, power draw with a sparkline, estimated time remaining, health (full-charge vs. design capacity), capacity, voltage and Windows battery saver. *(Desktops without a battery show a notice.)*
- **System** — A hardware spec sheet: computer and motherboard model, BIOS, Windows version and uptime; processor (socket, cores, base clock, caches); memory slots and every RAM module (size, type, speed, manufacturer, part number); graphics adapters with driver version; disks; and network adapters. **Copy specs** puts it all on the clipboard as plain text, and **Save PDF** / **Save image** export it as a branded spec sheet: white paper in the app's colors and type, the logo and name in a header band, the logo's ECG line as a watermark. The PDF is printed by WebView2 itself, so its text stays selectable.

### Process list and tree

The process tables in Overview and Processes switch between a flat **list** and a **tree** where each process hangs under the one that started it. In the tree, a parent row shows the **total of its branch** (RAM, CPU, disk, threads…), with a badge counting how many processes it adds up, so a browser's twenty helper processes read as one number.

Sorting by name splits the table into **Apps** and **Background processes**, as Task Manager does. A process counts as an app when it owns a visible window (the same rules as Alt+Tab), along with helper processes of the same executable below it; app rows carry a small window mark in every sort order. The split can be turned off in Options.

### Process details

**Details** in the right-click menu, or a double-click on any process row, opens a side panel for that process: live CPU, memory and disk graphs, its path, command line, parent, user and start time, and tabs for its loaded modules (DLLs), open files, network connections and child processes. The panel stays readable after the process exits.

### File details and signature

The process panel's **File** tab, and **File details** in the Drivers and Startup menus, show the executable's version resource (description, product, company, version, copyright, original name), architecture, size and dates, its **Authenticode signature** — signed, unsigned or invalid, with the signer and issuer, embedded or through a system catalog as most Windows files are — and its **SHA-256** on demand. **Look up on VirusTotal** opens VirusTotal's report for that hash (only the hash leaves the machine; nothing is uploaded) and **Search the web** searches the file name; both also sit in the process, driver and startup right-click menus. Revocation isn't checked online, so a check never waits on the network.

### Tables

Every table sorts and filters; most add a **Columns** picker, and an **export** button that saves the visible columns of the filtered rows to a CSV file (Excel-ready, with your locale's separator). Drag a column's edge to resize it, double-click it to reset; widths are remembered. Text cut off by a narrow column scrolls into view on hover. New processes are highlighted for a few seconds and ended ones linger struck through before leaving (can be turned off in Options).

### Process context menu

Right-click any process row — in Overview, Processes, the Network tables or the floating widget — for: **switch to** (brings an app's window to the front), **end process**, **end process tree**, **suspend** or **resume** (whichever applies), **priority** (a submenu from realtime to low, current one checked), **open file location**, and **copy**. Destructive actions and realtime priority ask for confirmation; failures surface as a toast without crashing the app.

Process rows also show state: a **Suspended** tag and a dimmed row when every thread of the process is suspended — by ResmonX, another tool or Windows itself — and **Not responding** when an app's window hangs. **New task** (next to the list/tree switch) opens a program, folder, document or web address like Windows' Run dialog, optionally as administrator; it runs from the window process, so what it opens never inherits the helper's admin rights.

### Network control

Connection rows add three actions on top of the process ones:

- **Close connection** — drops that single TCP connection without touching the process. Available for TCP over IPv4; Windows exposes no IPv6 equivalent, so those rows show it disabled.
- **Block the process's network** and **block remote IP** — block rules on the Windows Filtering Platform, applied from user mode with no kernel driver (the same mechanism [simplewall](https://github.com/henrypp/simplewall) uses). Blocking also closes the live TCP connections, because a filter is only consulted when a connection is established. WFP matches on the image path, so blocking a process blocks *every* instance of that executable.

Active rules appear in the Network section's **Rules** subtab and can be lifted there. They are deliberately temporary: Windows drops all of them when ResmonX exits, so a forgotten block can never leave an app offline.

Bandwidth limiting is out of scope — throttling packets requires a kernel-mode driver, which ResmonX does not install.

### Beyond the tabs

- **Floating widget & system tray** — an always-on-top translucent widget with live mini-cards and the process list, right-click menu included. Closing the main window minimizes to the tray; monitoring keeps running in the background.
- **Performance alerts** — a native Windows notification fires when CPU, RAM or disk stays above its threshold for ~15 s, naming the top consuming process. Thresholds are configurable per metric and alerts also work from the tray.
- **In-app updater** — checks for new releases and installs signed updates in place, preserving pins and settings.
- **Start with Windows** — optional autostart; when launched at sign-in, ResmonX starts minimized in the tray.
- **Replace Task Manager** — a switch in Options makes Ctrl+Shift+Esc, Task Manager in the taskbar menu and `taskmgr` open ResmonX on Processes (an Image File Execution Options `Debugger` value, written by the elevated helper; not in portable mode). Turning it off, or uninstalling, brings Windows Task Manager back, or the tool that replaced it before (ResmonX asks before taking its place). **Open** next to the switch starts Windows Task Manager even while it is replaced. If ResmonX ever fails to open, remove it by hand from an admin terminal:
  ```
  reg delete "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe" /v Debugger /f
  ```
- **Status bar** — a line at the bottom with processes, threads, handles, committed memory, uptime and whether monitoring runs with admin rights (it can be turned off in Options).
- **Tables** — besides the CSV export, **Copy** puts the visible columns of the filtered rows on the clipboard as tab-separated text, which pastes as a table into Excel or a message. In Processes, an optional **Services** column lists the services each process hosts; **Go to service** in the process menu and **Go to process** in the service menu jump between them.
- **Debug log** — startup failures and crashes, from the window and the elevated helper, go to `resmonx.log` in the data folder; **Open folder** under Options → Support.
- **Global hotkey** — set one in Options (System Explorer used Ctrl+Alt+Insert) to show ResmonX from any app, or hide it when it is already in front.
- **Portable mode** — put an empty `resmonx.portable` file next to `resmonx.exe` (or launch with `--portable`) and every setting, the history, the statistics and WebView2's own data go to a `data` folder beside it, leaving nothing in `%LOCALAPPDATA%`. Updates and start with Windows are off in that mode, since both write outside the folder.
- **Options** — one section for every preference: language, start with Windows, the global hotkey, the section shown at launch, refresh interval, table heatmap, core view, list or tree, the Apps / Background split and alert thresholds.
- **Bilingual UI** — Spanish and English; follows the system language unless you pick one.

### Command line

ResmonX runs as a single instance: launching it again brings the open window forward instead of starting a second copy (and a second UAC prompt). Options can be combined, and a later launch passes them on to the running instance:

| Option | Effect |
|---|---|
| `--tab <section>` | Open on a section: `overview`, `cpu`, `memory`, `disk`, `network`, `processes`, `services`, `startup`, `drivers`, `history`, `stats`, `gpu`, `battery`, `hardware` or `options` |
| `--pid <n>` | Open the [detail panel](#process-details) of process `n` (a notice says so if no such process is running) |
| `--name <exe>` | Open that process's detail panel by name (`--name chrome`); with several matches, the process list filtered by it |
| `--path <file>` | Show which apps hold a file open: Disk → In use, filtered by that path |
| `--filter <text>` | Type `text` into the section's filter, e.g. `--tab services --filter spooler` |
| `--widget` | Show the floating widget |
| `--tray` | Start in the tray without showing the window (on a later launch: leave the window as it is) |
| `--minimized` | Show the window minimized on the taskbar |
| `--no-elevate` | Open without the UAC prompt; admin mode can still be enabled from the app (first launch only) |
| `--no-updates` | No update check and no update button, whatever Options says (first launch only) |
| `--portable` | Keep all data in a `data` folder next to the exe (same as a `resmonx.portable` file there) |

For example, `resmonx.exe --tab processes` opens the process list, or switches the open window to it, and `resmonx.exe --pid 1234` shows the details of process 1234.

### Elevation (UAC prompt)

The window itself runs unelevated; at startup ResmonX asks for elevation (UAC) to spawn a helper copy of the executable that does the monitoring and serves it over a named pipe. ETW-backed data — **per-process network traffic** and **per-file disk activity** — only appears with the elevated helper. If you decline the prompt, those two sections show a notice and the rest of the app works normally. Without it, **In use** only lists the files of your own processes.

The prompt can wait until you need it: turn off **Ask for admin rights at startup** in Options (or launch with `--no-elevate`) and ResmonX opens without UAC. An **Enable admin mode** button then sits in the top bar and in those notices; it starts the helper on the spot, without restarting the app. Suspending or ending protected system processes needs elevation too, as does everything under [Network control](#network-control): closing a connection and adding block rules both go through the elevated helper.

## Tech stack

- **[Tauri 2](https://tauri.app)** — Rust backend + WebView2 frontend: small binaries, no bundled browser.
- **Backend (Rust):**
  - [`sysinfo`](https://crates.io/crates/sysinfo) — CPU, memory, processes, per-interface network, disks.
  - [`netstat2`](https://crates.io/crates/netstat2) — TCP/UDP connection table.
  - [`nvml-wrapper`](https://crates.io/crates/nvml-wrapper) — NVIDIA-only GPU extras (clocks, temperature, power).
  - [`ferrisetw`](https://crates.io/crates/ferrisetw) — ETW session for per-process network and per-file disk I/O.
  - [`windows`](https://crates.io/crates/windows) — PDH counters (CPU frequency, memory, per-volume and per-physical-disk counters, GPU engines and memory), DXGI (graphics adapters), Windows services (SCM), process/thread control, Toolhelp snapshots, SetupAPI (device tree), the Event Log, the system handle table (open files), battery and storage IOCTLs (disk models, partition tables), SMBIOS (board, BIOS, RAM modules), Plug and Play (drive eject), window enumeration (apps vs. background), named pipes, the Windows Filtering Platform (block rules) and IP Helper (closing TCP connections).
- **Frontend:** [React](https://react.dev) + [Vite](https://vitejs.dev), [Tailwind CSS](https://tailwindcss.com) v4, [shadcn/ui](https://ui.shadcn.com) (Radix primitives) and [TanStack Table](https://tanstack.com/table). Charts (sparklines, donut) are hand-rendered inline SVG. Uses the Tauri opener, clipboard-manager, updater, process, notification and autostart plugins.

## How it works

The backend exposes one polling command, `get_snapshot`, which refreshes every subsystem and returns a single JSON `Snapshot`. The frontend calls it every 1.5 s by default (the interval is set in Options), appends each metric to a 120-sample ring buffer for the sparklines, and re-renders the active tab. Actions and on-demand reads are separate commands (`kill_process`, `kill_process_tree`, `suspend_process`, `resume_process`, `close_connection`, `block_process_net`, `block_remote_ip`, `remove_firewall_rule`, `eject_drive`, `list_open_files`, `close_file_handle`, `get_hardware_info`). The hardware inventory needs no elevation, so it is read once in the window process; disk models and partition tables in the snapshot are re-read only when a drive is plugged in or removed.

Monitoring runs in an elevated helper process (the same executable with `--helper`, spawned via UAC at startup) that serves snapshots to the unelevated window over a named pipe; when the app is already elevated, or the prompt is declined, monitoring runs in-process instead.

The ETW session runs on its own background thread; its callbacks aggregate byte counts per process and per file into bounded maps that the poll drains each tick. If the session can't start (not elevated), the monitor reports itself unavailable and the app degrades gracefully.

Block rules live in a dynamic WFP session owned by the helper process, which is what makes them non-persistent: Windows deletes every filter when that process exits. Closing a single connection maps the row the UI shows back to a live entry of the TCP table and deletes its TCB, so no address parsed in the frontend is ever trusted.

Effective CPU frequency is derived from the PDH counter `\Processor Information(_Total)\% Processor Performance` (the English counter name, so it works on localized Windows) multiplied by the base clock — this reflects turbo/throttling that the base frequency alone hides.

## Project structure

```
resmonx/
├── index.html            # mounts the React root
├── src/                  # frontend (React + Vite)
│   ├── main.tsx          # React entry
│   ├── App.tsx           # shell: sidebar + topbar + active-tab state
│   ├── index.css         # Tailwind + design tokens
│   ├── hooks/            # useSnapshot (polling), useIcon, useUpdate
│   ├── lib/              # types, tauri wrappers, format, filters, i18n, alerts
│   └── components/       # views/, cards/, tables/, process/, layout/, ui/ (shadcn)
└── src-tauri/            # backend (Rust)
    ├── src/
    │   ├── lib.rs        # Tauri builder + command registration
    │   ├── main.rs
    │   ├── ipc.rs        # elevated helper: UAC spawn + named pipe
    │   ├── commands.rs   # Backend enum (local / remote) + command wrappers
    │   └── monitor/
    │       ├── mod.rs        # snapshot aggregation, get_snapshot
    │       ├── cpufreq.rs    # effective CPU frequency (PDH)
    │       ├── pdh.rs        # memory, per-volume & per-physical-disk PDH counters
    │       ├── gpu.rs        # every GPU: DXGI + PDH, NVML extras on NVIDIA
    │       ├── hardware.rs   # System section inventory, partition tables
    │       ├── eject.rs      # safe removal of USB / SD drives
    │       ├── handles.rs    # open files per process, closing a handle
    │       ├── appwin.rs     # which processes own an app window
    │       ├── battery.rs    # battery status (IOCTLs)
    │       ├── net.rs        # TCP/UDP connections (netstat2)
    │       ├── services.rs   # Windows services (SCM)
    │       ├── startup.rs    # sign-in programs (Run keys, Startup folders, tasks)
    │       ├── programs.rs   # installed programs, uninstall, Open in Registry
    │       ├── schedtasks.rs # sign-in / boot scheduled tasks (Task Scheduler COM)
    │       ├── drivers.rs    # kernel drivers (SCM + loaded images)
    │       ├── devices.rs    # device tree (SetupAPI)
    │       ├── modules.rs    # loaded DLLs per process
    │       ├── procinfo.rs   # process owner, exe description / company
    │       ├── history.rs    # History log (JSONL on disk)
    │       ├── eventlog.rs   # Windows errors / warnings (Event Log)
    │       ├── stats.rs      # long-range min / avg / max (JSONL on disk)
    │       ├── fileinfo.rs   # file version, Authenticode signature, SHA-256
    │       ├── threads.rs    # thread counts, suspended state (NtQuerySystemInformation)
    │       ├── procmem.rs    # working sets of protected processes
    │       ├── icons.rs      # exe icon extraction
    │       ├── etw.rs        # ETW: per-process net, per-file disk I/O, process start / stop
    │       ├── firewall.rs   # per-app / per-IP block rules (WFP)
    │       └── control.rs    # kill / suspend / resume, close TCP connection
    ├── Cargo.toml
    └── tauri.conf.json
```

## Requirements

- **Windows 10/11** — the app relies on Windows-specific APIs (PDH, ETW, SCM, WebView2).
- **Rust** with the MSVC toolchain.
- **Node.js 18+**.
- **Visual Studio Build Tools** with the MSVC compiler (`VC.Tools.x86.x64`) and the Windows SDK.
- **WebView2** runtime (preinstalled on Windows 11).

## Development

```sh
npm install
npm run tauri dev
```

Starts Vite and the Tauri shell with hot reload. Run the terminal as administrator to exercise the ETW-backed sections.

## Build

```sh
npm run tauri build
```

Produces a standalone `resmonx.exe` plus MSI and NSIS installers under `src-tauri/target/release/`. The release binary embeds the frontend, so it runs without the dev server.

## Roadmap / Limitations

- GPU clocks, temperature, power and P-state are **NVIDIA only** (NVML); other adapters show usage and memory.
- Windows on another **virtual desktop** don't count toward the Apps group while you're on a different desktop: Windows hides them the same way it hides suspended apps.
- ETW features (per-process network, per-file disk) require running **as administrator**.
- **No bandwidth limiting.** Rate limiting means holding packets back, which only a kernel-mode driver can do; ResmonX blocks or allows, it does not throttle.
- Closing a single connection is **IPv4-only** — Windows ships no public IPv6 counterpart to `SetTcpEntry`. Block rules do cover IPv6.
- Block rules **do not survive a restart** of the app, by design.
- Not yet implemented from resmon's feature set: TCP latency / packet loss per connection.
