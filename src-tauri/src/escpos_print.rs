use serde::{Deserialize, Serialize};
use std::io::Write;
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrinterInfo {
    pub name: String,
    pub is_default: bool,
    pub is_online: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrintJobResult {
    pub success: bool,
    pub message: String,
    pub bytes_written: usize,
}

/// Enumerate installed OS printers (returns plain names, default printer first).
#[tauri::command]
pub fn list_os_printers() -> Result<Vec<String>, String> {
    let devices = enumerate_os_printers_internal()?;
    Ok(devices.into_iter().map(|d| d.name).collect())
}

/// Enumerate installed OS printers with metadata (backward-compatible struct shape).
#[tauri::command]
pub fn list_printers() -> Result<Vec<PrinterInfo>, String> {
    enumerate_os_printers_internal()
}

/// Send raw ESC/POS bytes directly to an OS printer spooler (Win32 RAW on Windows, `lp -o raw` on Unix/macOS).
#[tauri::command]
pub fn print_raw_escpos_windows(printer_name: String, data: Vec<u8>) -> Result<PrintJobResult, String> {
    send_raw_to_os_spooler(printer_name.trim(), &data)
}

/// Send raw ESC/POS bytes over LAN TCP (default port 9100) with short counter-safe timeouts.
#[tauri::command]
pub fn print_raw_escpos_tcp(ip: String, port: u16, data: Vec<u8>) -> Result<PrintJobResult, String> {
    let clean_ip = ip.trim();
    if clean_ip.is_empty() {
        return Err("Thermal LAN printer IP is required.".to_string());
    }
    if port == 0 {
        return Err("Thermal LAN printer port must be between 1 and 65535.".to_string());
    }
    if data.is_empty() {
        return Err("Cannot print an empty ESC/POS payload.".to_string());
    }

    let endpoint = format!("{}:{}", clean_ip, port);
    let addrs: Vec<_> = endpoint
        .to_socket_addrs()
        .map_err(|e| format!("Invalid printer endpoint '{}': {}", endpoint, e))?
        .collect();

    if addrs.is_empty() {
        return Err(format!("Could not resolve printer endpoint '{}'.", endpoint));
    }

    let connect_timeout = Duration::from_secs(3);
    let write_timeout = Duration::from_secs(5);
    let mut last_err: Option<std::io::Error> = None;

    for addr in addrs {
        match TcpStream::connect_timeout(&addr, connect_timeout) {
            Ok(mut stream) => {
                let _ = stream.set_write_timeout(Some(write_timeout));
                let _ = stream.set_read_timeout(Some(write_timeout));
                stream
                    .write_all(&data)
                    .map_err(|e| format!("Failed writing ESC/POS bytes to {}: {}", endpoint, e))?;
                stream
                    .flush()
                    .map_err(|e| format!("Failed flushing socket to {}: {}", endpoint, e))?;

                return Ok(PrintJobResult {
                    success: true,
                    message: format!("Sent {} raw ESC/POS bytes to {}", data.len(), endpoint),
                    bytes_written: data.len(),
                });
            }
            Err(err) => {
                last_err = Some(err);
            }
        }
    }

    Err(format!(
        "Unable to reach thermal printer at {}: {}",
        endpoint,
        last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "Connection failed".to_string())
    ))
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{PrintJobResult, PrinterInfo};
    use std::collections::HashSet;
    use std::ffi::{c_void, OsStr};
    use std::os::windows::ffi::OsStrExt;

    const PRINTER_ENUM_LOCAL: u32 = 0x0000_0002;
    const PRINTER_ENUM_CONNECTIONS: u32 = 0x0000_0004;

    #[repr(C)]
    #[allow(dead_code)]
    struct PrinterInfo4W {
        p_printer_name: *mut u16,
        p_server_name: *mut u16,
        attributes: u32,
    }

    #[repr(C)]
    #[allow(dead_code)]
    struct DocInfo1W {
        p_doc_name: *const u16,
        p_output_file: *const u16,
        p_datatype: *const u16,
    }

    #[link(name = "winspool")]
    extern "system" {
        fn EnumPrintersW(
            flags: u32,
            name: *const u16,
            level: u32,
            p_printer_enum: *mut u8,
            cb_buf: u32,
            pcb_needed: *mut u32,
            pc_returned: *mut u32,
        ) -> i32;

        fn GetDefaultPrinterW(psz_buffer: *mut u16, pcch_buffer: *mut u32) -> i32;

        fn OpenPrinterW(
            p_printer_name: *const u16,
            ph_printer: *mut *mut c_void,
            p_default: *const c_void,
        ) -> i32;

        fn ClosePrinter(h_printer: *mut c_void) -> i32;

        fn StartDocPrinterW(
            h_printer: *mut c_void,
            level: u32,
            p_doc_info: *const DocInfo1W,
        ) -> u32;

        fn EndDocPrinter(h_printer: *mut c_void) -> i32;
        fn StartPagePrinter(h_printer: *mut c_void) -> i32;
        fn EndPagePrinter(h_printer: *mut c_void) -> i32;

        fn WritePrinter(
            h_printer: *mut c_void,
            p_buf: *const u8,
            cb_buf: u32,
            pc_written: *mut u32,
        ) -> i32;
    }

    struct PrinterHandleGuard {
        handle: *mut c_void,
        doc_started: bool,
        page_started: bool,
    }

    impl Drop for PrinterHandleGuard {
        fn drop(&mut self) {
            unsafe {
                if self.page_started {
                    let _ = EndPagePrinter(self.handle);
                }
                if self.doc_started {
                    let _ = EndDocPrinter(self.handle);
                }
                if !self.handle.is_null() {
                    let _ = ClosePrinter(self.handle);
                }
            }
        }
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        let mut wide: Vec<u16> = OsStr::new(s).encode_wide().collect();
        wide.push(0);
        wide
    }

    unsafe fn read_wide_cstr(ptr: *const u16) -> Option<String> {
        if ptr.is_null() {
            return None;
        }
        let mut len = 0usize;
        while len < 4096 && *ptr.add(len) != 0 {
            len += 1;
        }
        if len == 0 {
            return None;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        Some(String::from_utf16_lossy(slice))
    }

    fn get_default_printer_name() -> Option<String> {
        let mut len: u32 = 0;
        unsafe {
            let _ = GetDefaultPrinterW(std::ptr::null_mut(), &mut len);
            if len == 0 {
                return None;
            }
            let mut buf = vec![0u16; len as usize];
            if GetDefaultPrinterW(buf.as_mut_ptr(), &mut len) == 0 {
                return None;
            }
            let nul_pos = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            let name = String::from_utf16_lossy(&buf[..nul_pos]).trim().to_string();
            if name.is_empty() {
                None
            } else {
                Some(name)
            }
        }
    }

    pub fn enumerate_os_printers() -> Result<Vec<PrinterInfo>, String> {
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let mut needed: u32 = 0;
        let mut returned: u32 = 0;

        unsafe {
            let _ = EnumPrintersW(
                flags,
                std::ptr::null(),
                4,
                std::ptr::null_mut(),
                0,
                &mut needed,
                &mut returned,
            );
        }

        if needed == 0 {
            return Ok(Vec::new());
        }

        // Allocate 8-byte aligned storage so PRINTER_INFO_4W pointers satisfy alignment on 64-bit Windows.
        let word_count = ((needed as usize) + 7) / 8;
        let mut aligned_buf = vec![0u64; word_count];
        let buf_bytes = (aligned_buf.len() * std::mem::size_of::<u64>()) as u32;

        let ok = unsafe {
            EnumPrintersW(
                flags,
                std::ptr::null(),
                4,
                aligned_buf.as_mut_ptr() as *mut u8,
                buf_bytes,
                &mut needed,
                &mut returned,
            )
        };

        if ok == 0 {
            return Err(format!(
                "EnumPrintersW failed: {}",
                std::io::Error::last_os_error()
            ));
        }

        let default_name = get_default_printer_name();
        let mut seen = HashSet::new();
        let mut printers = Vec::new();

        let entries = unsafe {
            std::slice::from_raw_parts(
                aligned_buf.as_ptr() as *const PrinterInfo4W,
                returned as usize,
            )
        };

        for info in entries {
            if let Some(name) = unsafe { read_wide_cstr(info.p_printer_name) } {
                let key = name.to_lowercase();
                if seen.insert(key) {
                    let is_default = default_name
                        .as_ref()
                        .map(|d| d.eq_ignore_ascii_case(&name))
                        .unwrap_or(false);
                    printers.push(PrinterInfo {
                        name,
                        is_default,
                        is_online: true,
                    });
                }
            }
        }

        printers.sort_by(|a, b| {
            b.is_default
                .cmp(&a.is_default)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        Ok(printers)
    }

    pub fn send_raw_to_spooler(printer_name: &str, data: &[u8]) -> Result<PrintJobResult, String> {
        if printer_name.is_empty() {
            return Err("Windows printer name is required.".to_string());
        }
        if data.is_empty() {
            return Err("Cannot print an empty ESC/POS payload.".to_string());
        }

        let printer_w = to_wide_null(printer_name);
        let doc_name_w = to_wide_null("MAS ESC/POS Receipt");
        let datatype_w = to_wide_null("RAW");

        let mut handle: *mut c_void = std::ptr::null_mut();
        let open_ok = unsafe { OpenPrinterW(printer_w.as_ptr(), &mut handle, std::ptr::null()) };
        if open_ok == 0 || handle.is_null() {
            return Err(format!(
                "OpenPrinterW failed for '{}': {}",
                printer_name,
                std::io::Error::last_os_error()
            ));
        }

        let mut guard = PrinterHandleGuard {
            handle,
            doc_started: false,
            page_started: false,
        };

        let doc_info = DocInfo1W {
            p_doc_name: doc_name_w.as_ptr(),
            p_output_file: std::ptr::null(),
            p_datatype: datatype_w.as_ptr(),
        };

        let job_id = unsafe { StartDocPrinterW(guard.handle, 1, &doc_info) };
        if job_id == 0 {
            return Err(format!(
                "StartDocPrinterW failed for '{}': {}",
                printer_name,
                std::io::Error::last_os_error()
            ));
        }
        guard.doc_started = true;

        if unsafe { StartPagePrinter(guard.handle) } == 0 {
            return Err(format!(
                "StartPagePrinter failed for '{}': {}",
                printer_name,
                std::io::Error::last_os_error()
            ));
        }
        guard.page_started = true;

        let mut total_written = 0usize;
        while total_written < data.len() {
            let chunk_len = std::cmp::min(data.len() - total_written, u32::MAX as usize) as u32;
            let mut written: u32 = 0;
            let write_ok = unsafe {
                WritePrinter(
                    guard.handle,
                    data[total_written..].as_ptr(),
                    chunk_len,
                    &mut written,
                )
            };
            if write_ok == 0 {
                return Err(format!(
                    "WritePrinter failed for '{}': {}",
                    printer_name,
                    std::io::Error::last_os_error()
                ));
            }
            if written == 0 {
                return Err(format!(
                    "WritePrinter wrote 0 bytes to '{}' before job completion.",
                    printer_name
                ));
            }
            total_written += written as usize;
        }

        if unsafe { EndPagePrinter(guard.handle) } == 0 {
            return Err(format!(
                "EndPagePrinter failed for '{}': {}",
                printer_name,
                std::io::Error::last_os_error()
            ));
        }
        guard.page_started = false;

        if unsafe { EndDocPrinter(guard.handle) } == 0 {
            return Err(format!(
                "EndDocPrinter failed for '{}': {}",
                printer_name,
                std::io::Error::last_os_error()
            ));
        }
        guard.doc_started = false;

        Ok(PrintJobResult {
            success: true,
            message: format!(
                "Spooler job #{} sent {} RAW ESC/POS bytes to '{}'",
                job_id, total_written, printer_name
            ),
            bytes_written: total_written,
        })
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    use super::{PrintJobResult, PrinterInfo};
    use std::io::Write;
    use std::process::{Command, Stdio};

    pub fn enumerate_os_printers() -> Result<Vec<PrinterInfo>, String> {
        let output = Command::new("lpstat")
            .arg("-p")
            .output()
            .map_err(|e| format!("Failed to invoke lpstat: {}", e))?;

        let text = String::from_utf8_lossy(&output.stdout);
        let mut printers = Vec::new();
        for line in text.lines() {
            if let Some(rest) = line.strip_prefix("printer ") {
                if let Some(name) = rest.split_whitespace().next() {
                    printers.push(PrinterInfo {
                        name: name.to_string(),
                        is_default: printers.is_empty(),
                        is_online: !line.contains("disabled"),
                    });
                }
            }
        }
        Ok(printers)
    }

    pub fn send_raw_to_spooler(printer_name: &str, data: &[u8]) -> Result<PrintJobResult, String> {
        if printer_name.is_empty() {
            return Err("Printer name is required.".to_string());
        }
        if data.is_empty() {
            return Err("Cannot print an empty ESC/POS payload.".to_string());
        }

        let mut child = Command::new("lp")
            .arg("-d")
            .arg(printer_name)
            .arg("-o")
            .arg("raw")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to invoke lp: {}", e))?;

        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(data)
                .map_err(|e| format!("Failed piping ESC/POS bytes to lp: {}", e))?;
        }

        let status = child
            .wait()
            .map_err(|e| format!("Failed waiting on lp process: {}", e))?;

        if !status.success() {
            return Err(format!("lp exited with status {}", status));
        }

        Ok(PrintJobResult {
            success: true,
            message: format!("Piped {} raw ESC/POS bytes to {}", data.len(), printer_name),
            bytes_written: data.len(),
        })
    }
}

fn enumerate_os_printers_internal() -> Result<Vec<PrinterInfo>, String> {
    platform::enumerate_os_printers()
}

pub fn send_raw_to_os_spooler(printer_name: &str, data: &[u8]) -> Result<PrintJobResult, String> {
    platform::send_raw_to_spooler(printer_name, data)
}
