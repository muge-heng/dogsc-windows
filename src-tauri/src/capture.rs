use crate::pointer_hook::{GlobalPointerRecorder, NativePointerEvent};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSourceItem {
    pub id: String,
    pub name: String,
    pub kind: String, // "display" | "window"
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishedRecordingPayload {
    pub name: String,
    pub video_path: String,
    pub duration: f64,
    pub pointer_events: Vec<NativePointerEvent>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentRecordingItem {
    pub name: String,
    pub video_path: String,
    pub size_mb: f64,
    pub created_ts: u64,
}

pub struct ActiveRecordingSession {
    child: Child,
    pointer_recorder: GlobalPointerRecorder,
    output_path: PathBuf,
    display_name: String,
    started_at: Instant,
}

/// Resolves bundled `bin/ffmpeg.exe` inside the installed Tauri app first, then exe dir, then PATH.
pub fn resolve_ffmpeg_binary(app: &AppHandle) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("bin").join("ffmpeg.exe");
        if bundled.exists() {
            return bundled;
        }
        let bundled_flat = res_dir.join("ffmpeg.exe");
        if bundled_flat.exists() {
            return bundled_flat;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("bin").join("ffmpeg.exe");
            if sibling.exists() {
                return sibling;
            }
            let flat = dir.join("ffmpeg.exe");
            if flat.exists() {
                return flat;
            }
        }
    }
    PathBuf::from("ffmpeg")
}

pub fn recordings_directory(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .video_dir()
        .map(|d| d.join("DogSC"))
        .or_else(|_| app.path().app_local_data_dir().map(|d| d.join("recordings")))
        .unwrap_or_else(|_| std::env::temp_dir().join("DogSC"));
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn enumerate_capture_sources() -> Vec<CaptureSourceItem> {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::{BOOL, LPARAM, RECT};
        use windows::Win32::Graphics::Gdi::{
            EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowRect, GetWindowTextLengthW, GetWindowTextW, IsWindowVisible,
        };

        let mut sources: Vec<CaptureSourceItem> = Vec::new();

        unsafe extern "system" fn monitor_cb(
            hmon: HMONITOR,
            _hdc: HDC,
            _rect: *mut RECT,
            lparam: LPARAM,
        ) -> BOOL {
            let list = &mut *(lparam.0 as *mut Vec<CaptureSourceItem>);
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if GetMonitorInfoW(hmon, &mut info).as_bool() {
                let r = info.rcMonitor;
                let w = (r.right - r.left).max(640);
                let h = (r.bottom - r.top).max(480);
                let idx = list.len() + 1;
                let is_primary = (info.dwFlags & 1) != 0;
                list.push(CaptureSourceItem {
                    id: format!("display-{}", idx),
                    name: if is_primary {
                        format!("主显示器 {} ({}x{})", idx, w, h)
                    } else {
                        format!("显示器 {} ({}x{})", idx, w, h)
                    },
                    kind: "display".to_string(),
                    x: r.left,
                    y: r.top,
                    width: w,
                    height: h,
                });
            }
            BOOL(1)
        }

        unsafe {
            let _ = EnumDisplayMonitors(
                HDC::default(),
                None,
                Some(monitor_cb),
                LPARAM(&mut sources as *mut Vec<CaptureSourceItem> as isize),
            );
        }

        // Also enumerate top-level visible desktop windows (up to 15)
        let mut windows_list: Vec<CaptureSourceItem> = Vec::new();
        unsafe extern "system" fn win_cb(
            hwnd: windows::Win32::Foundation::HWND,
            lparam: LPARAM,
        ) -> BOOL {
            let list = &mut *(lparam.0 as *mut Vec<CaptureSourceItem>);
            if list.len() >= 15 {
                return BOOL(0);
            }
            if !IsWindowVisible(hwnd).as_bool() {
                return BOOL(1);
            }
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return BOOL(1);
            }
            let mut buf = vec![0u16; (len + 1) as usize];
            let read = GetWindowTextW(hwnd, &mut buf);
            if read <= 0 {
                return BOOL(1);
            }
            let title = String::from_utf16_lossy(&buf[..read as usize]);
            if title.is_empty()
                || title == "Program Manager"
                || title.starts_with("DogSC")
                || title == "Windows Input Experience"
            {
                return BOOL(1);
            }
            let mut rect = RECT::default();
            if GetWindowRect(hwnd, &mut rect).is_ok() {
                let w = rect.right - rect.left;
                let h = rect.bottom - rect.top;
                if w >= 260 && h >= 180 {
                    list.push(CaptureSourceItem {
                        id: format!("window-{}", list.len() + 1),
                        name: title,
                        kind: "window".to_string(),
                        x: rect.left,
                        y: rect.top,
                        width: w,
                        height: h,
                    });
                }
            }
            BOOL(1)
        }

        unsafe {
            let _ = EnumWindows(
                Some(win_cb),
                LPARAM(&mut windows_list as *mut Vec<CaptureSourceItem> as isize),
            );
        }

        sources.extend(windows_list);
        if sources.is_empty() {
            sources.push(CaptureSourceItem {
                id: "display-1".into(),
                name: "主显示器 (1920x1080)".into(),
                kind: "display".into(),
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            });
        }
        sources
    }

    #[cfg(not(target_os = "windows"))]
    {
        vec![CaptureSourceItem {
            id: "display-1".into(),
            name: "主显示器 (1920x1080)".into(),
            kind: "display".into(),
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }]
    }
}

