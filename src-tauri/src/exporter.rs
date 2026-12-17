use crate::capture::resolve_ffmpeg_binary;
use serde::Deserialize;
use std::path::PathBuf;
use std::process::Command;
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

fn select_video_codec(encoder: &str, codec: &str) -> &'static str {
    let is_hevc = codec == "hevc";
    match encoder {
        "nvenc" => if is_hevc { "hevc_nvenc" } else { "h264_nvenc" },
        "qsv" => if is_hevc { "hevc_qsv" } else { "h264_qsv" },
        "amf" => if is_hevc { "hevc_amf" } else { "h264_amf" },
        _ => if is_hevc { "libx265" } else { "libx264" },
    }
}

#[allow(clippy::too_many_arguments)]
pub fn run_ffmpeg_export(
    app: &AppHandle,
    source_path: &str,
    segments: &[ExportSegmentInput],
    format: &str,
    codec: &str,
    resolution: &str,
    fps: u32,
    quality: &str,
    encoder: &str,
    threads: u32,
) -> Result<String, String> {
    if segments.is_empty() {
        return Err("没有可导出的时间线片段".into());
    }

    let ffmpeg = resolve_ffmpeg_binary(app);
    let src = PathBuf::from(source_path);
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("dogsc_export");
    let ext = if format == "m4a" { "m4a" } else { "mp4" };
    let out_path = src
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join(format!("{}_dogsc_{}.{}", stem, resolution, ext));

    let mut filter_parts = Vec::new();
    let mut concat_inputs = Vec::new();

    for (i, seg) in segments.iter().enumerate() {
        let end = seg.source_start + seg.source_duration;
        let rate = seg.playback_rate.clamp(0.25, 4.0);
        if format == "m4a" {
            filter_parts.push(format!(
                "[0:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,atempo={:.3}[a{}]",
                seg.source_start, end, rate, i
            ));
            concat_inputs.push(format!("[a{}]", i));
        } else {
            let scale_h = match resolution {
                "4k" => 2160,
                "1440p" => 1440,
                _ => 1080,
            };
            filter_parts.push(format!(
                "[0:v]trim=start={:.3}:end={:.3},setpts=(PTS-STARTPTS)/{:.3},scale=-2:{}[v{}]",
                seg.source_start, end, rate, scale_h, i
            ));
            concat_inputs.push(format!("[v{}]", i));
        }
    }

    let filter_complex = if format == "m4a" {
        format!(
            "{};{}concat=n={}:v=0:a=1[outa]",
            filter_parts.join(";"),
            concat_inputs.join(""),
            segments.len()
        )
    } else {
        format!(
            "{};{}concat=n={}:v=1:a=0[outv]",
            filter_parts.join(";"),
            concat_inputs.join(""),
            segments.len()
        )
    };

    let mut cmd = Command::new(&ffmpeg);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }

    cmd.args(["-y", "-i", source_path, "-filter_complex", &filter_complex]);

    if threads > 0 {
        cmd.args(["-threads", &threads.to_string()]);
    }

    if format == "m4a" {
        cmd.args(["-map", "[outa]", "-c:a", "aac", "-b:a", "192k"]);
    } else {
        let vcodec = select_video_codec(encoder, codec);
        let crf = match quality {
            "compact" => "26",
            "high" => "17",
            _ => "21",
        };
        cmd.args(["-map", "[outv]", "-r", &fps.to_string(), "-c:v", vcodec]);
        if vcodec.starts_with("libx") {
            cmd.args(["-crf", crf, "-preset", "veryfast"]);
        }
        cmd.args(["-movflags", "+faststart"]);
    }

    let out_str = out_path.to_string_lossy().to_string();
    cmd.arg(&out_str);

    let status = cmd
        .status()
        .map_err(|e| format!("无法启动 FFmpeg ({}): {}", ffmpeg.display(), e))?;

    if status.success() {
        Ok(out_str)
    } else {
        Err(format!("FFmpeg 导出失败，退出码: {:?}", status.code()))
    }
}
