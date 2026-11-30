use crate::config::get;
use crate::hotkey::ShortcutFailure;
use log::warn;
use tauri::api::notification::Notification;
use tauri::AppHandle;

pub fn normalize_locale_tag(tag: &str) -> String {
    let lower = tag.trim().to_ascii_lowercase().replace('-', "_");
    if lower.is_empty() {
        return "en".to_string();
    }
    if lower == "zh_cn"
        || lower == "zh_sg"
        || lower.starts_with("zh_hans")
        || lower.starts_with("zh_cn")
    {
        return "zh_cn".to_string();
    }
    if lower == "zh_tw"
        || lower == "zh_hk"
        || lower == "zh_mo"
        || lower.starts_with("zh_hant")
        || lower.starts_with("zh_tw")
        || lower.starts_with("zh_hk")
    {
        return "zh_tw".to_string();
    }
    if lower == "zh" {
        return "zh_cn".to_string();
    }
    if lower.starts_with("ja") {
        return "ja".to_string();
    }
    if lower.starts_with("ko") {
        return "ko".to_string();
    }
    if lower.starts_with("fr") {
        return "fr".to_string();
    }
    if lower.starts_with("de") {
        return "de".to_string();
    }
    if lower.starts_with("ru") {
        return "ru".to_string();
    }
    if lower.starts_with("pt_br") {
        return "pt_br".to_string();
    }
    if lower.starts_with("pt") {
        return "pt_pt".to_string();
    }
    if lower.starts_with("fa") {
        return "fa".to_string();
    }
    if lower.starts_with("uk") {
        return "uk".to_string();
    }
    if lower.starts_with("es") {
        return "es".to_string();
    }
    if lower.starts_with("it") {
        return "it".to_string();
    }
    if lower.starts_with("en") {
        return "en".to_string();
    }
    lower
}

#[cfg(target_os = "windows")]
fn system_language() -> String {
    if let Ok(langs) = windows::Globalization::ApplicationLanguages::Languages() {
        if let Ok(first) = langs.GetAt(0) {
            let tag = first.to_string_lossy();
            if !tag.is_empty() {
                return normalize_locale_tag(&tag);
            }
        }
    }
    "en".to_string()
}

#[cfg(not(target_os = "windows"))]
fn system_language() -> String {
    for key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.split('.').next().unwrap_or("").trim();
            if !trimmed.is_empty() && trimmed != "C" && trimmed != "POSIX" {
                return normalize_locale_tag(trimmed);
            }
        }
    }
    "en".to_string()
}

