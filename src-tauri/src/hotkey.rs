use crate::config::{get, set};
use crate::window::{
    input_translate, last_translate_window, ocr_recognize, ocr_translate, overlay_hotkey,
    overlay_refresh_hotkey, selection_translate,
};
use crate::APP;
use log::{info, warn};
use std::time::Duration;
use tauri::{AppHandle, GlobalShortcutManager};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShortcutFailure {
    pub name: String,
    pub hotkey: String,
    pub error: String,
}

fn resolve_hotkey(name: &str, key: &str) -> String {
    if !key.is_empty() {
        return key.to_string();
    }
    match get(name) {
        Some(v) => v.as_str().unwrap_or_default().to_string(),
        None => {
            set(name, "");
            String::new()
        }
    }
}

fn register<F>(
    app_handle: &AppHandle,
    name: &str,
    handler: F,
    key: &str,
) -> Result<(), ShortcutFailure>
where
    F: Fn() + Send + 'static,
{
    let hotkey = resolve_hotkey(name, key);

    if !hotkey.is_empty() {
        match app_handle
            .global_shortcut_manager()
            .register(hotkey.as_str(), handler)
        {
            Ok(()) => {
                info!("Registered global shortcut: {} for {}", hotkey, name);
            }
            Err(e) => {
                warn!("Failed to register global shortcut: {} {:?}", hotkey, e);
                return Err(ShortcutFailure {
                    name: name.to_string(),
                    hotkey,
                    error: e.to_string(),
                });
            }
        };
    }
    Ok(())
}

/// Register all configured global shortcuts with brief retry for transient
/// conflicts (e.g. immediately after an update or app restart while the
/// previous process is still releasing OS resources).
pub fn register_all_shortcuts() -> Result<(), Vec<ShortcutFailure>> {
    let app_handle = APP.get().unwrap();
    let mut pending: Vec<(&str, fn())> = vec![
        ("hotkey_selection_translate", selection_translate),
        ("hotkey_input_translate", input_translate),
        ("hotkey_ocr_recognize", ocr_recognize),
        ("hotkey_ocr_translate", ocr_translate),
        ("hotkey_overlay_translate", overlay_hotkey),
        ("hotkey_overlay_refresh", overlay_refresh_hotkey),
        ("hotkey_last_window", last_translate_window),
    ];

    let max_attempts = 5;
    let mut last_failures: Vec<ShortcutFailure> = Vec::new();

    for attempt in 0..max_attempts {
        let mut retry_list: Vec<(&str, fn())> = Vec::new();
        last_failures.clear();

        for (name, handler) in pending {
            if let Err(failure) = register(app_handle, name, handler, "") {
                retry_list.push((name, handler));
                last_failures.push(failure);
            }
        }

        if retry_list.is_empty() {
            return Ok(());
        }

        pending = retry_list;
        if attempt + 1 < max_attempts {
            std::thread::sleep(Duration::from_millis(150));
        }
    }

    Err(last_failures)
}

#[tauri::command]
pub fn register_shortcut_by_frontend(name: &str, shortcut: &str) -> Result<(), String> {
    let app_handle = APP.get().unwrap();
    let result = match name {
        "hotkey_selection_translate" => register(
            app_handle,
            "hotkey_selection_translate",
            selection_translate,
            shortcut,
        ),
        "hotkey_input_translate" => register(
            app_handle,
            "hotkey_input_translate",
            input_translate,
            shortcut,
        ),
        "hotkey_ocr_recognize" => {
            register(app_handle, "hotkey_ocr_recognize", ocr_recognize, shortcut)
        }
        "hotkey_ocr_translate" => {
            register(app_handle, "hotkey_ocr_translate", ocr_translate, shortcut)
        }
        "hotkey_overlay_translate" => {
            register(app_handle, "hotkey_overlay_translate", overlay_hotkey, shortcut)
        }
        "hotkey_overlay_refresh" => register(
            app_handle,
            "hotkey_overlay_refresh",
            overlay_refresh_hotkey,
            shortcut,
        ),
        "hotkey_last_window" => register(
            app_handle,
            "hotkey_last_window",
            last_translate_window,
            shortcut,
        ),
        _ => Ok(()),
    };
    result.map_err(|failure| failure.error)
}
