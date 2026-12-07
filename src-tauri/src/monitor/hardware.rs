// Static hardware inventory for the "Equipo" section: read once, on demand.
// Firmware data (RAM modules, board, BIOS) comes from the SMBIOS table, which
// any user can read; disks from storage IOCTLs; GPUs from DXGI; the OS from
// the registry. Nothing here needs elevation, so it runs in the UI process.
use serde::Serialize;
use sysinfo::{Networks, System};
use windows::core::{Interface, GUID, PCWSTR};
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIDevice, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
use windows::Win32::Storage::FileSystem::{
    BusType1394, BusTypeMmc, BusTypeNvme, BusTypeSas, BusTypeSata, BusTypeScsi, BusTypeSd,
    BusTypeUsb, STORAGE_BUS_TYPE,
};
use windows::Win32::System::Ioctl::{
    PropertyStandardQuery, StorageDeviceProperty, StorageDeviceSeekPenaltyProperty,
    DEVICE_SEEK_PENALTY_DESCRIPTOR, DISK_GEOMETRY_EX, DRIVE_LAYOUT_INFORMATION_EX,
    IOCTL_DISK_GET_DRIVE_GEOMETRY_EX, IOCTL_DISK_GET_DRIVE_LAYOUT_EX,
    IOCTL_STORAGE_QUERY_PROPERTY, PARTITION_INFORMATION_EX, PARTITION_STYLE_GPT,
    PARTITION_STYLE_MBR, STORAGE_DEVICE_DESCRIPTOR, STORAGE_PROPERTY_ID, STORAGE_PROPERTY_QUERY,
};
use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ};
use windows::Win32::System::SystemInformation::{
    GetLogicalProcessorInformation, GetSystemFirmwareTable, RelationCache, RSMB,
    SYSTEM_LOGICAL_PROCESSOR_INFORMATION,
};
use windows::Win32::System::IO::DeviceIoControl;

use super::eject::{device_number, open, volume_path};

#[derive(Serialize, Default)]
pub struct CpuInfo {
    name: String,
    vendor: String,
    socket: String,
    physical_cores: usize,
    logical_cores: usize,
    base_mhz: u64,
    l1_kb: u64,
    l2_kb: u64,
    l3_kb: u64,
}

#[derive(Serialize)]
pub struct MemoryModule {
    slot: String,
    size: u64,
    kind: String,        // DDR4, DDR5, LPDDR5…
    form_factor: String, // DIMM, SODIMM, soldered
    speed_mts: u32,      // rated
    configured_mts: u32, // running at
    manufacturer: String,
    part_number: String,
}

#[derive(Serialize, Default)]
pub struct MemoryInfo {
    total: u64,
    slots_total: usize,
    slots_used: usize,
    modules: Vec<MemoryModule>,
}

#[derive(Serialize)]
pub struct GpuInfo {
    name: String,
    vendor: String,
    dedicated: u64,
    shared: u64,
    driver: String,
}

#[derive(Serialize)]
pub struct DiskInfo {
    pub(crate) index: u32,
    pub(crate) model: String,
    pub(crate) size: u64,
    pub(crate) kind: String, // NVMe SSD, SSD, HDD
    pub(crate) bus: String,
    pub(crate) volumes: Vec<String>, // "C:", "D:"
}

#[derive(Serialize)]
pub struct NetInfo {
    name: String,
    mac: String,
    ips: Vec<String>,
}

#[derive(Serialize, Default)]
pub struct BoardInfo {
    system_vendor: String,
    system_model: String,
    board_vendor: String,
    board_model: String,
    bios_vendor: String,
    bios_version: String,
    bios_date: String,
}

#[derive(Serialize, Default)]
pub struct OsInfo {
    name: String,
    version: String, // 24H2
    build: String,   // 26100.2605
    hostname: String,
    boot_time: u64, // unix seconds; the UI derives uptime
}

