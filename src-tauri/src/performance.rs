use serde::Serialize;
use std::process::Command;
use sysinfo::System;

#[derive(Debug, Clone, Serialize)]
pub struct NativeResourceStats {
    pub cpu_usage_percent: f32,
    pub memory_used_mb: u64,
    pub memory_total_mb: u64,
    pub detected_encoder: String,
}

pub fn probe_best_hardware_encoder() -> String {
    let output = Command::new("ffmpeg")
        .args(["-hide_banner", "-encoders"])
        .output();

    if let Ok(out) = output {
        let text = String::from_utf8_lossy(&out.stdout);
        if text.contains("h264_nvenc") {
            return "NVIDIA NVENC".to_string();
        }
        if text.contains("h264_qsv") {
            return "Intel QSV".to_string();
        }
        if text.contains("h264_amf") {
            return "AMD AMF".to_string();
        }
        return "CPU libx264".to_string();
    }
    "FFmpeg 未安装（使用内置导出）".to_string()
}

pub fn read_system_resources(cached_encoder: &str) -> NativeResourceStats {
    let mut sys = System::new_all();
    sys.refresh_cpu_usage();
    sys.refresh_memory();

    let cpu = sys.global_cpu_usage();
    let used_mb = sys.used_memory() / (1024 * 1024);
    let total_mb = sys.total_memory() / (1024 * 1024);

    NativeResourceStats {
        cpu_usage_percent: cpu,
        memory_used_mb: used_mb,
        memory_total_mb: total_mb,
        detected_encoder: cached_encoder.to_string(),
    }
}

/// Adjusts the current Windows process priority class so low-power / eco mode
/// never starves foreground productivity apps during capture or export.
pub fn set_process_priority(level: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::System::Threading::{
            GetCurrentProcess, SetPriorityClass, BELOW_NORMAL_PRIORITY_CLASS,
            HIGH_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS,
        };

        let class = match level {
            "below-normal" => BELOW_NORMAL_PRIORITY_CLASS,
            "high" => HIGH_PRIORITY_CLASS,
            _ => NORMAL_PRIORITY_CLASS,
        };
        unsafe {
            SetPriorityClass(GetCurrentProcess(), class)
                .map_err(|e| format!("SetPriorityClass failed: {e}"))?;
        }
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = level;
        Ok(())
    }
}
