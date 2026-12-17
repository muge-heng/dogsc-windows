mod capture;
mod exporter;
mod performance;
mod window_affinity;

use std::sync::Mutex;
use tauri::{State, WebviewWindow};

struct AppState {
    detected_encoder: Mutex<String>,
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
        })
        .invoke_handler(tauri::generate_handler![
            list_capture_sources,
            set_exclude_from_capture,
            apply_performance_policy,
            get_system_resources,
            export_project_ffmpeg,
        ])
        .run(tauri::generate_context!())
        .expect("error while running DogSC Windows application");
}
