mod gemini;
mod serial;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::default()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .manage(serial::SerialManager::default())
        .invoke_handler(tauri::generate_handler![
            gemini::get_bundled_gemini_api_key,
            gemini::gemini_check_status,
            serial::serial_list_ports,
            serial::serial_open,
            serial::serial_close,
            serial::serial_write,
            serial::serial_set_control_lines,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
