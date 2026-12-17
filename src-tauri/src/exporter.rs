use crate::capture::{recordings_directory, resolve_ffmpeg_binary};
use serde::Deserialize;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSegmentInput {
    pub source_start: f64,
    pub source_duration: f64,
    pub playback_rate: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FramePipeExportConfig {
    pub project_name: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub codec: String,      // "h264" | "hevc"
    pub quality: String,    // "compact" | "balanced" | "high"
    pub encoder: String,    // "auto" | "nvenc" | "qsv" | "amf" | "x264"
    pub threads: u32,
    pub priority: String,
    pub source_audio_path: Option<String>,
    pub segments: Vec<ExportSegmentInput>,
    #[serde(default = "default_volume")]
    pub audio_volume: f64,
}

fn default_volume() -> f64 {
    100.0
}

pub struct FramePipeExportJob {
    child: Child,
    stdin: Option<ChildStdin>,
    output_path: PathBuf,
}


fn probe_has_audio_stream(ffmpeg: &PathBuf, media_path: &str) -> bool {
    let mut cmd = Command::new(ffmpeg);
    cmd.stdout(Stdio::null()).stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }
    if let Ok(output) = cmd.args(["-hide_banner", "-i", media_path]).output() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return stderr.contains("Audio:");
    }
    false
}

fn select_video_codec(encoder: &str, codec: &str, detected: &str) -> &'static str {
    let is_hevc = codec == "hevc";
    let effective = if encoder == "auto" {
        if detected.contains("NVENC") {
            "nvenc"
        } else if detected.contains("QSV") {
            "qsv"
        } else if detected.contains("AMF") {
            "amf"
        } else {
            "x264"
        }
    } else {
        encoder
    };

    match effective {
        "nvenc" => {
            if is_hevc {
                "hevc_nvenc"
            } else {
                "h264_nvenc"
            }
        }
        "qsv" => {
            if is_hevc {
                "hevc_qsv"
            } else {
                "h264_qsv"
            }
        }
        "amf" => {
            if is_hevc {
                "hevc_amf"
            } else {
                "h264_amf"
            }
        }
        _ => {
            if is_hevc {
                "libx265"
            } else {
                "libx264"
            }
        }
    }
}

/// Begins a true WYSIWYG frame-accurate hardware-encoded MP4 export by piping
/// composited RGBA frames directly into bundled FFmpeg (preserving all zoom, 3D tilt,
/// background, rounded corners, shadow, cursor, subtitles, masks, and HTML motions)
/// while muxing edited audio segments from the source recording if available.
pub fn begin_frame_pipe_export(
    app: &AppHandle,
    cfg: &FramePipeExportConfig,
    detected_encoder: &str,
) -> Result<FramePipeExportJob, String> {
    let ffmpeg = resolve_ffmpeg_binary(app);
    let export_dir = recordings_directory(app).join("Exports");
    let _ = fs::create_dir_all(&export_dir);

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let safe_name: String = cfg
        .project_name
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let stem = if safe_name.trim_matches('_').is_empty() {
        format!("DogSC_Export_{}", ts)
    } else {
        format!("{}_{}", safe_name.trim_matches('_'), ts)
    };
    let output_path = export_dir.join(format!("{}.mp4", stem));

    let even_w = (cfg.width.max(320) / 2) * 2;
    let even_h = (cfg.height.max(240) / 2) * 2;
    let fps = cfg.fps.clamp(15, 60);
    let vcodec = select_video_codec(&cfg.encoder, &cfg.codec, detected_encoder);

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
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-video_size",
        &format!("{}x{}", even_w, even_h),
        "-framerate",
        &fps.to_string(),
        "-i",
        "pipe:0",
    ]);

    let has_source_audio = cfg
        .source_audio_path
        .as_ref()
        .map(|p| PathBuf::from(p).exists() && probe_has_audio_stream(&ffmpeg, p))
        .unwrap_or(false);

    if has_source_audio {
        if let Some(ref audio_src) = cfg.source_audio_path {
            cmd.args(["-i", audio_src]);
            if !cfg.segments.is_empty() {
                let mut parts = Vec::new();
                let mut inputs = Vec::new();
                for (i, seg) in cfg.segments.iter().enumerate() {
                    let end = seg.source_start + seg.source_duration;
                    let rate = seg.playback_rate.clamp(0.5, 2.0);
                    parts.push(format!(
                        "[1:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,atempo={:.3}[a{}]",
                        seg.source_start, end, rate, i
                    ));
                    inputs.push(format!("[a{}]", i));
                }
                let vol_gain = (cfg.audio_volume / 100.0).clamp(0.0, 2.0);
                let fc = format!(
                    "{};{}concat=n={}:v=0:a=1,volume={:.2}[outa]",
                    parts.join(";"),
                    inputs.join(""),
                    cfg.segments.len(),
                    vol_gain
                );
                cmd.args([
                    "-filter_complex",
                    &fc,
                    "-map",
                    "0:v:0",
                    "-map",
                    "[outa]",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "192k",
                    "-shortest",
                ]);
            } else {
                cmd.args([
                    "-map",
                    "0:v:0",
                    "-map",
                    "1:a:0",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "192k",
                    "-shortest",
                ]);
            }
        }
    } else {
        cmd.args(["-map", "0:v:0"]);
    }

    if cfg.threads > 0 {
        cmd.args(["-threads", &cfg.threads.to_string()]);
    }

    cmd.args(["-c:v", vcodec, "-pix_fmt", "yuv420p"]);

    let crf = match cfg.quality.as_str() {
        "compact" => "26",
        "high" => "17",
        _ => "21",
    };
    if vcodec.starts_with("libx") {
        cmd.args(["-crf", crf, "-preset", "fast"]);
    } else if vcodec.ends_with("_nvenc") {
        cmd.args(["-preset", "p5", "-cq", crf]);
    }

    cmd.args([
        "-movflags",
        "+faststart",
        output_path.to_str().unwrap_or("export.mp4"),
    ]);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动原生导出编码器 ({}): {}", ffmpeg.display(), e))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法打开 FFmpeg 帧输入管道".to_string())?;

    Ok(FramePipeExportJob {
        child,
        stdin: Some(stdin),
        output_path,
    })
}