pub fn current_language() -> String {
    if let Some(lang) = get("app_language")
        .and_then(|v| v.as_str().map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
    {
        return normalize_locale_tag(&lang);
    }
    system_language()
}

pub fn already_running_message(lang: &str) -> (&'static str, &'static str) {
    match lang {
        "zh_cn" => (
            "程序已在运行，请勿重复启动",
            "pot 已在后台运行，请从系统托盘打开。",
        ),
        "zh_tw" => (
            "程式已在執行，請勿重複啟動",
            "pot 已在背景執行，請從系統匣開啟。",
        ),
        "ja" => (
            "プログラムはすでに実行中です",
            "pot はバックグラウンドで実行中です。システムトレイから開いてください。",
        ),
        "ko" => (
            "프로그램이 이미 실행 중입니다",
            "pot이 이미 백그라운드에서 실행 중입니다. 시스템 트레이에서 열어주세요.",
        ),
        _ => (
            "Pot is already running",
            "Pot is already running in the background. Please open it from the system tray.",
        ),
    }
}

pub fn shortcut_display_name(lang: &str, key_name: &str) -> &'static str {
    match (lang, key_name) {
        ("zh_cn", "hotkey_selection_translate") => "划词翻译",
        ("zh_cn", "hotkey_input_translate") => "输入翻译",
        ("zh_cn", "hotkey_ocr_recognize") => "文字识别",
        ("zh_cn", "hotkey_ocr_translate") => "截图翻译",
        ("zh_cn", "hotkey_overlay_translate") => "覆盖翻译",
        ("zh_cn", "hotkey_overlay_refresh") => "刷新覆盖翻译",
        ("zh_cn", "hotkey_last_window") => "打开上次窗口",

        ("zh_tw", "hotkey_selection_translate") => "劃詞翻譯",
        ("zh_tw", "hotkey_input_translate") => "輸入翻譯",
        ("zh_tw", "hotkey_ocr_recognize") => "文字識別",
        ("zh_tw", "hotkey_ocr_translate") => "截圖翻譯",
        ("zh_tw", "hotkey_overlay_translate") => "覆蓋翻譯",
        ("zh_tw", "hotkey_overlay_refresh") => "重新整理覆蓋翻譯",
        ("zh_tw", "hotkey_last_window") => "開啟上次視窗",

        ("ja", "hotkey_selection_translate") => "選択翻訳",
        ("ja", "hotkey_input_translate") => "入力翻訳",
        ("ja", "hotkey_ocr_recognize") => "文字認識",
        ("ja", "hotkey_ocr_translate") => "スクリーンショット翻訳",
        ("ja", "hotkey_overlay_translate") => "オーバーレイ翻訳",
        ("ja", "hotkey_overlay_refresh") => "オーバーレイ翻訳を更新",
        ("ja", "hotkey_last_window") => "前回のウィンドウを開く",

        ("ko", "hotkey_selection_translate") => "선택 번역",
        ("ko", "hotkey_input_translate") => "입력 번역",
        ("ko", "hotkey_ocr_recognize") => "문자 인식",
        ("ko", "hotkey_ocr_translate") => "스크린샷 번역",
        ("ko", "hotkey_overlay_translate") => "오버레이 번역",
        ("ko", "hotkey_overlay_refresh") => "오버레이 번역 새로고침",
        ("ko", "hotkey_last_window") => "이전 창 열기",

        (_, "hotkey_selection_translate") => "Selection Translate",
        (_, "hotkey_input_translate") => "Input Translate",
        (_, "hotkey_ocr_recognize") => "OCR Recognize",
        (_, "hotkey_ocr_translate") => "OCR Translate",
        (_, "hotkey_overlay_translate") => "Overlay Translate",
        (_, "hotkey_overlay_refresh") => "Refresh Overlay Translate",
        (_, "hotkey_last_window") => "Last Window",
        _ => "Shortcut",
    }
}

pub fn shortcut_failed_message(lang: &str, failures: &[ShortcutFailure]) -> (String, String) {
    let separator = match lang {
        "zh_cn" | "zh_tw" | "ja" => "、",
        _ => ", ",
    };
    let items: Vec<String> = failures
        .iter()
        .map(|f| {
            let label = shortcut_display_name(lang, &f.name);
            if f.hotkey.is_empty() {
                label.to_string()
            } else {
                format!("{label} ({})", f.hotkey)
            }
        })
        .collect();
    let list = items.join(separator);

    match lang {
        "zh_cn" => (
            "全局快捷键注册失败".to_string(),
            format!("以下快捷键可能已被其他程序占用，请在偏好设置中修改：{list}"),
        ),
        "zh_tw" => (
            "全域快速鍵註冊失敗".to_string(),
            format!("以下快速鍵可能已被其他程式佔用，請在偏好設定中修改：{list}"),
        ),
        "ja" => (
            "グローバルショートカットの登録に失敗しました".to_string(),
            format!("次のショートカットは他のアプリで使用されている可能性があります。設定から変更してください：{list}"),
        ),
        "ko" => (
            "전역 단축키 등록 실패".to_string(),
            format!("다음 단축키가 다른 프로그램에서 이미 사용 중일 수 있습니다. 설정에서 변경해 주세요: {list}"),
        ),
        _ => (
            "Failed to register global shortcut".to_string(),
            format!(
                "The following shortcuts may already be in use by another app. Please change them in Config: {list}"
            ),
        ),
    }
}

