use crate::config::{get, save_now};
use crate::window::updater_window;
use log::{info, warn};
use once_cell::sync::Lazy;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::updater::UpdateResponse;
use tauri::Wry;

static PENDING_UPDATE: Lazy<Mutex<Option<UpdateResponse<Wry>>>> = Lazy::new(|| Mutex::new(None));
static INSTALL_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub should_update: bool,
    pub version: Option<String>,
    pub date: Option<String>,
    pub body: Option<String>,
}

struct InstallGuard<'a> {
    flag: &'a AtomicBool,
}

impl<'a> InstallGuard<'a> {
    fn try_acquire(flag: &'a AtomicBool) -> Option<Self> {
        flag.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| Self { flag })
    }
}

impl Drop for InstallGuard<'_> {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::SeqCst);
    }
}

fn store_pending_update(update: Option<UpdateResponse<Wry>>) {
    if let Ok(mut slot) = PENDING_UPDATE.lock() {
        *slot = update;
    }
}

fn take_pending_update() -> Option<UpdateResponse<Wry>> {
    PENDING_UPDATE.lock().ok().and_then(|mut slot| slot.take())
}

pub fn check_update(app_handle: tauri::AppHandle) {
    let enable = get("check_update")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    if enable {
        tauri::async_runtime::spawn(async move {
            // Always use `skip_events()` so Tauri does not accumulate hidden
            // `once_global("tauri://update-install", ...)` listeners across
            // repeated update checks, which previously caused multiple NSIS
            // installers (and multiple pot instances) to launch concurrently.
            match tauri::updater::builder(app_handle)
                .skip_events()
                .check()
                .await
            {
                Ok(update) => {
                    if update.is_update_available() {
                        info!("New version available: {}", update.latest_version());
                        store_pending_update(Some(update));
                        updater_window();
                    }
                }
                Err(e) => {
                    warn!("Failed to check update: {}", e);
                }
            }
        });
    }
}

#[tauri::command]
pub async fn check_app_update(app_handle: tauri::AppHandle) -> Result<UpdateCheckResult, String> {
    match tauri::updater::builder(app_handle)
        .skip_events()
        .check()
        .await
    {
        Ok(update) => {
            if update.is_update_available() {
                let info_result = UpdateCheckResult {
                    should_update: true,
                    version: Some(update.latest_version().to_string()),
                    date: update.date().map(|d| d.to_string()),
                    body: update.body().cloned(),
                };
                store_pending_update(Some(update));
                Ok(info_result)
            } else {
                store_pending_update(None);
                Ok(UpdateCheckResult {
                    should_update: false,
                    version: None,
                    date: None,
                    body: None,
                })
            }
        }
        Err(tauri::updater::Error::UpToDate) => {
            store_pending_update(None);
            Ok(UpdateCheckResult {
                should_update: false,
                version: None,
                date: None,
                body: None,
            })
        }
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub async fn install_app_update(app_handle: tauri::AppHandle) -> Result<bool, String> {
    let _guard = match InstallGuard::try_acquire(&INSTALL_IN_PROGRESS) {
        Some(g) => g,
        None => {
            info!("Update installation already in progress; ignoring duplicate trigger");
            return Ok(false);
        }
    };

    let _ = save_now();

    let update = match take_pending_update() {
        Some(u) => u,
        None => {
            let checked = tauri::updater::builder(app_handle)
                .skip_events()
                .check()
                .await
                .map_err(|e| e.to_string())?;
            if !checked.is_update_available() {
                return Ok(false);
            }
            checked
        }
    };

    let retry_copy = update.clone();
    match update.download_and_install().await {
        Ok(()) => Ok(true),
        Err(e) => {
            store_pending_update(Some(retry_copy));
            Err(e.to_string())
        }
    }
}

#[tauri::command]
pub fn restart_app(app_handle: tauri::AppHandle) {
    crate::single_instance::restart_app(&app_handle);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_guard_allows_only_one_concurrent_install() {
        let flag = AtomicBool::new(false);
        let first = InstallGuard::try_acquire(&flag);
        assert!(first.is_some());
        assert!(InstallGuard::try_acquire(&flag).is_none());
        drop(first);
        assert!(InstallGuard::try_acquire(&flag).is_some());
    }
}