#[derive(Serialize, Default)]
pub struct HardwareInfo {
    os: OsInfo,
    board: BoardInfo,
    cpu: CpuInfo,
    memory: MemoryInfo,
    gpus: Vec<GpuInfo>,
    disks: Vec<DiskInfo>,
    network: Vec<NetInfo>,
}

// ---------- SMBIOS ----------

/// One SMBIOS structure: its formatted bytes and its string set.
struct Smbios<'a> {
    kind: u8,
    data: &'a [u8],
    strings: Vec<String>,
}

impl Smbios<'_> {
    fn byte(&self, off: usize) -> Option<u8> {
        self.data.get(off).copied()
    }
    fn word(&self, off: usize) -> Option<u16> {
        Some(u16::from_le_bytes([*self.data.get(off)?, *self.data.get(off + 1)?]))
    }
    fn dword(&self, off: usize) -> Option<u32> {
        let b = self.data.get(off..off + 4)?;
        Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }
    /// String field at `off` (1-based index into the string set), trimmed;
    /// vendor filler like "To Be Filled By O.E.M." reads as empty.
    fn str(&self, off: usize) -> String {
        let i = self.byte(off).unwrap_or(0) as usize;
        let s = if i == 0 { "" } else { self.strings.get(i - 1).map(|s| s.trim()).unwrap_or("") };
        let lower = s.to_ascii_lowercase();
        let filler = ["to be filled", "default string", "system product name", "not specified", "unknown", "none"];
        if filler.iter().any(|f| lower.starts_with(f)) || s.chars().all(|c| c == '0' || c == ' ') {
            String::new()
        } else {
            s.to_string()
        }
    }
}

fn smbios_table() -> Vec<u8> {
    unsafe {
        let size = GetSystemFirmwareTable(RSMB, 0, None);
        if size == 0 {
            return Vec::new();
        }
        let mut buf = vec![0u8; size as usize];
        let n = GetSystemFirmwareTable(RSMB, 0, Some(&mut buf));
        buf.truncate(n as usize);
        buf
    }
}

fn smbios_structures(raw: &[u8]) -> Vec<Smbios<'_>> {
    // RawSMBIOSData header: 4 version bytes + u32 length
    let Some(table) = raw.get(8..) else { return Vec::new() };
    let mut out = Vec::new();
    let mut i = 0;
    while i + 4 <= table.len() {
        let kind = table[i];
        let len = table[i + 1] as usize;
        if len < 4 || i + len > table.len() {
            break;
        }
        let data = &table[i..i + len];
        // strings: NUL-terminated, the set ends with an extra NUL
        let mut j = i + len;
        let mut strings = Vec::new();
        loop {
            let start = j;
            while j < table.len() && table[j] != 0 {
                j += 1;
            }
            if j >= table.len() {
                break;
            }
            if j == start {
                j += 1; // empty string = end of set
                if strings.is_empty() && j < table.len() && table[j] == 0 {
                    j += 1; // structures without strings end in two NULs
                }
                break;
            }
            strings.push(String::from_utf8_lossy(&table[start..j]).into_owned());
            j += 1;
        }
        out.push(Smbios { kind, data, strings });
        if kind == 127 {
            break; // end-of-table marker
        }
        i = j;
    }
    out
}

fn memory_type(code: u8) -> &'static str {
    match code {
        0x12 => "DDR",
        0x13 => "DDR2",
        0x18 => "DDR3",
        0x1A => "DDR4",
        0x1B => "LPDDR",
        0x1C => "LPDDR2",
        0x1D => "LPDDR3",
        0x1E => "LPDDR4",
        0x22 => "DDR5",
        0x23 => "LPDDR5",
        _ => "",
    }
}

fn form_factor(code: u8) -> &'static str {
    match code {
        0x09 => "DIMM",
        0x0D => "SODIMM",
        0x0B => "soldered", // "row of chips": memory on the board
        _ => "",
    }
}

