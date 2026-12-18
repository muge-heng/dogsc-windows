mod agent_cli;
mod audio_capture;
mod capture;
mod exporter;
mod mcp_server;
mod performance;
mod pointer_hook;
mod window_affinity;

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, State, WebviewWindow, WindowEvent};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SelectedAreaPayload {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

struct AppState {
    detected_encoder: Mutex<String>,
    active_recording: Mutex<Option<capture::ActiveRecordingSession>>,
    active_export: Mutex<Option<exporter::FramePipeExportJob>>,
    mcp_server: Mutex<Option<mcp_server::McpServerHandle>>,
    active_cli: Mutex<Option<agent_cli::ActiveCliHandle>>,
}

#[tauri::command]
fn list_capture_sources() -> Vec<capture::CaptureSourceItem> {
    capture::enumerate_capture_sources()
}

#[tauri::command]
fn list_audio_devices() -> Vec<audio_capture::AudioDeviceInfo> {
    audio_capture::list_audio_devices()
}

#[tauri::command]
fn set_exclude_from_capture(window: WebviewWindow, exclude: bool) -> Result<bool, String> {
    window_affinity::set_window_capture_exclusion(&window, exclude)
}

#[tauri::command]
fn open_area_picker(app: AppHandle) -> Result<(), String> {
    if let Some(picker) = app.get_webview_window("area-picker") {
        let _ = window_affinity::set_window_capture_exclusion(&picker, true);
        let _ = picker.show();
        let _ = picker.set_focus();
    }
    Ok(())
}

#[tauri::command]
fn confirm_area_selection(app: AppHandle, area: SelectedAreaPayload) -> Result<(), String> {
    if let Some(picker) = app.get_webview_window("area-picker") {
        let _ = picker.hide();
    }
    if let Some(recorder) = app.get_webview_window("recorder") {
        let _ = recorder.emit("area-selected", area);
        let _ = recorder.show();
        let _ = recorder.set_focus();
    }
    Ok(())
}

#[tauri::command]
fn cancel_area_selection(app: AppHandle) -> Result<(), String> {
    if let Some(picker) = app.get_webview_window("area-picker") {
        let _ = picker.hide();
    }
    if let Some(recorder) = app.get_webview_window("recorder") {
        let _ = recorder.show();
        let _ = recorder.set_focus();
    }
    Ok(())
}

#[tauri::command]
fn start_native_recording(
    app: AppHandle,
    state: State<'_, AppState>,
    options: capture::RecordingOptions,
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

    let session = capture::start_native_capture(&app, &options, &detected)?;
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
    let session = guard
        .take()
        .ok_or_else(|| "当前没有正在进行的录制".to_string())?;
    capture::stop_native_capture(session)
}

#[tauri::command]
fn save_sidecar_webcam(video_path: String, base64_webm: String) -> Result<String, String> {
    capture::save_sidecar_webcam(&video_path, &base64_webm)
}

#[tauri::command]
fn extract_audio_for_asr(app: AppHandle, video_path: String) -> Result<String, String> {
    capture::extract_audio_for_asr(&app, &video_path)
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
fn start_window_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| format!("窗口拖拽失败: {}", e))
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
fn begin_frame_pipe_export(
    app: AppHandle,
    state: State<'_, AppState>,
    config: exporter::FramePipeExportConfig,
) -> Result<bool, String> {
    let _ = performance::set_process_priority(&config.priority);
    let mut guard = state
        .active_export
        .lock()
        .map_err(|_| "导出状态锁异常".to_string())?;
    if guard.is_some() {
        return Err("已有正在进行的导出任务".to_string());
    }
    let detected = state
        .detected_encoder
        .lock()
        .map(|s| s.clone())
        .unwrap_or_else(|_| "CPU libx264".to_string());
    let job = exporter::begin_frame_pipe_export(&app, &config, &detected)?;
    *guard = Some(job);
    Ok(true)
}

#[tauri::command]
fn push_export_frame(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data,
        _ => return Err("导出帧必须以原始二进制流传输".to_string()),
    };
    let mut guard = state
        .active_export
        .lock()
        .map_err(|_| "导出状态锁异常".to_string())?;
    let job = guard
        .as_mut()
        .ok_or_else(|| "当前没有活跃的导出任务".to_string())?;
    exporter::push_export_frame_raw(job, bytes)
}

#[tauri::command]
fn finish_frame_pipe_export(state: State<'_, AppState>) -> Result<String, String> {
    let mut guard = state
        .active_export
        .lock()
        .map_err(|_| "导出状态锁异常".to_string())?;
    let job = guard
        .take()
        .ok_or_else(|| "当前没有活跃的导出任务".to_string())?;
    exporter::finish_frame_pipe_export(job)
}

