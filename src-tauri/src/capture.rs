use crate::audio_capture::AudioCaptureHandle;
use crate::pointer_hook::{GlobalPointerRecorder, NativePointerEvent, NativeRecordingMarker};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSourceItem {
    pub id: String,
    pub name: String,
    pub kind: String, // "display" | "window" | "area"
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    #[serde(default)]
    pub monitor_index: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingOptions {
    pub source: CaptureSourceItem,
    pub fps: u32,
    pub encoder: String,
    #[serde(default)]
    pub record_system_audio: bool,
    #[serde(default)]
    pub record_mic: bool,
    #[serde(default)]
    pub mic_device_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishedRecordingPayload {
    pub name: String,
    pub video_path: String,
    pub webcam_path: Option<String>,
    pub duration: f64,
    pub has_audio: bool,
    pub pointer_events: Vec<NativePointerEvent>,
    pub markers: Vec<NativeRecordingMarker>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentRecordingItem {
    pub name: String,
    pub video_path: String,
    pub webcam_path: Option<String>,
    pub size_mb: f64,
    pub created_ts: u64,
}

#[cfg(target_os = "windows")]
struct WgcPipeFlags {
    latest_frame: Arc<Mutex<Option<Vec<u8>>>>,
    expected_bytes: usize,
    crop: Option<(u32, u32, u32, u32)>,
}

#[cfg(target_os = "windows")]
struct WgcPipeHandler {
    latest_frame: Arc<Mutex<Option<Vec<u8>>>>,
    expected_bytes: usize,
    crop: Option<(u32, u32, u32, u32)>,
    scratch: Vec<u8>,
}

#[cfg(target_os = "windows")]
impl windows_capture::capture::GraphicsCaptureApiHandler for WgcPipeHandler {
    type Flags = WgcPipeFlags;
    type Error = String;

    fn new(ctx: windows_capture::capture::Context<Self::Flags>) -> Result<Self, Self::Error> {
        Ok(Self {
            latest_frame: ctx.flags.latest_frame,
            expected_bytes: ctx.flags.expected_bytes,
            crop: ctx.flags.crop,
            scratch: Vec::with_capacity(ctx.flags.expected_bytes),
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut windows_capture::frame::Frame,
        _capture_control: windows_capture::graphics_capture_api::InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        let fb = if let Some((sx, sy, ex, ey)) = self.crop {
            frame.buffer_crop(sx, sy, ex, ey)
        } else {
            frame.buffer()
        }
        .map_err(|e| format!("WGC 帧读取失败: {}", e))?;

        let raw_bytes = fb.as_nopadding_buffer(&mut self.scratch);
        // Guard against transient resize mismatches so rawvideo pipe never skews
        if raw_bytes.len() == self.expected_bytes {
            if let Ok(mut slot) = self.latest_frame.lock() {
                match slot.as_mut() {
                    Some(existing) if existing.len() == raw_bytes.len() => {
                        existing.copy_from_slice(raw_bytes);
                    }
                    _ => {
                        *slot = Some(raw_bytes.to_vec());
                    }
                }
            }
        }
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        Ok(())
    }
}

pub struct ActiveRecordingSession {
    #[cfg(target_os = "windows")]
    wgc_control: Option<windows_capture::capture::CaptureControl<WgcPipeHandler, String>>,
    is_gdigrab: bool,
    pacer_stop: Arc<AtomicBool>,
    pacer_handle: Option<JoinHandle<()>>,
    ffmpeg_child: Child,
    audio_handle: AudioCaptureHandle,
    pointer_recorder: GlobalPointerRecorder,
    ffmpeg_path: PathBuf,
    raw_video_path: PathBuf,
    final_output_path: PathBuf,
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
                    monitor_index: idx,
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

        let mut windows_list: Vec<CaptureSourceItem> = Vec::new();
        unsafe extern "system" fn win_cb(
            hwnd: windows::Win32::Foundation::HWND,
            lparam: LPARAM,
        ) -> BOOL {
            let list = &mut *(lparam.0 as *mut Vec<CaptureSourceItem>);
            if list.len() >= 18 {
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
                        monitor_index: 1,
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
                monitor_index: 1,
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
            monitor_index: 1,
        }]
    }
}

pub fn start_native_capture(
    app: &AppHandle,
    opts: &RecordingOptions,
    detected_encoder: &str,
) -> Result<ActiveRecordingSession, String> {
    let ffmpeg = resolve_ffmpeg_binary(app);
    let rec_dir = recordings_directory(app);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let base_name = format!("DogSC_{}", ts);
    let raw_video_path = rec_dir.join(format!("{}_video_tmp.mp4", base_name));
    let final_output_path = rec_dir.join(format!("{}.mp4", base_name));
    let sys_wav_path = rec_dir.join(format!("{}_sys_tmp.wav", base_name));
    let mic_wav_path = rec_dir.join(format!("{}_mic_tmp.wav", base_name));

    let chosen_vcodec = match opts.encoder.as_str() {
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

    let fps = opts.fps.clamp(15, 60);
    let src = &opts.source;

    // Determine exact pixel dimensions for rawvideo pipe
    #[cfg(target_os = "windows")]
    let (pipe_w, pipe_h, crop_rect) = if src.kind == "area" {
        let mon = windows_capture::monitor::Monitor::primary()
            .map_err(|e| format!("无法获取主显示器: {}", e))?;
        let mw = mon.width().unwrap_or(1920);
        let mh = mon.height().unwrap_or(1080);
        let sx = (src.x.max(0) as u32).min(mw.saturating_sub(64));
        let sy = (src.y.max(0) as u32).min(mh.saturating_sub(64));
        let ex = (sx + src.width.max(64) as u32).min(mw);
        let ey = (sy + src.height.max(64) as u32).min(mh);
        let cw = ((ex - sx) / 2) * 2;
        let ch = ((ey - sy) / 2) * 2;
        (cw.max(64), ch.max(64), Some((sx, sy, sx + cw.max(64), sy + ch.max(64))))
    } else if src.kind == "window" {
        let win = windows_capture::window::Window::from_name(&src.name)
            .or_else(|_| windows_capture::window::Window::from_contains_name(&src.name))
            .map_err(|e| format!("无法定位窗口「{}」: {}", src.name, e))?;
        let ww = win.width().unwrap_or(src.width).max(64) as u32;
        let wh = win.height().unwrap_or(src.height).max(64) as u32;
        (ww, wh, None)
    } else {
        let idx = src.monitor_index.max(1);
        let mon = windows_capture::monitor::Monitor::from_index(idx)
            .or_else(|_| windows_capture::monitor::Monitor::primary())
            .map_err(|e| format!("无法定位显示器: {}", e))?;
        let mw = mon.width().unwrap_or(src.width.max(640) as u32);
        let mh = mon.height().unwrap_or(src.height.max(480) as u32);
        (mw, mh, None)
    };

    #[cfg(not(target_os = "windows"))]
    let (pipe_w, pipe_h) = (src.width.max(640) as u32, src.height.max(480) as u32);

    let mut cmd = Command::new(&ffmpeg);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }

    cmd.args([
        "-y",
        "-use_wallclock_as_timestamps",
        "1",
        "-thread_queue_size",
        "16",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgra",
        "-video_size",
        &format!("{}x{}", pipe_w, pipe_h),
        "-i",
        "pipe:0",
        "-fps_mode",
        "cfr",
        "-r",
        &fps.to_string(),
        "-vf",
        "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-c:v",
        chosen_vcodec,
        "-pix_fmt",
        "yuv420p",
    ]);

    if chosen_vcodec == "libx264" {
        cmd.args(["-preset", "ultrafast", "-tune", "zerolatency", "-crf", "20", "-threads", "0"]);
    } else if chosen_vcodec == "h264_nvenc" {
        cmd.args(["-preset", "p4", "-cq", "22"]);
    }

    cmd.args([
        "-movflags",
        "+faststart",
        raw_video_path.to_str().unwrap_or("tmp.mp4"),
    ]);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动原生编码器 ({}): {}", ffmpeg.display(), e))?;

    let expected_bytes = (pipe_w as usize) * (pipe_h as usize) * 4;
    let latest_frame: Arc<Mutex<Option<Vec<u8>>>> = Arc::new(Mutex::new(None));
    let pacer_stop = Arc::new(AtomicBool::new(false));

    let mut ffmpeg_stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法建立 FFmpeg 帧管道".to_string())?;

    // Constant-frame-rate drift-free pacer thread: guarantees exact A/V sync with WASAPI
    // and 60Hz pointer events even when the desktop is completely static.
    let pacer_latest = Arc::clone(&latest_frame);
    let pacer_stop_flag = Arc::clone(&pacer_stop);
    let frame_period = Duration::from_nanos(1_000_000_000 / (fps as u64));
    let pacer_handle = thread::spawn(move || {
        let mut local_buf = vec![0u8; expected_bytes];
        let mut has_first = false;
        let mut next_tick = Instant::now();

        while !pacer_stop_flag.load(Ordering::Relaxed) {
            if let Ok(guard) = pacer_latest.lock() {
                if let Some(ref frame) = *guard {
                    if frame.len() == expected_bytes {
                        local_buf.copy_from_slice(frame);
                        has_first = true;
                    }
                }
            }
            if has_first {
                if ffmpeg_stdin.write_all(&local_buf).is_err() {
                    break;
                }
            }
            next_tick += frame_period;
            let now = Instant::now();
            if next_tick > now {
                thread::sleep(next_tick - now);
            } else {
                next_tick = now;
            }
        }
        let _ = ffmpeg_stdin.flush();
    });

    let mut is_gdigrab = false;
    let mut active_pacer_handle = Some(pacer_handle);
    let mut active_ffmpeg_child = child;

    #[cfg(target_os = "windows")]
    let wgc_control = {
        use windows_capture::capture::GraphicsCaptureApiHandler;
        use windows_capture::monitor::Monitor;
        use windows_capture::settings::{
            ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
            MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
        };
        use windows_capture::window::Window;

        let make_flags = || WgcPipeFlags {
            latest_frame: Arc::clone(&latest_frame),
            expected_bytes,
            crop: crop_rect,
        };

        // Tier 1: Preferred WGC (WithoutCursor + WithoutBorder + Default interval).
        // Avoid MinimumUpdateIntervalSettings::Custom which fails on many Win11 builds/drivers;
        // our CFR pacer thread already paces frames cleanly at exact target FPS.
        // Tier 2: Compatible WGC (Default cursor + Default border) if Tier 1 is rejected.
        let wgc_attempt: Result<
            windows_capture::capture::CaptureControl<WgcPipeHandler, String>,
            String,
        > = if src.kind == "window" {
            let win1 = Window::from_name(&src.name)
                .or_else(|_| Window::from_contains_name(&src.name))
                .map_err(|e| format!("WGC 无法捕获窗口「{}」: {}", src.name, e))?;
            let tier1 = Settings::new(
                win1,
                CursorCaptureSettings::WithoutCursor,
                DrawBorderSettings::WithoutBorder,
                SecondaryWindowSettings::Default,
                MinimumUpdateIntervalSettings::Default,
                DirtyRegionSettings::Default,
                ColorFormat::Bgra8,
                make_flags(),
            );
            WgcPipeHandler::start_free_threaded(tier1).or_else(|e1| {
                let win2 = Window::from_name(&src.name)
                    .or_else(|_| Window::from_contains_name(&src.name))
                    .map_err(|e2| format!("WGC 窗口采集失败 ({} / {})", e1, e2))?;
                let tier2 = Settings::new(
                    win2,
                    CursorCaptureSettings::Default,
                    DrawBorderSettings::Default,
                    SecondaryWindowSettings::Default,
                    MinimumUpdateIntervalSettings::Default,
                    DirtyRegionSettings::Default,
                    ColorFormat::Bgra8,
                    make_flags(),
                );
                WgcPipeHandler::start_free_threaded(tier2)
                    .map_err(|e2| format!("启动 WGC 窗口采集失败 ({} / {})", e1, e2))
            })
        } else {
            let resolve_mon = || {
                if src.kind == "area" {
                    Monitor::primary()
                } else {
                    Monitor::from_index(src.monitor_index.max(1)).or_else(|_| Monitor::primary())
                }
            };
            let mon1 = resolve_mon().map_err(|e| format!("WGC 无法定位显示器: {}", e))?;
            let tier1 = Settings::new(
                mon1,
                CursorCaptureSettings::WithoutCursor,
                DrawBorderSettings::WithoutBorder,
                SecondaryWindowSettings::Default,
                MinimumUpdateIntervalSettings::Default,
                DirtyRegionSettings::Default,
                ColorFormat::Bgra8,
                make_flags(),
            );
            WgcPipeHandler::start_free_threaded(tier1).or_else(|e1| {
                let mon2 = resolve_mon()
                    .map_err(|e2| format!("WGC 显示器采集失败 ({} / {})", e1, e2))?;
                let tier2 = Settings::new(
                    mon2,
                    CursorCaptureSettings::Default,
                    DrawBorderSettings::Default,
                    SecondaryWindowSettings::Default,
                    MinimumUpdateIntervalSettings::Default,
                    DirtyRegionSettings::Default,
                    ColorFormat::Bgra8,
                    make_flags(),
                );
                WgcPipeHandler::start_free_threaded(tier2)
                    .map_err(|e2| format!("启动 WGC 显示器采集失败 ({} / {})", e1, e2))
            })
        };

        match wgc_attempt {
            Ok(ctrl) => Some(ctrl),
            Err(wgc_err) => {
                // Clean up unused rawvideo pacer & FFmpeg before falling back to FFmpeg gdigrab
                pacer_stop.store(true, Ordering::Relaxed);
                if let Some(h) = active_pacer_handle.take() {
                    let _ = h.join();
                }
                let _ = active_ffmpeg_child.kill();
                let _ = active_ffmpeg_child.wait();

                // Tier 3: Bulletproof native FFmpeg gdigrab capture (works even when WGC is blocked by hybrid GPU / driver)
                let grab_w = ((pipe_w / 2) * 2).max(64);
                let grab_h = ((pipe_h / 2) * 2).max(64);
                let mut gdi_cmd = Command::new(&ffmpeg);
                gdi_cmd
                    .stdin(Stdio::piped())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .creation_flags(0x08000000);
                gdi_cmd.args([
                    "-y",
                    "-use_wallclock_as_timestamps",
                    "1",
                    "-thread_queue_size",
                    "16",
                    "-f",
                    "gdigrab",
                    "-framerate",
                    &fps.to_string(),
                    "-draw_mouse",
                    "0",
                    "-offset_x",
                    &src.x.to_string(),
                    "-offset_y",
                    &src.y.to_string(),
                    "-video_size",
                    &format!("{}x{}", grab_w, grab_h),
                    "-i",
                    "desktop",
                    "-fps_mode",
                    "cfr",
                    "-r",
                    &fps.to_string(),
                    "-vf",
                    "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-tune",
                    "zerolatency",
                    "-crf",
                    "20",
                    "-threads",
                    "0",
                    "-pix_fmt",
                    "yuv420p",
                    "-movflags",
                    "+faststart",
                    raw_video_path.to_str().unwrap_or("tmp.mp4"),
                ]);
                active_ffmpeg_child = gdi_cmd.spawn().map_err(|e| {
                    format!("WGC ({}) 与 GDI 回退录制均启动失败: {}", wgc_err, e)
                })?;
                is_gdigrab = true;
                None
            }
        }
    };

    // Start real native WASAPI system loopback & microphone audio recording in parallel
    let audio_handle = AudioCaptureHandle::start(
        opts.record_system_audio,
        opts.record_mic,
        opts.mic_device_name.clone(),
        sys_wav_path,
        mic_wav_path,
    );

    // Start 60Hz lock-free Win32 global pointer & click sampler normalized to exact capture bounds
    let pointer_recorder =
        GlobalPointerRecorder::start(src.x, src.y, pipe_w as i32, pipe_h as i32, fps);

    Ok(ActiveRecordingSession {
        #[cfg(target_os = "windows")]
        wgc_control,
        is_gdigrab,
        pacer_stop,
        pacer_handle: active_pacer_handle,
        ffmpeg_child: active_ffmpeg_child,
        audio_handle,
        pointer_recorder,
        ffmpeg_path: ffmpeg,
        raw_video_path,
        final_output_path,
        display_name: base_name,
        started_at: Instant::now(),
    })
}

pub fn stop_native_capture(
    mut session: ActiveRecordingSession,
) -> Result<FinishedRecordingPayload, String> {
    let duration = session.started_at.elapsed().as_secs_f64().max(0.5);
    let (pointer_events, markers) = session.pointer_recorder.stop();

    // Stop WGC capture thread and CFR pacer thread (drops FFmpeg stdin cleanly)
    #[cfg(target_os = "windows")]
    if let Some(ctrl) = session.wgc_control.take() {
        let _ = ctrl.stop();
    }
    session.pacer_stop.store(true, Ordering::Relaxed);
    if let Some(h) = session.pacer_handle.take() {
        let _ = h.join();
    }

    // If recording used FFmpeg gdigrab fallback, send 'q' to stdin to finalize MP4 cleanly
    if session.is_gdigrab {
        if let Some(mut stdin) = session.ffmpeg_child.stdin.take() {
            let _ = stdin.write_all(b"q
");
            let _ = stdin.flush();
        }
    }

    // Stop WASAPI audio streams and flush WAV headers
    let (sys_wav, mic_wav) = session.audio_handle.stop();

    // Wait for FFmpeg video encoder to finalize MP4
    let _ = session.ffmpeg_child.wait();

    if !session.raw_video_path.exists() {
        return Err("WGC 录制视频未能生成，请检查目标显示器或窗口是否有效".into());
    }

    // Mux real WASAPI audio tracks into final MP4 with zero video re-encoding (-c:v copy)
    let has_audio = sys_wav.is_some() || mic_wav.is_some();
    if has_audio {
        let mut mux = Command::new(&session.ffmpeg_path);
        mux.stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            mux.creation_flags(0x08000000);
        }

        mux.args(["-y", "-i", session.raw_video_path.to_str().unwrap_or("")]);
        match (&sys_wav, &mic_wav) {
            (Some(sys), Some(mic)) => {
                mux.args([
                    "-i",
                    sys.to_str().unwrap_or(""),
                    "-i",
                    mic.to_str().unwrap_or(""),
                    "-filter_complex",
                    "[1:a][2:a]amix=inputs=2:duration=longest:dropout_transition=2[aout]",
                    "-map",
                    "0:v:0",
                    "-map",
                    "[aout]",
                    "-c:v",
                    "copy",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "192k",
                    "-shortest",
                    "-movflags",
                    "+faststart",
                    session.final_output_path.to_str().unwrap_or(""),
                ]);
            }
            (Some(audio), None) | (None, Some(audio)) => {
                mux.args([
                    "-i",
                    audio.to_str().unwrap_or(""),
                    "-map",
                    "0:v:0",
                    "-map",
                    "1:a:0",
                    "-c:v",
                    "copy",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "192k",
                    "-shortest",
                    "-movflags",
                    "+faststart",
                    session.final_output_path.to_str().unwrap_or(""),
                ]);
            }
            (None, None) => {}
        }

        let ok = mux.status().map(|s| s.success()).unwrap_or(false);
        if ok && session.final_output_path.exists() {
            let _ = fs::remove_file(&session.raw_video_path);
        } else {
            let _ = fs::rename(&session.raw_video_path, &session.final_output_path);
        }
        if let Some(p) = sys_wav {
            let _ = fs::remove_file(p);
        }
        if let Some(p) = mic_wav {
            let _ = fs::remove_file(p);
        }
    } else {
        let _ = fs::rename(&session.raw_video_path, &session.final_output_path);
    }

    // Persist pointer.json and markers.json next to the final MP4
    let json_path = session.final_output_path.with_extension("pointer.json");
    if let Ok(json_str) = serde_json::to_string(&pointer_events) {
        let _ = fs::write(&json_path, json_str);
    }
    let mk_path = session.final_output_path.with_extension("markers.json");
    if let Ok(mk_str) = serde_json::to_string(&markers) {
        let _ = fs::write(&mk_path, mk_str);
    }

    let webcam_candidate = session.final_output_path.with_extension("cam.webm");
    let webcam_path = if webcam_candidate.exists() {
        Some(webcam_candidate.to_string_lossy().to_string())
    } else {
        None
    };

    Ok(FinishedRecordingPayload {
        name: session.display_name,
        video_path: session.final_output_path.to_string_lossy().to_string(),
        webcam_path,
        duration: (duration * 100.0).round() / 100.0,
        has_audio,
        pointer_events,
        markers,
    })
}

pub fn save_sidecar_webcam(video_path: &str, base64_webm: &str) -> Result<String, String> {
    let bytes = BASE64
        .decode(base64_webm)
        .map_err(|e| format!("摄像头数据解码失败: {}", e))?;
    let cam_path = Path::new(video_path).with_extension("cam.webm");
    fs::write(&cam_path, bytes).map_err(|e| format!("写入摄像头轨道失败: {}", e))?;
    Ok(cam_path.to_string_lossy().to_string())
}

pub fn extract_audio_for_asr(app: &AppHandle, video_path: &str) -> Result<String, String> {
    let ffmpeg = resolve_ffmpeg_binary(app);
    let src = Path::new(video_path);
    if !src.exists() {
        return Err("视频文件不存在，无法提取音轨".into());
    }
    let tmp_mp3 = std::env::temp_dir().join(format!(
        "dogsc_asr_{}.mp3",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));

    let mut cmd = Command::new(&ffmpeg);
    cmd.stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }

    let status = cmd
        .args([
            "-y",
            "-i",
            video_path,
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-b:a",
            "48k",
            tmp_mp3.to_str().unwrap_or("asr.mp3"),
        ])
        .status()
        .map_err(|e| format!("调用 FFmpeg 提取音轨失败: {}", e))?;

    if !status.success() || !tmp_mp3.exists() {
        return Err("当前视频不包含可识别的音频轨道".into());
    }

    let bytes = fs::read(&tmp_mp3).map_err(|e| format!("读取临时音轨失败: {}", e))?;
    let _ = fs::remove_file(&tmp_mp3);
    Ok(BASE64.encode(bytes))
}

pub fn list_recent_recordings(app: &AppHandle) -> Vec<RecentRecordingItem> {
    let dir = recordings_directory(app);
    let mut items = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) == Some("mp4") {
                let name = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Recording")
                    .to_string();
                if name.ends_with("_video_tmp") {
                    continue;
                }
                if let Ok(meta) = entry.metadata() {
                    let size_mb = (meta.len() as f64) / (1024.0 * 1024.0);
                    let created_ts = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    let cam_candidate = path.with_extension("cam.webm");
                    let webcam_path = if cam_candidate.exists() {
                        Some(cam_candidate.to_string_lossy().to_string())
                    } else {
                        None
                    };
                    items.push(RecentRecordingItem {
                        name,
                        video_path: path.to_string_lossy().to_string(),
                        webcam_path,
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

pub fn save_project_file(video_path: &str, project_json: &str) -> Result<String, String> {
    let proj_path = Path::new(video_path).with_extension("dogscproj.json");
    fs::write(&proj_path, project_json)
        .map_err(|e| format!("保存工程文件失败: {}", e))?;
    Ok(proj_path.to_string_lossy().to_string())
}

pub fn load_project_file(video_path: &str) -> Option<String> {
    let proj_path = Path::new(video_path).with_extension("dogscproj.json");
    fs::read_to_string(proj_path).ok()
}

pub fn load_markers_for_video(video_path: &str) -> Vec<NativeRecordingMarker> {
    let mk_path = Path::new(video_path).with_extension("markers.json");
    if let Ok(raw) = fs::read_to_string(mk_path) {
        if let Ok(mks) = serde_json::from_str::<Vec<NativeRecordingMarker>>(&raw) {
            return mks;
        }
    }
    Vec::new()
}


#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSilenceRange {
    pub start: f64,
    pub end: f64,
    pub duration: f64,
}

/// Extract normalized real audio waveform peaks (0.05..1.0) using bundled FFmpeg PCM output
pub fn extract_audio_waveform(app: &AppHandle, video_path: &str, buckets: usize) -> Vec<f32> {
    let target_buckets = buckets.clamp(16, 400);
    let ffmpeg = resolve_ffmpeg_binary(app);
    if !Path::new(video_path).exists() {
        return Vec::new();
    }

    let mut cmd = Command::new(&ffmpeg);
    cmd.stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }

    let output = match cmd
        .args([
            "-hide_banner",
            "-i",
            video_path,
            "-vn",
            "-ac",
            "1",
            "-ar",
            "2000",
            "-f",
            "s16le",
            "-",
        ])
        .output()
    {
        Ok(o) if o.status.success() && o.stdout.len() >= 4 => o.stdout,
        _ => return Vec::new(),
    };

    let sample_count = output.len() / 2;
    if sample_count == 0 {
        return Vec::new();
    }

    let mut peaks = vec![0.0f32; target_buckets];
    let samples_per_bucket = (sample_count as f64 / target_buckets as f64).max(1.0);
    let mut global_max = 0.001f32;

    for b in 0..target_buckets {
        let start_idx = ((b as f64) * samples_per_bucket) as usize;
        let end_idx = ((((b + 1) as f64) * samples_per_bucket) as usize).min(sample_count);
        let mut max_abs = 0.0f32;
        for i in start_idx..end_idx {
            let lo = output[i * 2];
            let hi = output[i * 2 + 1];
            let sample = i16::from_le_bytes([lo, hi]);
            let norm = (sample as f32 / 32768.0).abs();
            if norm > max_abs {
                max_abs = norm;
            }
        }
        peaks[b] = max_abs;
        if max_abs > global_max {
            global_max = max_abs;
        }
    }

    for p in &mut peaks {
        *p = ((*p / global_max).clamp(0.05, 1.0) * 1000.0).round() / 1000.0;
    }
    peaks
}

/// Detect real silent/dead-air segments using FFmpeg silencedetect filter
pub fn detect_audio_silences(
    app: &AppHandle,
    video_path: &str,
    noise_db: f64,
    min_duration: f64,
) -> Vec<AudioSilenceRange> {
    let ffmpeg = resolve_ffmpeg_binary(app);
    if !Path::new(video_path).exists() {
        return Vec::new();
    }
    let safe_db = noise_db.clamp(-60.0, -15.0);
    let safe_dur = min_duration.clamp(0.2, 5.0);
    let af = format!("silencedetect=noise={:.1}dB:d={:.2}", safe_db, safe_dur);

    let mut cmd = Command::new(&ffmpeg);
    cmd.stdout(Stdio::null()).stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }

    let output = match cmd
        .args(["-hide_banner", "-i", video_path, "-af", &af, "-f", "null", "-"])
        .output()
    {
        Ok(o) => o,
        Err(_) => return Vec::new(),
    };

    let stderr = String::from_utf8_lossy(&output.stderr);
    let mut ranges = Vec::new();
    let mut pending_start: Option<f64> = None;

    for line in stderr.lines() {
        if let Some(pos) = line.find("silence_start:") {
            let val = line[pos + "silence_start:".len()..].trim();
            if let Some(tok) = val.split_whitespace().next() {
                if let Ok(s) = tok.parse::<f64>() {
                    pending_start = Some(s.max(0.0));
                }
            }
        } else if let Some(pos) = line.find("silence_end:") {
            let rest = &line[pos + "silence_end:".len()..];
            let end_val = rest
                .trim()
                .split_whitespace()
                .next()
                .and_then(|t| t.parse::<f64>().ok());
            if let (Some(start), Some(end)) = (pending_start.take(), end_val) {
                let dur = (end - start).max(0.0);
                if dur >= safe_dur * 0.9 {
                    ranges.push(AudioSilenceRange {
                        start: (start * 100.0).round() / 100.0,
                        end: (end * 100.0).round() / 100.0,
                        duration: (dur * 100.0).round() / 100.0,
                    });
                }
            }
        }
    }
    ranges
}