fn read_smbios(board: &mut BoardInfo, cpu: &mut CpuInfo, mem: &mut MemoryInfo) {
    let raw = smbios_table();
    for s in smbios_structures(&raw) {
        match s.kind {
            0 => {
                board.bios_vendor = s.str(4);
                board.bios_version = s.str(5);
                board.bios_date = s.str(8);
            }
            1 => {
                board.system_vendor = s.str(4);
                board.system_model = s.str(5);
            }
            2 => {
                board.board_vendor = s.str(4);
                board.board_model = s.str(5);
            }
            4 if cpu.socket.is_empty() => cpu.socket = s.str(4),
            17 => {
                mem.slots_total += 1;
                let raw_size = s.word(0x0C).unwrap_or(0);
                let size: u64 = match raw_size {
                    0 | 0xFFFF => 0,
                    // extended size, in MB
                    0x7FFF => s.dword(0x1C).unwrap_or(0) as u64 * 1024 * 1024,
                    // bit 15 = KB units, else MB
                    v if v & 0x8000 != 0 => (v & 0x7FFF) as u64 * 1024,
                    v => v as u64 * 1024 * 1024,
                };
                if size == 0 {
                    continue; // empty slot
                }
                mem.slots_used += 1;
                let locator = s.str(0x10);
                let bank = s.str(0x11);
                mem.modules.push(MemoryModule {
                    slot: if bank.is_empty() || locator.contains(&bank) {
                        locator
                    } else {
                        format!("{bank} / {locator}")
                    },
                    size,
                    kind: memory_type(s.byte(0x12).unwrap_or(0)).into(),
                    form_factor: form_factor(s.byte(0x0E).unwrap_or(0)).into(),
                    speed_mts: s.word(0x15).unwrap_or(0) as u32,
                    configured_mts: s.word(0x20).unwrap_or(0) as u32,
                    manufacturer: s.str(0x17),
                    part_number: s.str(0x1A),
                });
            }
            _ => {}
        }
    }
}

// ---------- CPU caches ----------

fn caches() -> (u64, u64, u64) {
    let (mut l1, mut l2, mut l3) = (0u64, 0u64, 0u64);
    unsafe {
        let mut len = 0u32;
        let _ = GetLogicalProcessorInformation(None, &mut len);
        let n = len as usize / std::mem::size_of::<SYSTEM_LOGICAL_PROCESSOR_INFORMATION>();
        if n == 0 {
            return (0, 0, 0);
        }
        let mut buf = vec![SYSTEM_LOGICAL_PROCESSOR_INFORMATION::default(); n];
        if GetLogicalProcessorInformation(Some(buf.as_mut_ptr()), &mut len).is_err() {
            return (0, 0, 0);
        }
        // each cache instance appears once; summing gives the chip's total
        for info in buf.iter().filter(|i| i.Relationship == RelationCache) {
            let c = info.Anonymous.Cache;
            let kb = c.Size as u64 / 1024;
            match c.Level {
                1 => l1 += kb,
                2 => l2 += kb,
                3 => l3 += kb,
                _ => {}
            }
        }
    }
    (l1, l2, l3)
}

// ---------- GPUs ----------

fn gpus() -> Vec<GpuInfo> {
    let mut out = Vec::new();
    unsafe {
        let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() else { return out };
        let mut i = 0;
        let mut seen = Vec::new();
        while let Ok(a) = factory.EnumAdapters1(i) {
            i += 1;
            let Ok(d) = a.GetDesc1() else { continue };
            if d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 {
                continue;
            }
            let luid = (d.AdapterLuid.HighPart, d.AdapterLuid.LowPart);
            if seen.contains(&luid) {
                continue;
            }
            seen.push(luid);
            // the UMD driver version, packed as four 16-bit parts
            let driver = a
                .CheckInterfaceSupport(&IDXGIDevice::IID as *const GUID)
                .map(|v| {
                    let v = v as u64;
                    format!("{}.{}.{}.{}", v >> 48, (v >> 32) & 0xFFFF, (v >> 16) & 0xFFFF, v & 0xFFFF)
                })
                .unwrap_or_default();
            let len = d.Description.iter().position(|&c| c == 0).unwrap_or(128);
            out.push(GpuInfo {
                name: String::from_utf16_lossy(&d.Description[..len]).trim().to_string(),
                vendor: match d.VendorId {
                    0x10DE => "NVIDIA",
                    0x1002 | 0x1022 => "AMD",
                    0x8086 => "Intel",
                    0x5143 => "Qualcomm",
                    _ => "",
                }
                .into(),
                dedicated: d.DedicatedVideoMemory as u64,
                shared: d.SharedSystemMemory as u64,
                driver,
            });
        }
    }
    out
}

