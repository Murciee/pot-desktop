use crate::config::save_now;
use log::{info, warn};
use tauri::{AppHandle, GlobalShortcutManager};

pub const RESTART_ARG: &str = "--pot-restart";

pub fn filter_restart_args<I, S>(args: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .map(|s| s.as_ref().to_string())
        .filter(|arg| arg != RESTART_ARG)
        .collect()
}

#[cfg(all(target_os = "windows", not(debug_assertions)))]
mod win_guard {
    use super::*;
    use crate::notify::notify_already_running;
    use once_cell::sync::{Lazy, OnceCell};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, CreateMutexW, OpenEventW, ReleaseMutex, SetEvent, WaitForSingleObject,
        EVENT_MODIFY_STATE, INFINITE,
    };

    const MUTEX_NAME: &str = "Local\\com.pot-app.desktop-single-instance-mutex";
    const NOTIFY_EVENT_NAME: &str = "Local\\com.pot-app.desktop-single-instance-notify";
    const RESTART_WAIT_MS: u32 = 5_000;
    const NORMAL_WAIT_MS: u32 = 250;
    const STARTUP_QUIET_WINDOW: Duration = Duration::from_secs(3);

    struct GuardHandles {
        mutex: isize,
        notify_event: isize,
    }

    static GUARD: Lazy<Mutex<Option<GuardHandles>>> = Lazy::new(|| Mutex::new(None));
    static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);
    static STARTED_AT: OnceCell<Instant> = OnceCell::new();

    pub fn acquire_or_exit() {
        let is_restart = std::env::args().skip(1).any(|arg| arg == RESTART_ARG);
        let wait_ms = if is_restart {
            RESTART_WAIT_MS
        } else {
            NORMAL_WAIT_MS
        };

        let mutex_name = HSTRING::from(MUTEX_NAME);
        let hmutex = match unsafe { CreateMutexW(None, true, &mutex_name) } {
            Ok(h) => h,
            Err(e) => {
                warn!("Failed to create single-instance mutex: {e}");
                return;
            }
        };

        let already_exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
        if already_exists {
            let wait_result = unsafe { WaitForSingleObject(hmutex, wait_ms) };
            if wait_result != WAIT_OBJECT_0 && wait_result != WAIT_ABANDONED {
                let notify_name = HSTRING::from(NOTIFY_EVENT_NAME);
                if let Ok(ev) = unsafe { OpenEventW(EVENT_MODIFY_STATE, false, &notify_name) } {
                    let _ = unsafe { SetEvent(ev) };
                    let _ = unsafe { CloseHandle(ev) };
                }
                let _ = unsafe { CloseHandle(hmutex) };
                std::process::exit(0);
            }
        }

        let notify_name = HSTRING::from(NOTIFY_EVENT_NAME);
        let notify_event = unsafe { CreateEventW(None, false, false, &notify_name) }
            .map(|h| h.0 as isize)
            .unwrap_or(0);

        let _ = STARTED_AT.set(Instant::now());
        SHUTTING_DOWN.store(false, Ordering::SeqCst);

        if let Ok(mut guard) = GUARD.lock() {
            *guard = Some(GuardHandles {
                mutex: hmutex.0 as isize,
                notify_event,
            });
        }
    }

    pub fn start_listener(app: AppHandle) {
        let notify_raw = match GUARD.lock() {
            Ok(guard) => guard.as_ref().map(|g| g.notify_event).unwrap_or(0),
            Err(_) => 0,
        };
        if notify_raw == 0 {
            return;
        }
        std::thread::spawn(move || loop {
            let wait_result =
                unsafe { WaitForSingleObject(HANDLE(notify_raw as *mut _), INFINITE) };
            if SHUTTING_DOWN.load(Ordering::SeqCst) {
                break;
            }
            if wait_result != WAIT_OBJECT_0 {
                break;
            }
            let elapsed_enough = STARTED_AT
                .get()
                .map(|started| started.elapsed() >= STARTUP_QUIET_WINDOW)
                .unwrap_or(true);
            if elapsed_enough {
                notify_already_running(&app);
            }
        });
    }

    pub fn release() {
        SHUTTING_DOWN.store(true, Ordering::SeqCst);
        let handles = GUARD.lock().ok().and_then(|mut g| g.take());
        if let Some(handles) = handles {
            if handles.notify_event != 0 {
                let ev = HANDLE(handles.notify_event as *mut _);
                let _ = unsafe { SetEvent(ev) };
                let _ = unsafe { CloseHandle(ev) };
            }
            if handles.mutex != 0 {
                let m = HANDLE(handles.mutex as *mut _);
                let _ = unsafe { ReleaseMutex(m) };
                let _ = unsafe { CloseHandle(m) };
            }
        }
    }
}

