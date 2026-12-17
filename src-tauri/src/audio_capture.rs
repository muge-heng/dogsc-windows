use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, SampleFormat, Stream, StreamConfig};
use hound::{SampleFormat as HoundSampleFormat, WavSpec, WavWriter};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceInfo {
    pub id: String,
    pub name: String,
    pub kind: String, // "mic" | "system"
}

pub fn list_audio_devices() -> Vec<AudioDeviceInfo> {
    let host = cpal::default_host();
    let mut devices = Vec::new();

    if let Some(out_dev) = host.default_output_device() {
        let name = out_dev
            .name()
            .unwrap_or_else(|_| "默认系统音频 (WASAPI Loopback)".into());
        devices.push(AudioDeviceInfo {
            id: "system-default".into(),
            name: format!("系统声音 · {}", name),
            kind: "system".into(),
        });
    }

    if let Ok(inputs) = host.input_devices() {
        for (idx, dev) in inputs.enumerate() {
            if let Ok(name) = dev.name() {
                devices.push(AudioDeviceInfo {
                    id: format!("mic-{}", idx),
                    name,
                    kind: "mic".into(),
                });
            }
        }
    }

    devices
}

struct ActiveTrack {
    stream: Stream,
    writer: Arc<Mutex<Option<WavWriter<BufWriter<File>>>>>,
    path: PathBuf,
}

impl ActiveTrack {
    fn stop(self) -> Option<PathBuf> {
        drop(self.stream);
        if let Ok(mut guard) = self.writer.lock() {
            if let Some(w) = guard.take() {
                let _ = w.finalize();
            }
        }
        if self.path.exists()
            && std::fs::metadata(&self.path)
                .map(|m| m.len())
                .unwrap_or(0)
                > 64
        {
            Some(self.path)
        } else {
            let _ = std::fs::remove_file(&self.path);
            None
        }
    }
}

fn spawn_wav_capture_track(device: &Device, out_path: &Path) -> Result<ActiveTrack, String> {
    // On Windows WASAPI, default_output_device() exposes loopback via build_input_stream()
    let supported = device
        .default_input_config()
        .or_else(|_| device.default_output_config())
        .map_err(|e| format!("无法读取音频设备配置: {}", e))?;

    let sample_format = supported.sample_format();
    let config: StreamConfig = supported.into();

    let spec = WavSpec {
        channels: config.channels,
        sample_rate: config.sample_rate.0,
        bits_per_sample: 16,
        sample_format: HoundSampleFormat::Int,
    };

    let wav_writer = WavWriter::create(out_path, spec)
        .map_err(|e| format!("无法创建音频文件 {}: {}", out_path.display(), e))?;
    let writer = Arc::new(Mutex::new(Some(wav_writer)));
    let writer_cb = Arc::clone(&writer);

    let err_fn = |err: cpal::StreamError| {
        eprintln!("WASAPI audio stream error: {}", err);
    };

    let stream = match sample_format {
        SampleFormat::F32 => device.build_input_stream(
            &config,
            move |data: &[f32], _: &cpal::InputCallbackInfo| {
                if let Ok(mut guard) = writer_cb.lock() {
                    if let Some(ref mut w) = *guard {
                        for &s in data {
                            let clamped = (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
                            let _ = w.write_sample(clamped);
                        }
                    }
                }
            },
            err_fn,
            None,
        ),
        SampleFormat::I16 => device.build_input_stream(
            &config,
            move |data: &[i16], _: &cpal::InputCallbackInfo| {
                if let Ok(mut guard) = writer_cb.lock() {
                    if let Some(ref mut w) = *guard {
                        for &s in data {
                            let _ = w.write_sample(s);
                        }
                    }
                }
            },
            err_fn,
            None,
        ),
        SampleFormat::U16 => device.build_input_stream(
            &config,
            move |data: &[u16], _: &cpal::InputCallbackInfo| {
                if let Ok(mut guard) = writer_cb.lock() {
                    if let Some(ref mut w) = *guard {
                        for &s in data {
                            let centered = (s as i32 - 32768) as i16;
                            let _ = w.write_sample(centered);
                        }
                    }
                }
            },
            err_fn,
            None,
        ),
        _ => return Err("不支持的音频采样格式".into()),
    }
    .map_err(|e| format!("无法启动 WASAPI 音频采集流: {}", e))?;

    stream
        .play()
        .map_err(|e| format!("无法开始录制音频流: {}", e))?;

    Ok(ActiveTrack {
        stream,
        writer,
        path: out_path.to_path_buf(),
    })
}

/// Send-safe handle wrapping the dedicated WASAPI audio capture thread
/// (since `cpal::Stream` is `!Send` on Windows).
pub struct AudioCaptureHandle {
    stop_tx: Option<mpsc::Sender<()>>,
    join_handle: Option<JoinHandle<(Option<PathBuf>, Option<PathBuf>)>>,
}

impl AudioCaptureHandle {
    pub fn start(
        record_system: bool,
        record_mic: bool,
        mic_device_name: Option<String>,
        sys_wav_path: PathBuf,
        mic_wav_path: PathBuf,
    ) -> Self {
        if !record_system && !record_mic {
            return Self {
                stop_tx: None,
                join_handle: None,
            };
        }

        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let join_handle = thread::spawn(move || {
            let host = cpal::default_host();

            let system_track = if record_system {
                host.default_output_device()
                    .and_then(|dev| spawn_wav_capture_track(&dev, &sys_wav_path).ok())
            } else {
                None
            };

            let mic_track = if record_mic {
                let chosen_mic = mic_device_name
                    .as_deref()
                    .and_then(|target| {
                        host.input_devices()
                            .ok()?
                            .find(|d| d.name().map(|n| n == target).unwrap_or(false))
                    })
                    .or_else(|| host.default_input_device());

                chosen_mic.and_then(|dev| spawn_wav_capture_track(&dev, &mic_wav_path).ok())
            } else {
                None
            };

            // Wait until stop signal is received
            let _ = stop_rx.recv();

            let sys = system_track.and_then(|t| t.stop());
            let mic = mic_track.and_then(|t| t.stop());
            (sys, mic)
        });

        Self {
            stop_tx: Some(stop_tx),
            join_handle: Some(join_handle),
        }
    }

    pub fn stop(mut self) -> (Option<PathBuf>, Option<PathBuf>) {
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
        if let Some(h) = self.join_handle.take() {
            h.join().unwrap_or((None, None))
        } else {
            (None, None)
        }
    }
}