#[tauri::command]
fn export_audio_m4a(
    app: AppHandle,
    source_path: String,
    segments: Vec<exporter::ExportSegmentInput>,
    threads: u32,
    priority: String,
) -> Result<String, String> {
    let _ = performance::set_process_priority(&priority);
    exporter::run_ffmpeg_audio_export(&app, &source_path, &segments, threads)
}

#[tauri::command]
fn start_mcp_server(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<mcp_server::McpServerStatus, String> {
    let mut guard = state
        .mcp_server
        .lock()
        .map_err(|_| "MCP 状态锁异常".to_string())?;
    if guard.is_none() {
        let srv = mcp_server::McpServerHandle::start(app)?;
        *guard = Some(srv);
    }
    Ok(mcp_server::McpServerStatus {
        running: true,
        endpoint: format!("http://{}/mcp", mcp_server::MCP_BIND_ADDR),
    })
}

#[tauri::command]
fn stop_mcp_server(state: State<'_, AppState>) -> Result<mcp_server::McpServerStatus, String> {
    let mut guard = state
        .mcp_server
        .lock()
        .map_err(|_| "MCP 状态锁异常".to_string())?;
    if let Some(srv) = guard.take() {
        srv.stop();
    }
    Ok(mcp_server::McpServerStatus {
        running: false,
        endpoint: format!("http://{}/mcp", mcp_server::MCP_BIND_ADDR),
    })
}

#[tauri::command]
fn get_mcp_status(state: State<'_, AppState>) -> mcp_server::McpServerStatus {
    let running = state
        .mcp_server
        .lock()
        .map(|g| g.is_some())
        .unwrap_or(false);
    mcp_server::McpServerStatus {
        running,
        endpoint: format!("http://{}/mcp", mcp_server::MCP_BIND_ADDR),
    }
}


#[tauri::command]
fn save_project_file(video_path: String, project_json: String) -> Result<String, String> {
    capture::save_project_file(&video_path, &project_json)
}

#[tauri::command]
fn load_project_file(video_path: String) -> Option<String> {
    capture::load_project_file(&video_path)
}

#[tauri::command]
fn load_recording_markers(video_path: String) -> Vec<pointer_hook::NativeRecordingMarker> {
    capture::load_markers_for_video(&video_path)
}

#[tauri::command]
fn extract_audio_waveform(app: AppHandle, video_path: String, buckets: usize) -> Vec<f32> {
    capture::extract_audio_waveform(&app, &video_path, buckets)
}

#[tauri::command]
fn detect_audio_silences(
    app: AppHandle,
    video_path: String,
    noise_db: f64,
    min_duration: f64,
) -> Vec<capture::AudioSilenceRange> {
    capture::detect_audio_silences(&app, &video_path, noise_db, min_duration)
}

#[tauri::command]
fn toggle_memo_window(app: AppHandle) -> Result<bool, String> {
    if let Some(memo) = app.get_webview_window("memo") {
        let visible = memo.is_visible().unwrap_or(false);
        if visible {
            let _ = memo.hide();
            return Ok(false);
        } else {
            let _ = window_affinity::set_window_capture_exclusion(&memo, true);
            let _ = memo.show();
            let _ = memo.set_focus();
            return Ok(true);
        }
    }
    Ok(false)
}


#[tauri::command]
fn respond_mcp_tool_call(
    state: State<'_, AppState>,
    request_id: String,
    result: Option<serde_json::Value>,
    error: Option<String>,
) -> bool {
    if let Ok(guard) = state.mcp_server.lock() {
        if let Some(srv) = guard.as_ref() {
            return srv.resolve_pending(&request_id, result, error);
        }
    }
    false
}

#[tauri::command]
fn detect_agent_clis() -> Vec<agent_cli::AgentCliInfo> {
    agent_cli::detect_agent_clis()
}

#[tauri::command]
fn run_agent_cli_turn(
    app: AppHandle,
    state: State<'_, AppState>,
    request: agent_cli::AgentCliRunRequest,
) -> Result<bool, String> {
    // Ensure local MCP bridge is running before spawning the CLI agent
    {
        let mut mcp_guard = state
            .mcp_server
            .lock()
            .map_err(|_| "MCP 状态锁异常".to_string())?;
        if mcp_guard.is_none() {
            let srv = mcp_server::McpServerHandle::start(app.clone())?;
            *mcp_guard = Some(srv);
        }
    }
    // Stop any previous running CLI turn
    {
        let mut cli_guard = state
            .active_cli
            .lock()
            .map_err(|_| "CLI 状态锁异常".to_string())?;
        if let Some(prev) = cli_guard.take() {
            agent_cli::kill_child_process(&prev.child);
        }
        let handle = agent_cli::spawn_agent_cli_turn(app, request)?;
        *cli_guard = Some(handle);
    }
    Ok(true)
}

#[tauri::command]
fn stop_agent_cli_turn(state: State<'_, AppState>) -> Result<bool, String> {
    let mut cli_guard = state
        .active_cli
        .lock()
        .map_err(|_| "CLI 状态锁异常".to_string())?;
    if let Some(prev) = cli_guard.take() {
        agent_cli::kill_child_process(&prev.child);
        return Ok(true);
    }
    Ok(false)
}

pub fn run_mcp_stdio() {
    mcp_server::run_stdio_mcp_bridge();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let encoder = performance::probe_best_hardware_encoder();
    tauri::Builder::default()
        .manage(AppState {
            detected_encoder: Mutex::new(encoder),
            active_recording: Mutex::new(None),
            active_export: Mutex::new(None),
            mcp_server: Mutex::new(None),
            active_cli: Mutex::new(None),
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                if window.label() == "area-picker" || window.label() == "memo" {
                    api.prevent_close();
                    let _ = window.hide();
                    return;
                }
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
            if let Some(recorder) = app.get_webview_window("recorder") {
                let _ = window_affinity::set_window_capture_exclusion(&recorder, true);
                if let Ok(Some(monitor)) = recorder.primary_monitor() {
                    let size = monitor.size();
                    let pos = monitor.position();
                    let scale = monitor.scale_factor();
                    let win_w = (1080.0 * scale) as i32;
                    let win_h = (86.0 * scale) as i32;
                    let target_x = (pos.x + (size.width as i32 - win_w) / 2).max(pos.x);
                    let target_y = (pos.y + size.height as i32 - win_h - (68.0 * scale) as i32).max(pos.y);
                    let _ = recorder.set_position(PhysicalPosition::new(target_x, target_y));
                }
            }
            if let Some(picker) = app.get_webview_window("area-picker") {
                let _ = window_affinity::set_window_capture_exclusion(&picker, true);
            }
            if let Some(memo) = app.get_webview_window("memo") {
                let _ = window_affinity::set_window_capture_exclusion(&memo, true);
            }
            // Auto-start local MCP bridge (127.0.0.1:41739) so Claude Code / Codex / Antigravity CLI can connect immediately
            {
                let app_handle = app.handle().clone();
                if let Ok(mut guard) = app.state::<AppState>().mcp_server.lock() {
                    if guard.is_none() {
                        if let Ok(srv) = mcp_server::McpServerHandle::start(app_handle) {
                            *guard = Some(srv);
                        }
                    }
                };
            }
            // Background Win32 global hotkey watcher (Ctrl+Alt+R toggles recording from any app)
            #[cfg(target_os = "windows")]
            {
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    use windows::Win32::UI::Input::KeyboardAndMouse::{
                        GetAsyncKeyState, VK_CONTROL, VK_MENU,
                    };
                    let mut was_pressed = false;
                    loop {
                        let ctrl = unsafe { (GetAsyncKeyState(VK_CONTROL.0 as i32) as u16) & 0x8000 != 0 };
                        let alt = unsafe { (GetAsyncKeyState(VK_MENU.0 as i32) as u16) & 0x8000 != 0 };
                        let r_key = unsafe { (GetAsyncKeyState(0x52) as u16) & 0x8000 != 0 };
                        let pressed = ctrl && alt && r_key;
                        if pressed && !was_pressed {
                            if let Some(rec) = app_handle.get_webview_window("recorder") {
                                let _ = rec.show();
                                let _ = rec.emit("global-hotkey-record", ());
                            }
                        }
                        was_pressed = pressed;
                        std::thread::sleep(std::time::Duration::from_millis(50));
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_capture_sources,
            list_audio_devices,
            set_exclude_from_capture,
            open_area_picker,
            confirm_area_selection,
            cancel_area_selection,
            start_native_recording,
            stop_native_recording,
            save_sidecar_webcam,
            extract_audio_for_asr,
            list_recent_recordings,
            load_recording_pointer_events,
            load_recording_markers,
            save_project_file,
            load_project_file,
            toggle_memo_window,
            extract_audio_waveform,
            detect_audio_silences,
            open_editor_window,
            start_window_drag,
            show_recorder_island,
            apply_performance_policy,
            get_system_resources,
            begin_frame_pipe_export,
            push_export_frame,
            finish_frame_pipe_export,
            export_audio_m4a,
            start_mcp_server,
            stop_mcp_server,
            get_mcp_status,
            respond_mcp_tool_call,
            detect_agent_clis,
            run_agent_cli_turn,
            stop_agent_cli_turn,
        ])
        .run(tauri::generate_context!())
        .expect("error while running DogSC Windows application");
}
