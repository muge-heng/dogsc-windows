use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct CaptureSourceItem {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub width: i32,
    pub height: i32,
}

pub fn enumerate_capture_sources() -> Vec<CaptureSourceItem> {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};
        let w = unsafe { GetSystemMetrics(SM_CXSCREEN) }.max(1280);
        let h = unsafe { GetSystemMetrics(SM_CYSCREEN) }.max(720);
        vec![
            CaptureSourceItem {
                id: "display-primary".into(),
                name: format!("主显示器 ({} x {})", w, h),
                kind: "display".into(),
                width: w,
                height: h,
            },
            CaptureSourceItem {
                id: "window-active".into(),
                name: "选择单个应用窗口 (WGC)".into(),
                kind: "window".into(),
                width: w,
                height: h,
            },
            CaptureSourceItem {
                id: "area-custom".into(),
                name: "自定义框选区域".into(),
                kind: "area".into(),
                width: 1280,
                height: 720,
            },
        ]
    }

    #[cfg(not(target_os = "windows"))]
    {
        vec![
            CaptureSourceItem {
                id: "display-primary".into(),
                name: "主显示器 (1920 x 1080)".into(),
                kind: "display".into(),
                width: 1920,
                height: 1080,
            },
        ]
    }
}
