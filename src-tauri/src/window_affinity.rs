use tauri::WebviewWindow;

/// Excludes the recording island / teleprompter window from Windows 11 screen capture.
/// Uses Tauri v2's native `set_content_protected`, which invokes Win32
/// `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)` on Windows 10 2004+ / Windows 11.
pub fn set_window_capture_exclusion(window: &WebviewWindow, exclude: bool) -> Result<bool, String> {
    window
        .set_content_protected(exclude)
        .map_err(|e| format!("Failed to toggle capture exclusion: {e}"))?;
    Ok(true)
}
