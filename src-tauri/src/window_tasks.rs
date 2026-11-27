use serde::Serialize;
use std::{thread, time::Duration};

#[link(name = "user32")]
unsafe extern "system" {
    fn EnumWindows(callback: unsafe extern "system" fn(isize, isize) -> i32, data: isize) -> i32;
    fn IsWindowVisible(hwnd: isize) -> i32;
    fn IsIconic(hwnd: isize) -> i32;
    fn IsZoomed(hwnd: isize) -> i32;
    fn GetWindowTextW(hwnd: isize, buf: *mut u16, len: i32) -> i32;
    fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
    fn ShowWindowAsync(hwnd: isize, cmd: i32) -> i32;
    fn SetForegroundWindow(hwnd: isize) -> i32;
    fn GetForegroundWindow() -> isize;
}
#[derive(Serialize)]
pub struct WindowInfo {
    handle: String,
    pid: u32,
    title: String,
    minimized: bool,
    maximized: bool,
    foreground: bool,
}
fn inspect(hwnd: isize) -> Option<WindowInfo> {
    let mut buf = [0u16; 512];
    let mut pid = 0u32;
    unsafe {
        if IsWindowVisible(hwnd) == 0 {
            return None;
        }
        GetWindowThreadProcessId(hwnd, &mut pid);
        let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if n <= 0 || pid == 0 {
            return None;
        }
        Some(WindowInfo {
            handle: format!("{hwnd:x}"),
            pid,
            title: String::from_utf16_lossy(&buf[..n as usize]),
            minimized: IsIconic(hwnd) != 0,
            maximized: IsZoomed(hwnd) != 0,
            foreground: GetForegroundWindow() == hwnd,
        })
    }
}
unsafe extern "system" fn collect(hwnd: isize, data: isize) -> i32 {
    if let Some(item) = inspect(hwnd) {
        unsafe { (*(data as *mut Vec<WindowInfo>)).push(item) }
    }
    1
}
#[tauri::command]
pub fn windows_task_list() -> Vec<WindowInfo> {
    let mut list = Vec::new();
    unsafe { EnumWindows(collect, &mut list as *mut _ as isize) };
    list
}
#[tauri::command]
pub async fn windows_task_apply(
    handle: String,
    pid: u32,
    action: String,
) -> Result<WindowInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let hwnd = isize::from_str_radix(&handle, 16).map_err(|_| "Invalid window handle")?;
        if !inspect(hwnd).is_some_and(|w| w.pid == pid) {
            return Err("The selected window has closed".into());
        }
        unsafe {
            match action.as_str() {
                "focus" => {
                    if IsIconic(hwnd) != 0 {
                        ShowWindowAsync(hwnd, 9);
                    }
                    SetForegroundWindow(hwnd);
                }
                "minimize" => {
                    ShowWindowAsync(hwnd, 6);
                }
                "maximize" => {
                    ShowWindowAsync(hwnd, 3);
                }
                "restore" => {
                    ShowWindowAsync(hwnd, 9);
                }
                _ => return Err("Unknown window task".into()),
            }
        }
        for _ in 0..20 {
            let state = inspect(hwnd)
                .filter(|w| w.pid == pid)
                .ok_or("Window no longer exists")?;
            let ok = match action.as_str() {
                "focus" => state.foreground,
                "maximize" => state.maximized,
                "minimize" => state.minimized,
                _ => !state.minimized && !state.maximized,
            };
            if ok {
                return Ok(state);
            }
            thread::sleep(Duration::from_millis(40))
        }
        Err("Windows did not apply the requested window state".into())
    })
    .await
    .map_err(|e| e.to_string())?
}
