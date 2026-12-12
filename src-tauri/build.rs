fn main() {
    println!("cargo:rerun-if-changed=app.manifest");

    let windows =
        tauri_build::WindowsAttributes::new().app_manifest(include_str!("app.manifest"));
    let attributes = tauri_build::Attributes::new()
        .windows_attributes(windows)
        .app_manifest(tauri_build::AppManifest::new().commands(&[
            "list_power_plans",
            "set_power_plan",
            "get_display_brightness",
            "set_display_brightness",
            "get_game_mode",
            "set_game_mode",
            "get_hags",
            "set_hags",
            "get_windows_updates_paused",
            "set_windows_updates_paused",
            "get_startup_apps",
            "disable_startup_app",
            "enable_startup_app",
            "toggle_startup_file",
            "get_power_timeouts",
            "set_power_timeouts",
            "get_fast_startup",
            "set_fast_startup",
            "ping_host",
            "list_printers",
            "list_printer_drivers",
            "install_printer",
            "list_devices",
            "save_device_catalog",
            "start_file_transfer",
            "stop_file_transfer",
            "set_file_transfer_minutes",
            "transfer_snapshot",
            "add_transfer_files",
            "open_transfer_folder",
            "resource_history",
            "get_processes",
            "set_resource_streaming",
            "get_process_icon",
            "terminate_process",
            "list_services",
            "start_service",
            "stop_service",
            "restart_service",
            "logs_bitlocker",
            "logs_snapshot",
            "battery_report",
            "power_history",
            "thermal_history",
            "recheck_thermals",
            "check_signatures",
            "log_action",
            "ai_chat",
            "ai_models",
            "save_markdown",
        ]));

    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}