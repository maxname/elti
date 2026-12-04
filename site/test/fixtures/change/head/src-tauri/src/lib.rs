pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::sftp_list,
            commands::sftp_chmod,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