pub fn server_start_failed_message(lang: &str, port: i64) -> (String, String) {
    match lang {
        "zh_cn" => (
            "本地服务启动失败".to_string(),
            format!("端口 {port} 可能已被占用，请在偏好设置中修改服务端口后重启应用。"),
        ),
        "zh_tw" => (
            "本機服務啟動失敗".to_string(),
            format!("連接埠 {port} 可能已被佔用，請在偏好設定中修改服務連接埠後重新啟動應用。"),
        ),
        "ja" => (
            "ローカルサーバーの起動に失敗しました".to_string(),
            format!("ポート {port} はすでに使用されている可能性があります。設定でサーバーポートを変更して再起動してください。"),
        ),
        "ko" => (
            "로컬 서버 시작 실패".to_string(),
            format!("포트 {port}가 이미 사용 중일 수 있습니다. 설정에서 서버 포트를 변경한 후 앱을 다시 시작하세요."),
        ),
        _ => (
            "Failed to start local server".to_string(),
            format!(
                "Port {port} may already be in use. Please change the server port in Config and restart the application."
            ),
        ),
    }
}

fn show_notification(app: &AppHandle, title: &str, body: &str) {
    let identifier = app.config().tauri.bundle.identifier.clone();
    if let Err(e) = Notification::new(identifier)
        .title(title)
        .body(body)
        .icon("pot")
        .show()
    {
        warn!("Failed to display system notification ({title}): {e}");
    }
}

#[cfg_attr(all(target_os = "windows", debug_assertions), allow(dead_code))]
pub fn notify_already_running(app: &AppHandle) {
    let lang = current_language();
    let (title, body) = already_running_message(&lang);
    show_notification(app, title, body);
}

pub fn notify_shortcut_failed(app: &AppHandle, failures: &[ShortcutFailure]) {
    let lang = current_language();
    let (title, body) = shortcut_failed_message(&lang, failures);
    show_notification(app, &title, &body);
}

pub fn notify_server_start_failed(app: &AppHandle, port: i64) {
    let lang = current_language();
    let (title, body) = server_start_failed_message(&lang, port);
    show_notification(app, &title, &body);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_locale_tags_to_supported_codes() {
        assert_eq!(normalize_locale_tag("zh-CN"), "zh_cn");
        assert_eq!(normalize_locale_tag("zh-Hans-CN"), "zh_cn");
        assert_eq!(normalize_locale_tag("zh_cn"), "zh_cn");
        assert_eq!(normalize_locale_tag("zh-TW"), "zh_tw");
        assert_eq!(normalize_locale_tag("zh-Hant-HK"), "zh_tw");
        assert_eq!(normalize_locale_tag("en-US"), "en");
        assert_eq!(normalize_locale_tag("ja-JP"), "ja");
        assert_eq!(normalize_locale_tag("ko-KR"), "ko");
        assert_eq!(normalize_locale_tag(""), "en");
    }

    #[test]
    fn zh_cn_notifications_are_fully_localized() {
        let (title, body) = already_running_message("zh_cn");
        assert!(title.contains("程序已在运行"));
        assert!(body.contains("系统托盘"));

        let failures = vec![
            ShortcutFailure {
                name: "hotkey_selection_translate".to_string(),
                hotkey: "Alt+Q".to_string(),
                error: "already registered".to_string(),
            },
            ShortcutFailure {
                name: "hotkey_overlay_translate".to_string(),
                hotkey: "Alt+W".to_string(),
                error: "already registered".to_string(),
            },
        ];
        let (title, body) = shortcut_failed_message("zh_cn", &failures);
        assert_eq!(title, "全局快捷键注册失败");
        assert!(body.contains("划词翻译 (Alt+Q)"));
        assert!(body.contains("覆盖翻译 (Alt+W)"));
        assert!(!body.contains("hotkey_selection_translate"));
        assert!(!body.contains("already registered"));

        let (title, body) = server_start_failed_message("zh_cn", 60828);
        assert_eq!(title, "本地服务启动失败");
        assert!(body.contains("60828"));
    }

    #[test]
    fn english_notifications_remain_clear() {
        let (title, body) = already_running_message("en");
        assert_eq!(title, "Pot is already running");
        assert!(body.contains("system tray"));

        let (title, body) = server_start_failed_message("en", 60828);
        assert_eq!(title, "Failed to start local server");
        assert!(body.contains("60828"));
    }
}
