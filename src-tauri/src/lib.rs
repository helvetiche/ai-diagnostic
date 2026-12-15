mod actions;
mod battery;
mod configure;
mod connection;
mod devices;
mod llm;
mod logs;
mod network;
mod power;
mod printer_status;
mod printers;
mod process_actions;
mod process_icons;
mod resources;
mod secrets;
mod services;
mod shell;
mod signatures;
mod thermal;
mod transfer;

use std::sync::Arc;

use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let state = Arc::new(resources::ResourceState::new());
            let thermal_state = Arc::new(thermal::ThermalState::new());
            let device_store = devices::DeviceStore::open(app.handle())
                .map_err(|error| format!("Device store failed: {error}"))?;
            app.manage(state.clone());
            app.manage(thermal_state.clone());
            app.manage(device_store);
            app.manage(transfer::TransferState::default());
            resources::spawn_sampler(app.handle().clone(), state.clone());
            thermal::spawn_sampler(app.handle().clone(), thermal_state, state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            configure::list_power_plans,
            configure::set_power_plan,
            configure::get_display_brightness,
            configure::set_display_brightness,
            configure::get_game_mode,
            configure::set_game_mode,
            configure::get_hags,
            configure::set_hags,
            configure::get_windows_updates_paused,
            configure::set_windows_updates_paused,
            configure::get_startup_apps,
            configure::disable_startup_app,
            configure::enable_startup_app,
            configure::toggle_startup_file,
            configure::get_power_timeouts,
            configure::set_power_timeouts,
            configure::get_fast_startup,
            configure::set_fast_startup,
            connection::ping_host,
            connection::list_printers,
            printers::list_printer_drivers,
            printers::install_printer,
            printer_status::printer_status,
            devices::list_devices,
            devices::save_device_catalog,
            transfer::start_file_transfer,
            transfer::stop_file_transfer,
            transfer::set_file_transfer_minutes,
            transfer::transfer_snapshot,
            transfer::add_transfer_files,
            transfer::open_transfer_folder,
            resources::resource_history,
            resources::get_processes,
            resources::set_resource_streaming,
            process_icons::get_process_icon,
            process_actions::terminate_process,
            services::list_services,
            services::start_service,
            services::stop_service,
            services::restart_service,
            logs::logs_bitlocker,
            logs::logs_snapshot,
            battery::battery_report,
            power::power_history,
            thermal::thermal_history,
            thermal::recheck_thermals,
            signatures::check_signatures,
            shell::review_shell_command,
            shell::run_shell_command,
            actions::log_action,
            secrets::ai_keys_load,
            secrets::ai_key_save,
            llm::ai_chat,
            llm::ai_models,
            llm::save_markdown,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
