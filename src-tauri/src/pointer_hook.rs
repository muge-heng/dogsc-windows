use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NormalizedPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePointerEvent {
    pub time: f64,
    pub location: NormalizedPoint,
    pub kind: String, // "move" | "leftClick" | "rightClick"
    pub cursor_asset_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeRecordingMarker {
    pub id: String,
    pub time: f64,
    pub label: String,
}

pub struct GlobalPointerRecorder {
    stop_flag: Arc<AtomicBool>,
    events: Arc<Mutex<Vec<NativePointerEvent>>>,
    markers: Arc<Mutex<Vec<NativeRecordingMarker>>>,
    handle: Option<JoinHandle<()>>,
}

impl GlobalPointerRecorder {
    /// Starts a lock-free 60Hz global desktop mouse, click, and Ctrl+Alt+M marker sampler
    /// normalized to the captured monitor/region rectangle.
    pub fn start(origin_x: i32, origin_y: i32, width: i32, height: i32, fps: u32) -> Self {
        let stop_flag = Arc::new(AtomicBool::new(false));
        let events = Arc::new(Mutex::new(Vec::<NativePointerEvent>::with_capacity(2048)));
        let markers = Arc::new(Mutex::new(Vec::<NativeRecordingMarker>::new()));

        let stop_clone = Arc::clone(&stop_flag);
        let events_clone = Arc::clone(&events);
        let markers_clone = Arc::clone(&markers);
        let interval = Duration::from_millis((1000 / fps.clamp(24, 60)) as u64);
        let safe_w = width.max(1) as f64;
        let safe_h = height.max(1) as f64;

        let handle = thread::spawn(move || {
            let start_time = Instant::now();
            let mut prev_left = false;
            let mut prev_right = false;
            let mut prev_marker_chord = false;
            let mut marker_seq: usize = 0;
            let mut last_x = -1.0_f64;
            let mut last_y = -1.0_f64;

            while !stop_clone.load(Ordering::Relaxed) {
                #[cfg(target_os = "windows")]
                {
                    use windows::Win32::Foundation::POINT;
                    use windows::Win32::UI::Input::KeyboardAndMouse::{
                        GetAsyncKeyState, VK_CONTROL, VK_LBUTTON, VK_MENU, VK_RBUTTON,
                    };
                    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

                    let t = start_time.elapsed().as_secs_f64();

                    // Global Ctrl+Alt+M edit marker hotkey (works inside any fullscreen app)
                    let ctrl_down =
                        unsafe { (GetAsyncKeyState(VK_CONTROL.0 as i32) as u16 & 0x8000) != 0 };
                    let alt_down =
                        unsafe { (GetAsyncKeyState(VK_MENU.0 as i32) as u16 & 0x8000) != 0 };
                    let m_down = unsafe { (GetAsyncKeyState(0x4D) as u16 & 0x8000) != 0 };
                    let chord = ctrl_down && alt_down && m_down;
                    if chord && !prev_marker_chord {
                        marker_seq += 1;
                        if let Ok(mut list) = markers_clone.lock() {
                            list.push(NativeRecordingMarker {
                                id: format!("mk-{}", marker_seq),
                                time: (t * 100.0).round() / 100.0,
                                label: format!("剪辑标记 #{}", marker_seq),
                            });
                        }
                    }
                    prev_marker_chord = chord;

                    let mut pt = POINT { x: 0, y: 0 };
                    let ok = unsafe { GetCursorPos(&mut pt) }.is_ok();
                    if ok {
                        let nx = ((pt.x - origin_x) as f64 / safe_w).clamp(0.0, 1.0);
                        let ny = ((pt.y - origin_y) as f64 / safe_h).clamp(0.0, 1.0);
                        let left_down =
                            unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0 };
                        let right_down =
                            unsafe { (GetAsyncKeyState(VK_RBUTTON.0 as i32) as u16 & 0x8000) != 0 };

                        let mut kind: Option<&'static str> = None;
                        if left_down && !prev_left {
                            kind = Some("leftClick");
                        } else if right_down && !prev_right {
                            kind = Some("rightClick");
                        } else if (nx - last_x).abs() > 0.0025 || (ny - last_y).abs() > 0.0025 {
                            kind = Some("move");
                        }

                        if let Some(k) = kind {
                            last_x = nx;
                            last_y = ny;
                            if let Ok(mut list) = events_clone.lock() {
                                list.push(NativePointerEvent {
                                    time: (t * 1000.0).round() / 1000.0,
                                    location: NormalizedPoint { x: nx, y: ny },
                                    kind: k.to_string(),
                                    cursor_asset_id: if k == "move" {
                                        "arrow".to_string()
                                    } else {
                                        "pointer".to_string()
                                    },
                                });
                            }
                        }

                        prev_left = left_down;
                        prev_right = right_down;
                    }
                }

                thread::sleep(interval);
            }
        });

        Self {
            stop_flag,
            events,
            markers,
            handle: Some(handle),
        }
    }

    pub fn stop(mut self) -> (Vec<NativePointerEvent>, Vec<NativeRecordingMarker>) {
        self.stop_flag.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
        let evs = self.events.lock().map(|v| v.clone()).unwrap_or_default();
        let mks = self.markers.lock().map(|v| v.clone()).unwrap_or_default();
        (evs, mks)
    }
}
