// File details for the detail panel and the "File details" dialogs: version
// resource, dates, architecture, Authenticode signature and SHA-256. Read on
// demand in the window process (no elevation needed to read most files).
//
// Signature: embedded first (WinVerifyTrust on the file), then the system
// catalogs, which is how most Windows binaries are signed. Revocation isn't
// checked online, so a check never waits on the network.
use serde::Serialize;
use std::io::Read;
use std::os::windows::io::AsRawHandle;
use windows::core::{GUID, PCWSTR};
use windows::Win32::Foundation::{HANDLE, HWND};
use windows::Win32::Security::Cryptography::Catalog::{
    CryptCATAdminAcquireContext2, CryptCATAdminCalcHashFromFileHandle2, CryptCATAdminEnumCatalogFromHash,
    CryptCATAdminReleaseCatalogContext, CryptCATAdminReleaseContext, CryptCATCatalogInfoFromContext,
    CATALOG_INFO,
};
use windows::Win32::Security::Cryptography::{
    BCryptCreateHash, BCryptDestroyHash, BCryptFinishHash, BCryptHashData, CertGetNameStringW,
    BCRYPT_HASH_HANDLE, BCRYPT_SHA256_ALG_HANDLE, CERT_NAME_ISSUER_FLAG, CERT_NAME_SIMPLE_DISPLAY_TYPE,
};
use windows::Win32::Security::WinTrust::{
    WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData, WinVerifyTrust, WINTRUST_ACTION_GENERIC_VERIFY_V2,
    WINTRUST_CATALOG_INFO, WINTRUST_DATA, WINTRUST_DATA_0, WINTRUST_FILE_INFO, WTD_CACHE_ONLY_URL_RETRIEVAL,
    WTD_CHOICE_CATALOG, WTD_CHOICE_FILE, WTD_REVOCATION_CHECK_NONE, WTD_REVOKE_NONE, WTD_STATEACTION_CLOSE,
    WTD_STATEACTION_VERIFY, WTD_UI_NONE,
};

const TRUST_E_NOSIGNATURE: i32 = 0x800B0100_u32 as i32;
const TRUST_E_SUBJECT_FORM_UNKNOWN: i32 = 0x800B0003_u32 as i32;
const TRUST_E_PROVIDER_UNKNOWN: i32 = 0x800B0001_u32 as i32;

#[derive(Serialize, Default)]
pub struct Signature {
    /// "signed" (valid), "unsigned", or "invalid" (signed but it doesn't verify:
    /// modified file, untrusted or revoked certificate…)
    status: &'static str,
    /// who signed it (the certificate's subject), when there is a signature
    signer: String,
    /// who issued the signer's certificate
    issuer: String,
    /// signed through a system catalog rather than inside the file
    catalog: bool,
    /// why an invalid signature failed, as Windows words it
    error: String,
}

#[derive(Serialize, Default)]
pub struct FileInfo {
    path: String,
    exists: bool,
    size: u64,
    /// unix seconds (0 unknown)
    created: u64,
    modified: u64,
    file_version: String,
    product_version: String,
    product: String,
    description: String,
    company: String,
    copyright: String,
    original_name: String,
    /// "x64", "x86", "ARM64"… for executables, "" otherwise
    arch: String,
    signature: Signature,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn unix(t: std::io::Result<std::time::SystemTime>) -> u64 {
    t.ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs())
}

/// Machine type from the PE header, if the file is an executable image.
fn pe_arch(path: &str) -> String {
    let mut head = [0u8; 1024];
    let Ok(n) = std::fs::File::open(path).and_then(|mut f| f.read(&mut head)) else {
        return String::new();
    };
    if n < 0x40 || &head[..2] != b"MZ" {
        return String::new();
    }
    let pe = u32::from_le_bytes([head[0x3c], head[0x3d], head[0x3e], head[0x3f]]) as usize;
    if pe + 6 > n || &head[pe..pe + 4] != b"PE\0\0" {
        return String::new();
    }
    match u16::from_le_bytes([head[pe + 4], head[pe + 5]]) {
        0x8664 => "x64",
        0x014c => "x86",
        0xaa64 => "ARM64",
        0x01c4 => "ARM",
        _ => "",
    }
    .to_string()
}

