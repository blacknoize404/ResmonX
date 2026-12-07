// Safe removal of external drives, the way the tray's "Safely remove" does it:
// flush and dismount the volume, then ask PnP to eject the disk's parent device
// (the USB/SD port). PnP refuses (veto) if something still holds it open.
use windows::core::{GUID, PCWSTR};
use windows::Win32::Devices::DeviceAndDriverInstallation::{
    CM_Get_Parent, CM_Request_Device_EjectW, SetupDiDestroyDeviceInfoList,
    SetupDiEnumDeviceInterfaces, SetupDiGetClassDevsW, SetupDiGetDeviceInterfaceDetailW, CR_SUCCESS,
    DIGCF_DEVICEINTERFACE, DIGCF_PRESENT, PNP_VETO_TYPE, SP_DEVICE_INTERFACE_DATA,
    SP_DEVICE_INTERFACE_DETAIL_DATA_W, SP_DEVINFO_DATA,
};
use windows::Win32::Foundation::{CloseHandle, GENERIC_READ, GENERIC_WRITE, HANDLE};
use windows::Win32::Storage::FileSystem::{
    BusType1394, BusTypeMmc, BusTypeSd, BusTypeUsb, CreateFileW, FILE_FLAGS_AND_ATTRIBUTES,
    FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::Win32::System::Ioctl::{
    PropertyStandardQuery, StorageDeviceProperty, FSCTL_DISMOUNT_VOLUME, FSCTL_LOCK_VOLUME,
    GUID_DEVINTERFACE_DISK, IOCTL_STORAGE_GET_DEVICE_NUMBER, IOCTL_STORAGE_QUERY_PROPERTY,
    STORAGE_DEVICE_DESCRIPTOR, STORAGE_DEVICE_NUMBER, STORAGE_PROPERTY_QUERY,
};
use windows::Win32::System::IO::DeviceIoControl;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// "E:\" -> "\\.\E:"
pub(crate) fn volume_path(mount: &str) -> Option<String> {
    let letter = mount.chars().next().filter(|c| c.is_ascii_alphabetic())?;
    Some(format!("\\\\.\\{letter}:"))
}

pub(crate) struct Handle(pub(crate) HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

pub(crate) fn open(path: &str, access: u32) -> Option<Handle> {
    let w = wide(path);
    unsafe {
        CreateFileW(
            PCWSTR(w.as_ptr()),
            access,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            FILE_FLAGS_AND_ATTRIBUTES(0),
            None,
        )
        .ok()
        .map(Handle)
    }
}

pub(crate) fn device_number(h: &Handle) -> Option<STORAGE_DEVICE_NUMBER> {
    let mut n = STORAGE_DEVICE_NUMBER::default();
    let mut ret = 0u32;
    unsafe {
        DeviceIoControl(
            h.0,
            IOCTL_STORAGE_GET_DEVICE_NUMBER,
            None,
            0,
            Some(&mut n as *mut _ as *mut _),
            std::mem::size_of::<STORAGE_DEVICE_NUMBER>() as u32,
            Some(&mut ret),
            None,
        )
        .ok()?;
    }
    Some(n)
}

/// True for drives a user would unplug: removable media, or a fixed disk that
/// sits on USB / FireWire / SD (external SSDs and HDDs report "fixed").
pub fn is_ejectable(mount: &str) -> bool {
    let Some(path) = volume_path(mount) else { return false };
    let Some(h) = open(&path, 0) else { return false };
    let query = STORAGE_PROPERTY_QUERY {
        PropertyId: StorageDeviceProperty,
        QueryType: PropertyStandardQuery,
        AdditionalParameters: [0],
    };
    let mut buf = [0u8; 512];
    let mut ret = 0u32;
    unsafe {
        if DeviceIoControl(
            h.0,
            IOCTL_STORAGE_QUERY_PROPERTY,
            Some(&query as *const _ as *const _),
            std::mem::size_of::<STORAGE_PROPERTY_QUERY>() as u32,
            Some(buf.as_mut_ptr() as *mut _),
            buf.len() as u32,
            Some(&mut ret),
            None,
        )
        .is_err()
        {
            return false;
        }
        let d = &*(buf.as_ptr() as *const STORAGE_DEVICE_DESCRIPTOR);
        d.RemovableMedia || [BusTypeUsb, BusType1394, BusTypeSd, BusTypeMmc].contains(&d.BusType)
    }
}

/// PnP device instance of the disk with this device number.
fn disk_devinst(number: u32) -> Option<u32> {
    unsafe {
        let set = SetupDiGetClassDevsW(
            Some(&GUID_DEVINTERFACE_DISK as *const GUID),
            PCWSTR::null(),
            None,
            DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
        )
        .ok()?;
        let mut found = None;
        let mut i = 0;
        loop {
            let mut iface = SP_DEVICE_INTERFACE_DATA {
                cbSize: std::mem::size_of::<SP_DEVICE_INTERFACE_DATA>() as u32,
                ..Default::default()
            };
            if SetupDiEnumDeviceInterfaces(set, None, &GUID_DEVINTERFACE_DISK, i, &mut iface).is_err() {
                break;
            }
            i += 1;
            // variable-size detail struct: u32-aligned buffer
            let mut buf = vec![0u32; 512];
            let detail = buf.as_mut_ptr() as *mut SP_DEVICE_INTERFACE_DETAIL_DATA_W;
            (*detail).cbSize = std::mem::size_of::<SP_DEVICE_INTERFACE_DETAIL_DATA_W>() as u32;
            let mut info = SP_DEVINFO_DATA {
                cbSize: std::mem::size_of::<SP_DEVINFO_DATA>() as u32,
                ..Default::default()
            };
            if SetupDiGetDeviceInterfaceDetailW(
                set,
                &iface,
                Some(detail),
                (buf.len() * 4) as u32,
                None,
                Some(&mut info),
            )
            .is_err()
            {
                continue;
            }
            let p = (*detail).DevicePath.as_ptr();
            let len = (0..).take_while(|&k| *p.add(k) != 0).count();
            let path = String::from_utf16_lossy(std::slice::from_raw_parts(p, len));
            if let Some(h) = open(&path, 0) {
                if device_number(&h).is_some_and(|n| n.DeviceNumber == number) {
                    found = Some(info.DevInst);
                    break;
                }
            }
        }
        let _ = SetupDiDestroyDeviceInfoList(set);
        found
    }
}

pub fn eject(mount: &str) -> Result<(), String> {
    let path = volume_path(mount).ok_or("unidad no válida")?;
    if !is_ejectable(mount) {
        return Err("la unidad no es extraíble".into());
    }
    let number = {
        let h = open(&path, 0).ok_or("no se pudo abrir la unidad")?;
        device_number(&h).ok_or("no se pudo identificar el disco")?.DeviceNumber
    };
    // Flush and dismount first, so nothing is lost even if PnP vetoes. The lock
    // fails while files are open; the PnP veto below then names the culprit.
    if let Some(h) = open(&path, GENERIC_READ.0 | GENERIC_WRITE.0) {
        let mut ret = 0u32;
        unsafe {
            if DeviceIoControl(h.0, FSCTL_LOCK_VOLUME, None, 0, None, 0, Some(&mut ret), None).is_ok() {
                let _ = DeviceIoControl(h.0, FSCTL_DISMOUNT_VOLUME, None, 0, None, 0, Some(&mut ret), None);
            }
        }
        // handle closes here, releasing the lock before PnP asks for the device
    }
    let disk = disk_devinst(number).ok_or("no se encontró el dispositivo")?;
    let mut parent = 0u32;
    unsafe {
        if CM_Get_Parent(&mut parent, disk, 0) != CR_SUCCESS {
            parent = disk;
        }
        // try the port (parent) first, then the disk itself
        let mut last = String::new();
        for dev in [parent, disk] {
            let mut veto = PNP_VETO_TYPE(0);
            let mut name = [0u16; 260];
            let r = CM_Request_Device_EjectW(dev, Some(&mut veto), Some(&mut name), 0);
            if r == CR_SUCCESS && veto.0 == 0 {
                return Ok(());
            }
            let len = name.iter().position(|&c| c == 0).unwrap_or(0);
            let who = String::from_utf16_lossy(&name[..len]);
            last = if who.is_empty() {
                "Windows no permitió expulsarla: algún programa la está usando".into()
            } else {
                format!("en uso por {who}")
            };
        }
        Err(last)
    }
}