pub fn start_native_capture(
    app: &AppHandle,
    source: &CaptureSourceItem,
    fps: u32,
    encoder_pref: &str,
    detected_encoder: &str,
) -> Result<ActiveRecordingSession, String> {
    let ffmpeg = resolve_ffmpeg_binary(app);
    let rec_dir = recordings_directory(app);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let base_name = format!("DogSC_{}", ts);
    let output_path = rec_dir.join(format!("{}.mp4", base_name));

    let chosen_vcodec = match encoder_pref {
        "nvenc" => "h264_nvenc",
        "qsv" => "h264_qsv",
        "amf" => "h264_amf",
        "x264" => "libx264",
        _ => {
            if detected_encoder.contains("NVENC") {
                "h264_nvenc"
            } else if detected_encoder.contains("QSV") {
                "h264_qsv"
            } else if detected_encoder.contains("AMF") {
                "h264_amf"
            } else {
                "libx264"
            }
        }
    };

    // Ensure even dimensions for H.264 compatibility
    let even_w = (source.width.max(320) / 2) * 2;
    let even_h = (source.height.max(240) / 2) * 2;

    let mut cmd = Command::new(&ffmpeg);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        // CREATE_NO_WINDOW (0x08000000) so no console flashes on Windows 11
        cmd.creation_flags(0x08000000);
    }

    cmd.args([
        "-y",
        "-f",
        "gdigrab",
        "-framerate",
        &fps.clamp(15, 60).to_string(),
        "-draw_mouse",
        "0",
    ]);

    if source.kind == "window" {
        cmd.args(["-i", &format!("title={}", source.name)]);
    } else {
        cmd.args([
            "-offset_x",
            &source.x.to_string(),
            "-offset_y",
            &source.y.to_string(),
            "-video_size",
            &format!("{}x{}", even_w, even_h),
            "-i",
            "desktop",
        ]);
    }

    cmd.args([
        "-vf",
        "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-c:v",
        chosen_vcodec,
        "-pix_fmt",
        "yuv420p",
    ]);

    if chosen_vcodec == "libx264" {
        cmd.args(["-preset", "ultrafast", "-tune", "zerolatency", "-crf", "20"]);
    } else if chosen_vcodec == "h264_nvenc" {
        cmd.args(["-preset", "p4", "-cq", "22"]);
    }

    cmd.args(["-movflags", "+faststart", output_path.to_str().unwrap_or("out.mp4")]);

    let child = cmd.spawn().map_err(|e| {
        format!(
            "无法启动原生录制引擎 ({}): {}",
            ffmpeg.display(),
            e
        )
    })?;

    let pointer_recorder =
        GlobalPointerRecorder::start(source.x, source.y, even_w, even_h, fps);

    Ok(ActiveRecordingSession {
        child,
        pointer_recorder,
        output_path,
        display_name: base_name,
        started_at: Instant::now(),
    })
}

pub fn stop_native_capture(
    mut session: ActiveRecordingSession,
) -> Result<FinishedRecordingPayload, String> {
    let duration = session.started_at.elapsed().as_secs_f64().max(0.5);
    let pointer_events = session.pointer_recorder.stop();

    // Send 'q' to FFmpeg stdin so MP4 moov atom finalizes cleanly
    if let Some(mut stdin) = session.child.stdin.take() {
        let _ = stdin.write_all(b"q\n");
        let _ = stdin.flush();
    }

    let _ = session.child.wait();

    // Persist pointer_events.json next to the MP4 for future reopening
    let json_path = session.output_path.with_extension("pointer.json");
    if let Ok(json_str) = serde_json::to_string(&pointer_events) {
        let _ = fs::write(&json_path, json_str);
    }

    if !session.output_path.exists() {
        return Err("录制文件未能生成，请检查显示器或窗口是否有效".into());
    }

    Ok(FinishedRecordingPayload {
        name: session.display_name,
        video_path: session.output_path.to_string_lossy().to_string(),
        duration: (duration * 100.0).round() / 100.0,
        pointer_events,
    })
}

pub fn list_recent_recordings(app: &AppHandle) -> Vec<RecentRecordingItem> {
    let dir = recordings_directory(app);
    let mut items = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) == Some("mp4") {
                if let Ok(meta) = entry.metadata() {
                    let size_mb = (meta.len() as f64) / (1024.0 * 1024.0);
                    let created_ts = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    let name = path
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("Recording")
                        .to_string();
                    items.push(RecentRecordingItem {
                        name,
                        video_path: path.to_string_lossy().to_string(),
                        size_mb: (size_mb * 100.0).round() / 100.0,
                        created_ts,
                    });
                }
            }
        }
    }
    items.sort_by(|a, b| b.created_ts.cmp(&a.created_ts));
    items.truncate(20);
    items
}

pub fn load_pointer_events_for_video(video_path: &str) -> Vec<NativePointerEvent> {
    let json_path = Path::new(video_path).with_extension("pointer.json");
    if let Ok(raw) = fs::read_to_string(json_path) {
        if let Ok(events) = serde_json::from_str::<Vec<NativePointerEvent>>(&raw) {
            return events;
        }
    }
    Vec::new()
}