fn cert_name(cert: *const windows::Win32::Security::Cryptography::CERT_CONTEXT, flags: u32) -> String {
    let mut buf = [0u16; 256];
    let n = unsafe { CertGetNameStringW(cert, CERT_NAME_SIMPLE_DISPLAY_TYPE, flags, None, Some(&mut buf)) };
    String::from_utf16_lossy(&buf[..(n as usize).saturating_sub(1)])
}

/// Runs WinVerifyTrust on `data` (file or catalog member), reads the signer
/// while the state is open, then closes it.
fn verify(data: &mut WINTRUST_DATA) -> (i32, String, String) {
    let mut action: GUID = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    data.dwUIChoice = WTD_UI_NONE;
    data.fdwRevocationChecks = WTD_REVOKE_NONE;
    data.dwProvFlags = WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_REVOCATION_CHECK_NONE;
    data.dwStateAction = WTD_STATEACTION_VERIFY;
    unsafe {
        let r = WinVerifyTrust(HWND::default(), &mut action, data as *mut _ as *mut _);
        let (mut signer, mut issuer) = (String::new(), String::new());
        let prov = WTHelperProvDataFromStateData(data.hWVTStateData);
        if !prov.is_null() {
            let sgnr = WTHelperGetProvSignerFromChain(prov, 0, false, 0);
            if !sgnr.is_null() && (*sgnr).csCertChain > 0 && !(*sgnr).pasCertChain.is_null() {
                let cert = (*(*sgnr).pasCertChain).pCert;
                if !cert.is_null() {
                    signer = cert_name(cert, 0);
                    issuer = cert_name(cert, CERT_NAME_ISSUER_FLAG);
                }
            }
        }
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        WinVerifyTrust(HWND::default(), &mut action, data as *mut _ as *mut _);
        (r, signer, issuer)
    }
}

fn embedded(path: &str) -> (i32, String, String) {
    let w = wide(path);
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(w.as_ptr()),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
        ..Default::default()
    };
    verify(&mut data)
}

/// The file's entry in a system catalog, verified; None when no catalog lists it.
fn catalog(path: &str) -> Option<(i32, String, String)> {
    let file = std::fs::File::open(path).ok()?;
    let handle = HANDLE(file.as_raw_handle());
    // newer catalogs hash with SHA-256, older ones with SHA-1
    for alg in [windows::core::w!("SHA256"), windows::core::w!("SHA1")] {
        unsafe {
            let mut admin = 0isize;
            if CryptCATAdminAcquireContext2(&mut admin, None, alg, None, None).is_err() {
                continue;
            }
            let mut len = 0u32;
            let _ = CryptCATAdminCalcHashFromFileHandle2(admin, handle, &mut len, None, None);
            let mut hash = vec![0u8; len as usize];
            let found = len > 0
                && CryptCATAdminCalcHashFromFileHandle2(admin, handle, &mut len, Some(hash.as_mut_ptr()), None)
                    .is_ok();
            let info = if found { CryptCATAdminEnumCatalogFromHash(admin, &hash, None, None) } else { 0 };
            let mut out = None;
            if info != 0 {
                let mut ci = CATALOG_INFO { cbStruct: std::mem::size_of::<CATALOG_INFO>() as u32, ..Default::default() };
                if CryptCATCatalogInfoFromContext(info, &mut ci, 0).is_ok() {
                    let tag = wide(&hash.iter().map(|b| format!("{b:02X}")).collect::<String>());
                    let member = wide(path);
                    let mut cat = WINTRUST_CATALOG_INFO {
                        cbStruct: std::mem::size_of::<WINTRUST_CATALOG_INFO>() as u32,
                        pcwszCatalogFilePath: PCWSTR(ci.wszCatalogFile.as_ptr()),
                        pcwszMemberTag: PCWSTR(tag.as_ptr()),
                        pcwszMemberFilePath: PCWSTR(member.as_ptr()),
                        hMemberFile: handle,
                        pbCalculatedFileHash: hash.as_mut_ptr(),
                        cbCalculatedFileHash: len,
                        hCatAdmin: admin,
                        ..Default::default()
                    };
                    let mut data = WINTRUST_DATA {
                        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
                        dwUnionChoice: WTD_CHOICE_CATALOG,
                        Anonymous: WINTRUST_DATA_0 { pCatalog: &mut cat },
                        ..Default::default()
                    };
                    out = Some(verify(&mut data));
                }
                let _ = CryptCATAdminReleaseCatalogContext(admin, info, 0);
            }
            let _ = CryptCATAdminReleaseContext(admin, 0);
            if out.is_some() {
                return out;
            }
        }
    }
    None
}