// ---------- Disks ----------

fn query_property(h: &super::eject::Handle, id: STORAGE_PROPERTY_ID, out: &mut [u8]) -> bool {
    let q = STORAGE_PROPERTY_QUERY { PropertyId: id, QueryType: PropertyStandardQuery, AdditionalParameters: [0] };
    let mut ret = 0u32;
    unsafe {
        DeviceIoControl(
            h.0,
            IOCTL_STORAGE_QUERY_PROPERTY,
            Some(&q as *const _ as *const _),
            std::mem::size_of::<STORAGE_PROPERTY_QUERY>() as u32,
            Some(out.as_mut_ptr() as *mut _),
            out.len() as u32,
            Some(&mut ret),
            None,
        )
        .is_ok()
    }
}

fn bus_name(b: STORAGE_BUS_TYPE) -> &'static str {
    match b {
        x if x == BusTypeNvme => "NVMe",
        x if x == BusTypeSata => "SATA",
        x if x == BusTypeUsb => "USB",
        x if x == BusTypeSas => "SAS",
        x if x == BusTypeScsi => "SCSI",
        x if x == BusTypeSd => "SD",
        x if x == BusTypeMmc => "MMC",
        x if x == BusType1394 => "FireWire",
        _ => "",
    }
}

/// NUL-terminated ASCII string at `off` in a descriptor buffer.
fn ascii_at(buf: &[u8], off: u32) -> String {
    let off = off as usize;
    if off == 0 || off >= buf.len() {
        return String::new();
    }
    let end = buf[off..].iter().position(|&c| c == 0).map(|p| off + p).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[off..end]).trim().to_string()
}

pub(crate) fn disks() -> Vec<DiskInfo> {
    // drive letter -> physical disk number
    let mut letters: Vec<(u32, String)> = Vec::new();
    for c in 'A'..='Z' {
        let mount = format!("{c}:\\");
        if let Some(h) = volume_path(&mount).and_then(|p| open(&p, 0)) {
            if let Some(n) = device_number(&h) {
                letters.push((n.DeviceNumber, format!("{c}:")));
            }
        }
    }
    let mut out = Vec::new();
    for index in 0..32u32 {
        let Some(h) = open(&format!("\\\\.\\PhysicalDrive{index}"), 0) else { continue };
        let mut desc = [0u8; 1024];
        if !query_property(&h, StorageDeviceProperty, &mut desc) {
            continue;
        }
        let d = unsafe { &*(desc.as_ptr() as *const STORAGE_DEVICE_DESCRIPTOR) };
        let vendor = ascii_at(&desc, d.VendorIdOffset);
        let product = ascii_at(&desc, d.ProductIdOffset);
        // many drives repeat the vendor inside the product id
        let model = if vendor.is_empty() || product.to_lowercase().starts_with(&vendor.to_lowercase()) {
            product
        } else {
            format!("{vendor} {product}")
        };
        let mut geo = DISK_GEOMETRY_EX::default();
        let mut ret = 0u32;
        let size = unsafe {
            DeviceIoControl(
                h.0,
                IOCTL_DISK_GET_DRIVE_GEOMETRY_EX,
                None,
                0,
                Some(&mut geo as *mut _ as *mut _),
                std::mem::size_of::<DISK_GEOMETRY_EX>() as u32,
                Some(&mut ret),
                None,
            )
            .map(|_| geo.DiskSize as u64)
            .unwrap_or(0)
        };
        let mut seek = [0u8; std::mem::size_of::<DEVICE_SEEK_PENALTY_DESCRIPTOR>()];
        let ssd = if query_property(&h, StorageDeviceSeekPenaltyProperty, &mut seek) {
            let s = unsafe { &*(seek.as_ptr() as *const DEVICE_SEEK_PENALTY_DESCRIPTOR) };
            Some(!s.IncursSeekPenalty)
        } else {
            None
        };
        let kind = match (d.BusType == BusTypeNvme, ssd) {
            (true, _) => "NVMe SSD",
            (_, Some(true)) => "SSD",
            (_, Some(false)) => "HDD",
            _ => "",
        };
        out.push(DiskInfo {
            index,
            model,
            size,
            kind: kind.into(),
            bus: bus_name(d.BusType).into(),
            volumes: letters.iter().filter(|(n, _)| *n == index).map(|(_, l)| l.clone()).collect(),
        });
    }
    out
}

