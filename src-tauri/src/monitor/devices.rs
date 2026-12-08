// Present devices with their setup class and driver service, for the Drivers
// section's "By device" view (the Device Manager tree). Reading needs no
// elevation, so it runs in the UI process. Devices Device Manager hides
// (DN_NO_SHOW_IN_DM) are left out, as it does by default.
use serde::Serialize;
use std::collections::HashMap;
use windows::core::{GUID, PCWSTR};
use windows::Win32::Devices::DeviceAndDriverInstallation::{
    CM_Get_DevNode_Status, SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiGetClassDescriptionW,
    SetupDiGetClassDevsW, SetupDiGetDeviceInstanceIdW, SetupDiGetDeviceRegistryPropertyW, CM_DEVNODE_STATUS_FLAGS,
    CM_PROB, CR_SUCCESS, DIGCF_ALLCLASSES, DIGCF_PRESENT, DN_HAS_PROBLEM, DN_NO_SHOW_IN_DM, HDEVINFO,
    SETUP_DI_REGISTRY_PROPERTY, SPDRP_DEVICEDESC, SPDRP_FRIENDLYNAME, SPDRP_MFG, SPDRP_SERVICE, SP_DEVINFO_DATA,
};

#[derive(Serialize)]
pub struct DeviceInfo {
    /// device instance id (PCI\VEN_…)
    id: String,
    name: String,
    /// setup class description ("Display adapters"), localized
    class: String,
    manufacturer: String,
    /// driver service name; empty for devices without one
    service: String,
    /// Device Manager problem code, 0 when the device works
    problem: u32,
}

fn utf16(buf: &[u16]) -> String {
    let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..n])
}

unsafe fn prop(set: HDEVINFO, data: &SP_DEVINFO_DATA, p: SETUP_DI_REGISTRY_PROPERTY) -> String {
    let mut buf = [0u16; 1024];
    let bytes = std::slice::from_raw_parts_mut(buf.as_mut_ptr() as *mut u8, buf.len() * 2);
    if SetupDiGetDeviceRegistryPropertyW(set, data, p, None, Some(bytes), None).is_ok() {
        utf16(&buf)
    } else {
        String::new()
    }
}

fn class_name(guid: &GUID, cache: &mut HashMap<GUID, String>) -> String {
    cache
        .entry(*guid)
        .or_insert_with(|| {
            let mut buf = [0u16; 256];
            match unsafe { SetupDiGetClassDescriptionW(guid, &mut buf, None) } {
                Ok(()) => utf16(&buf),
                Err(_) => String::new(),
            }
        })
        .clone()
}

pub fn list() -> Vec<DeviceInfo> {
    let mut out = Vec::new();
    let mut classes = HashMap::new();
    unsafe {
        let Ok(set) = SetupDiGetClassDevsW(None, PCWSTR::null(), None, DIGCF_PRESENT | DIGCF_ALLCLASSES) else {
            return out;
        };
        let mut i = 0;
        loop {
            let mut data = SP_DEVINFO_DATA { cbSize: size_of::<SP_DEVINFO_DATA>() as u32, ..Default::default() };
            if SetupDiEnumDeviceInfo(set, i, &mut data).is_err() {
                break;
            }
            i += 1;
            let mut status = CM_DEVNODE_STATUS_FLAGS(0);
            let mut problem = CM_PROB(0);
            if CM_Get_DevNode_Status(&mut status, &mut problem, data.DevInst, 0) == CR_SUCCESS
                && status.0 & DN_NO_SHOW_IN_DM.0 != 0
            {
                continue;
            }
            let mut id = [0u16; 512];
            let _ = SetupDiGetDeviceInstanceIdW(set, &data, Some(&mut id), None);
            let mut name = prop(set, &data, SPDRP_FRIENDLYNAME);
            if name.is_empty() {
                name = prop(set, &data, SPDRP_DEVICEDESC);
            }
            out.push(DeviceInfo {
                id: utf16(&id),
                name,
                class: class_name(&data.ClassGuid, &mut classes),
                manufacturer: prop(set, &data, SPDRP_MFG),
                service: prop(set, &data, SPDRP_SERVICE),
                problem: if status.0 & DN_HAS_PROBLEM.0 != 0 { problem.0 } else { 0 },
            });
        }
        let _ = SetupDiDestroyDeviceInfoList(set);
    }
    out
}
