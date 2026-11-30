use crate::config::{get, set};
use crate::notify::notify_server_start_failed;
use crate::window::*;
use log::{info, warn};
use std::thread;
use std::time::Duration;
use tiny_http::{Request, Response, Server};

pub fn start_server() {
    let port = match get("server_port").and_then(|v| v.as_i64()) {
        Some(v) => v,
        None => {
            set("server_port", 60828);
            60828
        }
    };
    thread::spawn(move || {
        let mut server_opt = None;
        let mut last_err = String::new();
        for attempt in 0..6 {
            match Server::http(format!("127.0.0.1:{port}")) {
                Ok(v) => {
                    server_opt = Some(v);
                    break;
                }
                Err(e) => {
                    last_err = e.to_string();
                    if attempt < 5 {
                        thread::sleep(Duration::from_millis(200));
                    }
                }
            }
        }
        let server = match server_opt {
            Some(v) => v,
            None => {
                if let Some(app) = crate::APP.get() {
                    notify_server_start_failed(app, port);
                }
                warn!("Server start failed on port {}: {}", port, last_err);
                return;
            }
        };
        for request in server.incoming_requests() {
            http_handle(request);
        }
    });
}

fn http_handle(request: Request) {
    info!("Handle {} request", request.url());
    match request.url() {
        "/" => handle_translate(request),
        "/config" => handle_config(request),
        "/translate" => handle_translate(request),
        "/selection_translate" => handle_selection_translate(request),
        "/input_translate" => handle_input_translate(request),
        "/ocr_recognize" => handle_ocr_recognize(request),
        "/ocr_translate" => handle_ocr_translate(request),
        "/ocr_recognize?screenshot=false" => handle_ocr_recognize(request),
        "/ocr_translate?screenshot=false" => handle_ocr_translate(request),
        "/ocr_recognize?screenshot=true" => handle_ocr_recognize(request),
        "/ocr_translate?screenshot=true" => handle_ocr_translate(request),
        _ => warn!("Unknown request url: {}", request.url()),
    }
}

fn handle_config(request: Request) {
    // Window creation must happen on Tauri's main thread. Calling it from the
    // HTTP worker thread can deadlock while the event loop waits for the
    // window, leaving the request and the settings window stuck.
    if let Some(app) = crate::APP.get() {
        let app = app.clone();
        let _ = app.run_on_main_thread(|| config_window());
    }
    response_ok(request);
}

fn handle_translate(mut request: Request) {
    let mut content = String::new();
    request.as_reader().read_to_string(&mut content).unwrap();
    text_translate(content);
    response_ok(request);
}

fn handle_selection_translate(request: Request) {
    selection_translate();
    response_ok(request);
}

fn handle_input_translate(request: Request) {
    input_translate();
    response_ok(request);
}

fn handle_ocr_recognize(request: Request) {
    if request.url().ends_with("false") {
        recognize_window();
    } else {
        ocr_recognize();
    }
    response_ok(request);
}

fn handle_ocr_translate(request: Request) {
    if request.url().ends_with("false") {
        image_translate();
    } else {
        ocr_translate();
    }
    response_ok(request);
}

fn response_ok(request: Request) {
    let response = Response::from_string("ok");
    request.respond(response).unwrap();
}