/// One entry of a disk's partition table.
pub(crate) struct PartInfo {
    pub(crate) number: u32,
    pub(crate) size: u64,
    pub(crate) kind: &'static str, // efi, msr, recovery, data, other
}

fn gpt_kind(t: &GUID) -> &'static str {
    match t.to_u128() {
        0xC12A7328_F81F_11D2_BA4B_00A0C93EC93B => "efi",
        0xE3C9E316_0B5C_4DB8_817D_F92DF00215AE => "msr",
        0xDE94BBA4_06D1_4D40_A16A_BFD50179D6AC => "recovery",
        0xEBD0A0A2_B9E5_4433_87C0_68B6B72699C7 => "data",
        _ => "other",
    }
}

fn mbr_kind(t: u8) -> Option<&'static str> {
    match t {
        0x00 | 0x05 | 0x0F => None, // empty slot / extended container
        0xEF => Some("efi"),
        0x27 => Some("recovery"),
        0x01 | 0x04 | 0x06 | 0x07 | 0x0B | 0x0C | 0x0E => Some("data"),
        _ => Some("other"),
    }
}

/// Partition table of PhysicalDrive`index`, in disk order. Needs no elevation.
pub(crate) fn partitions(index: u32) -> Vec<PartInfo> {
    let Some(h) = open(&format!("\\\\.\\PhysicalDrive{index}"), 0) else { return Vec::new() };
    // room for 128 entries (the GPT default); u64 backing keeps it aligned
    let bytes = std::mem::size_of::<DRIVE_LAYOUT_INFORMATION_EX>()
        + 127 * std::mem::size_of::<PARTITION_INFORMATION_EX>();
    let mut buf = vec![0u64; bytes.div_ceil(8)];
    let mut ret = 0u32;
    let ok = unsafe {
        DeviceIoControl(
            h.0,
            IOCTL_DISK_GET_DRIVE_LAYOUT_EX,
            None,
            0,
            Some(buf.as_mut_ptr() as *mut _),
            (buf.len() * 8) as u32,
            Some(&mut ret),
            None,
        )
        .is_ok()
    };
    if !ok {
        return Vec::new();
    }
    let layout = unsafe { &*(buf.as_ptr() as *const DRIVE_LAYOUT_INFORMATION_EX) };
    let count = (layout.PartitionCount as usize).min(128);
    let entries = unsafe { std::slice::from_raw_parts(layout.PartitionEntry.as_ptr(), count) };
    let mut out: Vec<(i64, PartInfo)> = entries
        .iter()
        .filter(|p| p.PartitionLength > 0 && p.PartitionNumber > 0)
        .filter_map(|p| {
            let kind = if p.PartitionStyle == PARTITION_STYLE_GPT {
                gpt_kind(unsafe { &p.Anonymous.Gpt.PartitionType })
            } else if p.PartitionStyle == PARTITION_STYLE_MBR {
                mbr_kind(unsafe { p.Anonymous.Mbr.PartitionType })?
            } else {
                "data"
            };
            Some((p.StartingOffset, PartInfo { number: p.PartitionNumber, size: p.PartitionLength as u64, kind }))
        })
        .collect();
    out.sort_by_key(|(offset, _)| *offset);
    out.into_iter().map(|(_, p)| p).collect()
}