pub fn push_export_frame_raw(job: &mut FramePipeExportJob, rgba_bytes: &[u8]) -> Result<(), String> {
    if let Some(ref mut stdin) = job.stdin {
        stdin
            .write_all(rgba_bytes)
            .map_err(|e| format!("写入导出帧管道失败: {}", e))?;
        Ok(())
    } else {
        Err("导出管道已关闭".into())
    }
}

pub fn finish_frame_pipe_export(mut job: FramePipeExportJob) -> Result<String, String> {
    // Close stdin so FFmpeg flushes and writes MP4 moov atom
    job.stdin.take();
    let status = job
        .child
        .wait()
        .map_err(|e| format!("等待 FFmpeg 导出结束失败: {}", e))?;
    if status.success() && job.output_path.exists() {
        Ok(job.output_path.to_string_lossy().to_string())
    } else {
        Err(format!(
            "FFmpeg 导出失败，退出码: {:?}",
            status.code()
        ))
    }
}

/// Fast audio-only M4A export for podcasts / voiceover clips
pub fn run_ffmpeg_audio_export(
    app: &AppHandle,
    source_path: &str,
    segments: &[ExportSegmentInput],
    threads: u32,
) -> Result<String, String> {
    if segments.is_empty() {
        return Err("没有可导出的时间线片段".into());
    }
    let ffmpeg = resolve_ffmpeg_binary(app);
    let export_dir = recordings_directory(app).join("Exports");
    let _ = fs::create_dir_all(&export_dir);
    let src = PathBuf::from(source_path);
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("dogsc_audio");
    let out_path = export_dir.join(format!("{}_audio.m4a", stem));

    let mut filter_parts = Vec::new();
    let mut concat_inputs = Vec::new();
    for (i, seg) in segments.iter().enumerate() {
        let end = seg.source_start + seg.source_duration;
        let rate = seg.playback_rate.clamp(0.5, 2.0);
        filter_parts.push(format!(
            "[0:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,atempo={:.3}[a{}]",
            seg.source_start, end, rate, i
        ));
        concat_inputs.push(format!("[a{}]", i));
    }
    let fc = format!(
        "{};{}concat=n={}:v=0:a=1[outa]",
        filter_parts.join(";"),
        concat_inputs.join(""),
        segments.len()
    );

    let mut cmd = Command::new(&ffmpeg);
    cmd.stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }

    cmd.args(["-y", "-i", source_path, "-filter_complex", &fc]);
    if threads > 0 {
        cmd.args(["-threads", &threads.to_string()]);
    }
    let out_str = out_path.to_string_lossy().to_string();
    cmd.args(["-map", "[outa]", "-c:a", "aac", "-b:a", "192k", &out_str]);

    let status = cmd
        .status()
        .map_err(|e| format!("无法启动 FFmpeg ({}): {}", ffmpeg.display(), e))?;
    if status.success() {
        Ok(out_str)
    } else {
        Err(format!("音频导出失败，退出码: {:?}", status.code()))
    }
}
