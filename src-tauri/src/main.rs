// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod escpos_print;

use escpos_print::{
    list_os_printers,
    list_printers,
    print_raw_escpos_tcp,
    print_raw_escpos_windows,
    send_raw_to_os_spooler,
    PrintJobResult,
};

/// Backward-compatible alias that routes raw ESC/POS bytes directly to the OS RAW spooler.
#[tauri::command]
fn print_raw_esc_pos(printer_name: String, raw_bytes: Vec<u8>) -> Result<PrintJobResult, String> {
    send_raw_to_os_spooler(printer_name.trim(), &raw_bytes)
}

/// Print Estimate Memo / Kaccha slip text silently via OS RAW spooler.
#[tauri::command]
fn print_kaccha_silent(
    printer_name: Option<String>,
    content_text: String,
) -> Result<PrintJobResult, String> {
    let target_printer = printer_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "No thermal printer configured in Printer Setup.".to_string())?;

    let mut payload: Vec<u8> = Vec::new();
    // ESC @: Initialize printer
    payload.extend_from_slice(&[0x1B, 0x40]);
    // Character code table: PC437
    payload.extend_from_slice(&[0x1B, 0x74, 0x00]);
    // Strict printable ASCII bytes
    for b in content_text.bytes() {
        if b == b'\n' || b == b'\r' || (0x20..=0x7E).contains(&b) {
            payload.push(b);
        } else {
            payload.push(b' ');
        }
    }
    // Feed 4 lines & partial cut (GS V 66 3)
    payload.extend_from_slice(&[0x1B, 0x64, 0x04, 0x1D, 0x56, 0x42, 0x03]);

    send_raw_to_os_spooler(&target_printer, &payload)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            list_os_printers,
            list_printers,
            print_raw_escpos_windows,
            print_raw_escpos_tcp,
            print_raw_esc_pos,
            print_kaccha_silent
        ])
        .run(tauri::generate_context!())
        .expect("error while running MAS Desktop application");
}
