mod capture;
mod exporter;
mod performance;
mod pointer_hook;
mod window_affinity;

use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, State, WebviewWindow, WindowEvent};

struct AppState {
    detected_encoder: Mutex<String>,
    active_recording: Mutex<Option<capture::ActiveRecordingSession>>,
}

#[tauri::command]
fn list_capture_sources() -> Vec<capture::CaptureSourceItem> {
    capture::enumerate_capture_sources()
}

#[tauri::command]
fn set_exclude_from_capture(window: WebviewWindow, exclude: bool) -> Result<bool, String> {
    window_affinity::set_window_capture_exclusion(&window, exclude)
}

#[tauri::command]
fn start_native_recording(
    app: AppHandle,
    state: State<'_, AppState>,
    source: capture::CaptureSourceItem,
    fps: u32,
    encoder: String,
) -> Result<bool, String> {
    let mut guard = state
        .active_recording
        .lock()
        .map_err(|_| "录制状态锁异常".to_string())?;
    if guard.is_some() {
        return Err("已有正在进行的录制任务".to_string());
    }
    let detected = state
        .detected_encoder
        .lock()
        .map(|s| s.clone())
        .unwrap_or_else(|_| "CPU libx264".to_string());

    let session = capture::start_native_capture(&app, &source, fps, &encoder, &detected)?;
    *guard = Some(session);
    Ok(true)
}

#[tauri::command]
fn stop_native_recording(
    state: State<'_, AppState>,
) -> Result<capture::FinishedRecordingPayload, String> {
    let mut guard = state
        .active_recording
        .lock()
        .map_err(|_| "录制状态锁异常".to_string())?;
    let session = guard.take().ok_or_else(|| "当前没有正在进行的录制".to_string())?;
    capture::stop_native_capture(session)
}

#[tauri::command]
fn list_recent_recordings(app: AppHandle) -> Vec<capture::RecentRecordingItem> {
    capture::list_recent_recordings(&app)
}

#[tauri::command]
fn load_recording_pointer_events(video_path: String) -> Vec<pointer_hook::NativePointerEvent> {
    capture::load_pointer_events_for_video(&video_path)
}

#[tauri::command]
fn open_editor_window(
    app: AppHandle,
    payload: Option<capture::FinishedRecordingPayload>,
) -> Result<(), String> {
    if let Some(editor) = app.get_webview_window("editor") {
        let _ = editor.show();
        let _ = editor.unminimize();
        let _ = editor.set_focus();
        if let Some(rec) = payload {
            let _ = editor.emit("load-recording", rec);
        }
    }
    if let Some(recorder) = app.get_webview_window("recorder") {
        let _ = recorder.hide();
    }
    Ok(())
}

#[tauri::command]
fn show_recorder_island(app: AppHandle) -> Result<(), String> {
    if let Some(recorder) = app.get_webview_window("recorder") {
        let _ = window_affinity::set_window_capture_exclusion(&recorder, true);
        let _ = recorder.show();
        let _ = recorder.set_focus();
    }
    Ok(())
}

#[tauri::command]
fn apply_performance_policy(
    priority: String,
    _max_threads: u32,
    _capture_fps: u32,
) -> Result<(), String> {
    performance::set_process_priority(&priority)
}

#[tauri::command]
fn get_system_resources(state: State<'_, AppState>) -> performance::NativeResourceStats {
    let enc = state
        .detected_encoder
        .lock()
        .map(|s| s.clone())
        .unwrap_or_else(|_| "Auto".to_string());
    performance::read_system_resources(&enc)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn export_project_ffmpeg(
    app: AppHandle,
    source_path: String,
    segments: Vec<exporter::ExportSegmentInput>,
    format: String,
    codec: String,
    resolution: String,
    fps: u32,
    quality: String,
    encoder: String,
    threads: u32,
    priority: String,
) -> Result<String, String> {
    let _ = performance::set_process_priority(&priority);
    exporter::run_ffmpeg_export(
        &app,
        &source_path,
        &segments,
        &format,
        &codec,
        &resolution,
        fps,
        &quality,
        &encoder,
        threads,
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let encoder = performance::probe_best_hardware_encoder();
    tauri::Builder::default()
        .manage(AppState {
            detected_encoder: Mutex::new(encoder),
            active_recording: Mutex::new(None),
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                let app = window.app_handle();
                let other_label = if window.label() == "recorder" {
                    "editor"
                } else {
                    "recorder"
                };
                let other_visible = app
                    .get_webview_window(other_label)
                    .and_then(|w| w.is_visible().ok())
                    .unwrap_or(false);
                if !other_visible {
                    app.exit(0);
                }
            }
        })
        .setup(|app| {
            // Position floating desktop recording island at bottom-center of primary monitor
            // and exclude it from Windows 11 screen capture immediately on startup.
            if let Some(recorder) = app.get_webview_window("recorder") {
                let _ = window_affinity::set_window_capture_exclusion(&recorder, true);
                if let Ok(Some(monitor)) = recorder.primary_monitor() {
                    let size = monitor.size();
                    let pos = monitor.position();
                    let scale = monitor.scale_factor();
                    let win_w = (700.0 * scale) as i32;
                    let win_h = (84.0 * scale) as i32;
                    let target_x = pos.x + (size.width as i32 - win_w) / 2;
                    let target_y = pos.y + size.height as i32 - win_h - (68.0 * scale) as i32;
                    let _ = recorder.set_position(PhysicalPosition::new(target_x, target_y));
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_capture_sources,
            set_exclude_from_capture,
            start_native_recording,
            stop_native_recording,
            list_recent_recordings,
            load_recording_pointer_events,
            open_editor_window,
            show_recorder_island,
            apply_performance_policy,
            get_system_resources,
            export_project_ffmpeg,
        ])
        .run(tauri::generate_context!())
        .expect("error while running DogSC Windows application");
}
