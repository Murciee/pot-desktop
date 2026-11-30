// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backup;
mod clipboard;
mod cmd;
mod config;
mod error;
mod hotkey;
mod lang_detect;
mod notify;
mod screenshot;
mod server;
mod single_instance;
mod system_ocr;
mod tray;
mod updater;
mod window;

use backup::*;
use clipboard::*;
use cmd::*;
use config::*;
use hotkey::*;
use lang_detect::*;
use log::info;
use notify::*;
use once_cell::sync::OnceCell;
use screenshot::screenshot;
use server::*;
use std::sync::Mutex;
use system_ocr::*;
use tauri::Manager;
use tauri_plugin_log::LogTarget;
use tray::*;
use updater::{check_app_update, check_update, install_app_update, restart_app};
use window::config_window;
use window::open_config_window;
use window::restart_overlay_translate;
use window::save_config_window_geometry_now;
use window::get_overlay_state;
use window::refresh_overlay_state;
use window::set_overlay_busy;
use window::set_overlay_pinned;
use window::set_overlay_toolbar;
use window::sync_overlay_geometry;
use window::updater_window;

// Global AppHandle
pub static APP: OnceCell<tauri::AppHandle> = OnceCell::new();

// Text to be translated
pub struct StringWrapper(pub Mutex<String>);

fn main() {
    // Enforce atomic single-instance lock on Windows release builds BEFORE
    // Tauri initializes, closing the FindWindowW race in tauri-plugin-single-instance.
    single_instance::acquire_or_exit();

    let builder = tauri::Builder::default();
    #[cfg(not(target_os = "windows"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        notify_already_running(app);
    }));

    builder
        .plugin(
            tauri_plugin_log::Builder::default()
                .targets([LogTarget::LogDir, LogTarget::Stdout])
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![]),
        ))
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_fs_watch::init())
        .system_tray(tauri::SystemTray::new())
        .setup(|app| {
            info!("============== Start App ==============");
            #[cfg(target_os = "macos")]
            {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                let trusted =
                    macos_accessibility_client::accessibility::application_is_trusted_with_prompt();
                info!("MacOS Accessibility Trusted: {}", trusted);
            }
            // Global AppHandle
            APP.get_or_init(|| app.handle());
            // Init Config
            info!("Init Config Store");
            init_config(app);
            // Listen for duplicate launch notifications once config/language is ready
            single_instance::start_listener(app.handle());
            // Check First Run
            if is_first_run() {
                // Open Config Window
                info!("First Run, opening config window");
                config_window();
            }
            app.manage(StringWrapper(Mutex::new("".to_string())));
            // Update Tray Menu
            update_tray(app.app_handle(), "".to_string(), "".to_string());
            // Start http server
            start_server();
            // Register Global Shortcut
            if let Err(failures) = register_all_shortcuts() {
                notify_shortcut_failed(&app.handle(), &failures);
            }
            if get("proxy_enable")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
                && get("proxy_host")
                    .and_then(|v| v.as_str().map(|s| !s.is_empty()))
                    .unwrap_or(false)
            {
                let _ = set_proxy();
            }
            // Check Update
            check_update(app.handle());
            if get("translate_detect_engine")
                .and_then(|v| v.as_str().map(|s| s == "local"))
                .unwrap_or(false)
            {
                init_lang_detect();
            }
            let clipboard_monitor = get("clipboard_monitor")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            app.manage(ClipboardMonitorEnableWrapper(Mutex::new(
                clipboard_monitor.to_string(),
            )));
            start_clipboard_monitor(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            reload_store,
            get_config_path,
            save_config_store,
            get_text,
            cut_image,
            get_base64,
            get_overlay_base64,
            get_ocr_image_payload,
            capture_overlay_region,
            copy_img,
            system_ocr,
            system_ocr_boxes,
            analyze_overlay_image,
            get_overlay_state,
            set_overlay_pinned,
            set_overlay_busy,
            set_overlay_toolbar,
            sync_overlay_geometry,
            refresh_overlay_state,
            open_config_window,
            restart_overlay_translate,
            set_proxy,
            unset_proxy,
            run_binary,
            open_devtools,
            save_config_window_geometry_now,
            register_shortcut_by_frontend,
            update_tray,
            updater_window,
            check_app_update,
            install_app_update,
            restart_app,
            screenshot,
            lang_detect,
            webdav,
            local,
            install_plugin,
            font_list,
            aliyun
        ])
        .on_system_tray_event(tray_event_handler)
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        // 窗口关闭不退出
        .run(|_app_handle, event| match event {
            tauri::RunEvent::ExitRequested { api, .. } => {
                api.prevent_exit();
            }
            tauri::RunEvent::Exit => {
                single_instance::release();
            }
            _ => {}
        });
}