// ---------- OS ----------

fn reg_str(key: &str, value: &str) -> String {
    let k: Vec<u16> = key.encode_utf16().chain([0]).collect();
    let v: Vec<u16> = value.encode_utf16().chain([0]).collect();
    let mut buf = [0u16; 256];
    let mut len = (buf.len() * 2) as u32;
    unsafe {
        if RegGetValueW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(k.as_ptr()),
            PCWSTR(v.as_ptr()),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr() as *mut _),
            Some(&mut len),
        )
        .is_err()
        {
            return String::new();
        }
    }
    let n = (len as usize / 2).saturating_sub(1).min(buf.len());
    String::from_utf16_lossy(&buf[..n]).trim_end_matches('\0').to_string()
}

fn reg_dword(key: &str, value: &str) -> Option<u32> {
    let k: Vec<u16> = key.encode_utf16().chain([0]).collect();
    let v: Vec<u16> = value.encode_utf16().chain([0]).collect();
    let mut out = 0u32;
    let mut len = 4u32;
    unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(k.as_ptr()),
            PCWSTR(v.as_ptr()),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut out as *mut _ as *mut _),
            Some(&mut len),
        )
        .ok()
        .ok()?;
    }
    Some(out)
}

fn os() -> OsInfo {
    const KEY: &str = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
    let build = reg_str(KEY, "CurrentBuildNumber");
    let mut name = reg_str(KEY, "ProductName");
    // Windows 11 still reports "Windows 10" in ProductName; build 22000+ is 11
    if build.parse::<u32>().is_ok_and(|b| b >= 22000) {
        name = name.replace("Windows 10", "Windows 11");
    }
    OsInfo {
        name,
        version: reg_str(KEY, "DisplayVersion"),
        build: match reg_dword(KEY, "UBR") {
            Some(ubr) => format!("{build}.{ubr}"),
            None => build,
        },
        hostname: System::host_name().unwrap_or_default(),
        boot_time: System::boot_time(),
    }
}

// ---------- all ----------

pub fn collect() -> HardwareInfo {
    let mut sys = System::new();
    sys.refresh_cpu_all();
    sys.refresh_memory();

    let mut board = BoardInfo::default();
    let (l1, l2, l3) = caches();
    let first = sys.cpus().first();
    let mut cpu = CpuInfo {
        name: first.map(|c| c.brand().trim().to_string()).unwrap_or_default(),
        vendor: first.map(|c| c.vendor_id().to_string()).unwrap_or_default(),
        physical_cores: System::physical_core_count().unwrap_or(0),
        logical_cores: sys.cpus().len(),
        base_mhz: first.map(|c| c.frequency()).unwrap_or(0),
        l1_kb: l1,
        l2_kb: l2,
        l3_kb: l3,
        ..Default::default()
    };
    let mut memory = MemoryInfo { total: sys.total_memory(), ..Default::default() };
    read_smbios(&mut board, &mut cpu, &mut memory);

    let network = Networks::new_with_refreshed_list()
        .iter()
        .filter(|(_, d)| d.mac_address().0 != [0; 6])
        .map(|(name, d)| NetInfo {
            name: name.clone(),
            mac: d.mac_address().to_string(),
            ips: d.ip_networks().iter().map(|ip| ip.addr.to_string()).collect(),
        })
        .collect();

    HardwareInfo { os: os(), board, cpu, memory, gpus: gpus(), disks: disks(), network }
}