pub fn signature(path: &str) -> Signature {
    let (r, signer, issuer) = embedded(path);
    let (r, signer, issuer, catalog) = match r {
        TRUST_E_NOSIGNATURE | TRUST_E_SUBJECT_FORM_UNKNOWN | TRUST_E_PROVIDER_UNKNOWN => match catalog(path) {
            Some((r, s, i)) => (r, s, i, true),
            None => return Signature { status: "unsigned", ..Default::default() },
        },
        _ => (r, signer, issuer, false),
    };
    Signature {
        status: if r == 0 { "signed" } else { "invalid" },
        signer,
        issuer,
        catalog,
        error: if r == 0 { String::new() } else { windows::core::HRESULT(r).message() },
    }
}

pub fn info(path: &str) -> FileInfo {
    let meta = std::fs::metadata(path);
    let Ok(meta) = meta else {
        return FileInfo { path: path.to_string(), ..Default::default() };
    };
    let v = super::procinfo::version_fields(
        path,
        &[
            "FileVersion",
            "ProductVersion",
            "ProductName",
            "FileDescription",
            "CompanyName",
            "LegalCopyright",
            "OriginalFilename",
        ],
    );
    let mut v = v.into_iter();
    let mut next = || v.next().unwrap_or_default();
    FileInfo {
        path: path.to_string(),
        exists: true,
        size: meta.len(),
        created: unix(meta.created()),
        modified: unix(meta.modified()),
        file_version: next(),
        product_version: next(),
        product: next(),
        description: next(),
        company: next(),
        copyright: next(),
        original_name: next(),
        arch: pe_arch(path),
        signature: signature(path),
    }
}

/// SHA-256 of the whole file (what VirusTotal indexes), as lowercase hex.
pub fn sha256(path: &str) -> Result<String, String> {
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    unsafe {
        let mut h = BCRYPT_HASH_HANDLE::default();
        let st = BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &mut h, None, None, 0);
        if st.is_err() {
            return Err(format!("BCryptCreateHash {:#x}", st.0));
        }
        let mut buf = vec![0u8; 1 << 20];
        let result = loop {
            match f.read(&mut buf) {
                Ok(0) => {
                    let mut out = [0u8; 32];
                    let st = BCryptFinishHash(h, &mut out, 0);
                    break if st.is_ok() {
                        Ok(out.iter().map(|b| format!("{b:02x}")).collect())
                    } else {
                        Err(format!("BCryptFinishHash {:#x}", st.0))
                    };
                }
                Ok(n) => {
                    let st = BCryptHashData(h, &buf[..n], 0);
                    if st.is_err() {
                        break Err(format!("BCryptHashData {:#x}", st.0));
                    }
                }
                Err(e) => break Err(e.to_string()),
            }
        };
        let _ = BCryptDestroyHash(h);
        result
    }
}

#[cfg(test)]
mod tests {
    // system files: notepad is catalog-signed, explorer embedded-signed on most builds
    #[test]
    fn signatures_and_hash() {
        let windir = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        for f in ["explorer.exe", "System32\\notepad.exe", "System32\\drivers\\etc\\hosts"] {
            let p = format!("{windir}\\{f}");
            let i = super::info(&p);
            println!("{f}: {} {:?} {:?} cat={} arch={} v={}", i.signature.status, i.signature.signer, i.signature.issuer, i.signature.catalog, i.arch, i.file_version);
        }
        let h = super::sha256(&format!("{windir}\\System32\\drivers\\etc\\hosts")).unwrap();
        assert_eq!(h.len(), 64);
        println!("hosts sha256 {h}");
    }
}