#[cfg(all(target_os = "windows", not(debug_assertions)))]
pub fn acquire_or_exit() {
    win_guard::acquire_or_exit();
}

#[cfg(not(all(target_os = "windows", not(debug_assertions))))]
pub fn acquire_or_exit() {}

#[cfg(all(target_os = "windows", not(debug_assertions)))]
pub fn start_listener(app: AppHandle) {
    win_guard::start_listener(app);
}

#[cfg(not(all(target_os = "windows", not(debug_assertions))))]
pub fn start_listener(_app: AppHandle) {}

#[cfg(all(target_os = "windows", not(debug_assertions)))]
pub fn release() {
    win_guard::release();
}

#[cfg(not(all(target_os = "windows", not(debug_assertions))))]
pub fn release() {}

pub fn restart_app(app: &AppHandle) {
    let _ = save_now();
    if let Err(e) = app.global_shortcut_manager().unregister_all() {
        warn!("Failed to unregister global shortcuts before restart: {e}");
    }
    info!("============== Restart App ==============");

    #[cfg(target_os = "windows")]
    {
        release();
        match std::env::current_exe() {
            Ok(exe) => {
                let mut args = filter_restart_args(std::env::args().skip(1));
                args.push(RESTART_ARG.to_string());
                if let Err(e) = std::process::Command::new(exe).args(&args).spawn() {
                    warn!("Failed to spawn restarted process: {e}");
                    app.restart();
                    return;
                }
                app.exit(0);
            }
            Err(e) => {
                warn!("Failed to locate current executable for restart: {e}");
                app.restart();
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        app.restart();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_restart_args_removes_existing_restart_flags() {
        let filtered = filter_restart_args(["--foo", "--pot-restart", "bar", "--pot-restart"]);
        assert_eq!(filtered, vec!["--foo", "bar"]);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_named_mutex_blocks_second_owner_until_released() {
        use std::time::{SystemTime, UNIX_EPOCH};
        use windows::core::HSTRING;
        use windows::Win32::Foundation::{
            CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, WAIT_OBJECT_0, WAIT_TIMEOUT,
        };
        use windows::Win32::System::Threading::{
            CreateMutexW, ReleaseMutex, WaitForSingleObject,
        };

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let name = HSTRING::from(format!(
            "Local\\pot-test-mutex-{}-{}",
            std::process::id(),
            nanos
        ));

        let first = unsafe { CreateMutexW(None, true, &name) }.unwrap();
        assert_ne!(unsafe { GetLastError() }, ERROR_ALREADY_EXISTS);

        // From a second thread, the mutex is already held and WaitForSingleObject times out.
        let name_clone = name.clone();
        let contended = std::thread::spawn(move || {
            let second = unsafe { CreateMutexW(None, true, &name_clone) }.unwrap();
            assert_eq!(unsafe { GetLastError() }, ERROR_ALREADY_EXISTS);
            let wait = unsafe { WaitForSingleObject(second, 50) };
            let _ = unsafe { CloseHandle(second) };
            wait
        })
        .join()
        .unwrap();
        assert_eq!(contended, WAIT_TIMEOUT);

        // Once the first owner releases the mutex, another thread can acquire it cleanly.
        let _ = unsafe { ReleaseMutex(first) };
        let acquired = std::thread::spawn(move || {
            let second = unsafe { CreateMutexW(None, true, &name) }.unwrap();
            let wait = unsafe { WaitForSingleObject(second, 100) };
            if wait == WAIT_OBJECT_0 {
                let _ = unsafe { ReleaseMutex(second) };
            }
            let _ = unsafe { CloseHandle(second) };
            wait
        })
        .join()
        .unwrap();
        assert_eq!(acquired, WAIT_OBJECT_0);

        let _ = unsafe { CloseHandle(first) };
    }
}
