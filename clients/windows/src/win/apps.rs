//! Windows desktop app discovery and activation without simulated typing.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

use freefall_client_core::privacy::is_password_manager;
use freefall_client_core::protocol::DesktopContext;
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, SW_RESTORE, SetForegroundWindow, ShowWindowAsync,
};

use super::probe;
use crate::winlist::{self, RawWindow};

const CODE: &str = "Visual Studio Code";

fn app_key(name: &str) -> String {
    let key = name.trim().to_ascii_lowercase();
    match key.as_str() {
        "visual studio code" | "vs code" | "vscode" => "code".into(),
        "file explorer" => "explorer".into(),
        "windows settings" => "systemsettings".into(),
        "windows terminal" => "windowsterminal".into(),
        "task manager" => "taskmgr".into(),
        "mozilla firefox" => "firefox".into(),
        "google chrome" => "chrome".into(),
        "microsoft edge" => "msedge".into(),
        _ => key.strip_suffix(".exe").unwrap_or(&key).into(),
    }
}

fn display_name(exe: &str) -> &str {
    match exe {
        "code" => CODE,
        "explorer" => "File Explorer",
        "systemsettings" => "Windows Settings",
        "windowsterminal" => "Windows Terminal",
        "taskmgr" => "Task Manager",
        "firefox" => "Firefox",
        "chrome" => "Google Chrome",
        "msedge" => "Microsoft Edge",
        "discord" => "Discord",
        "antigravity" => "Antigravity",
        "notepad" => "Notepad",
        _ => exe,
    }
}

fn apps() -> Vec<(RawWindow, String, String)> {
    let mut paths = std::collections::HashMap::new();
    probe::raw_windows()
        .into_iter()
        .filter(|w| w.visible && !w.cloaked && !w.tool && !winlist::is_shell_window(&w.class))
        .filter_map(|window| {
            let (pid, _) = winlist::owner(&window);
            let path = paths.entry(pid).or_insert_with(|| probe::image_path(pid)).as_ref()?;
            let exe = path.rsplit(['\\', '/']).next()?.to_ascii_lowercase();
            let key = exe.strip_suffix(".exe")?;
            let title = probe::title(window.hwnd);
            if window.excluded_from_capture
                || title.trim().is_empty()
                || matches!(
                    key,
                    "electron" | "freefall" | "freefall-windows" | "freefall-fixture" | "textinputhost"
                )
                || is_password_manager(&exe, &title)
            {
                return None;
            }
            Some((window, key.into(), title))
        })
        .collect()
}

pub fn context([x, y, width, height]: [f64; 4]) -> DesktopContext {
    // SAFETY: a read-only HWND query.
    let front = unsafe { GetForegroundWindow() }.0 as isize;
    let mut names = BTreeSet::new();
    let mut active_window = None;
    for (window, key, title) in apps() {
        names.insert(display_name(&key).to_string());
        let [wx, wy, ww, wh] = window.rect();
        if window.hwnd == front && window.on_screen() && wx < x + width && x < wx + ww && wy < y + height && y < wy + wh
        {
            active_window = Some(title);
        }
    }
    DesktopContext {
        open_apps: names.into_iter().take(64).collect(),
        active_window,
    }
}

fn standard_installation(key: &str) -> Option<PathBuf> {
    let candidates: Vec<PathBuf> = match key {
        "code" => [
            ("LOCALAPPDATA", r"Programs\Microsoft VS Code\Code.exe"),
            ("ProgramFiles", r"Microsoft VS Code\Code.exe"),
        ]
        .into_iter()
        .filter_map(|(var, relative)| std::env::var_os(var).map(|p| PathBuf::from(p).join(relative)))
        .collect(),
        "notepad" | "explorer" => std::env::var_os("SystemRoot")
            .map(|root| PathBuf::from(root).join(format!("{key}.exe")))
            .into_iter()
            .collect(),
        _ => return None,
    };
    candidates.into_iter().find(|p| p.is_absolute() && p.is_file())
}

pub fn open(name: &str, stopped: impl Fn() -> bool) -> Result<(String, String), String> {
    let key = app_key(name);
    if key.is_empty()
        || !key
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err("open_not_found".into());
    }
    if stopped() {
        return Err("stopped by the user".into());
    }
    let current = apps().into_iter().find(|(_, exe, _)| exe == &key).map(|(w, _, _)| w);
    if let Some(window) = &current {
        activate(window);
        // VS Code's single-instance process can also restore its existing
        // workspace when Windows denies foreground activation to this client.
        if let Some(identified) = active(window, &key) {
            return Ok(identified);
        }
        if key != "code" {
            return Err("the existing app window could not be brought forward".into());
        }
    }
    let path = standard_installation(&key).ok_or("open_not_found")?;
    if stopped() {
        return Err("stopped by the user".into());
    }
    let mut command = Command::new(path);
    if key == "code" {
        command.arg("--reuse-window");
    }
    command.spawn().map_err(|_| "could not launch the app")?;
    let deadline = Instant::now() + Duration::from_secs(6);
    while Instant::now() < deadline && !stopped() {
        if let Some((window, _, _)) = apps().into_iter().find(|(_, exe, _)| exe == &key) {
            if let Some(identified) = active(&window, &key) {
                return Ok(identified);
            }
            // Windows may refuse the first SetForegroundWindow (foreground
            // lock, or the window still finishing its first paint): keep
            // asking until it is actually in front or the deadline passes.
            if !stopped() {
                activate(&window);
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    Err("the app did not become the foreground window".into())
}

fn activate(window: &RawWindow) {
    let handle = probe::hwnd(window.hwnd);
    if probe::pid_of(handle) != window.pid {
        return;
    }
    // SAFETY: no input is injected. The HWND still belongs to the window's pid.
    unsafe {
        if window.iconic {
            let _ = ShowWindowAsync(handle, SW_RESTORE);
        }
        // SetForegroundWindow is refused while another process holds the
        // foreground lock and this client was not started by the foreground
        // process (the usual case when Freefall is driven from the tray or a
        // script). Attaching this thread's input queue to the foreground
        // thread's for the call is the standard way automation tools ask
        // again; we detach immediately afterwards.
        let foreground = GetForegroundWindow();
        let fg_thread = if foreground.0.is_null() {
            0
        } else {
            GetWindowThreadProcessId(foreground, None)
        };
        let current = GetCurrentThreadId();
        let attached = fg_thread != 0
            && fg_thread != current
            && AttachThreadInput(current, fg_thread, true).as_bool();
        let _ = BringWindowToTop(handle);
        let _ = SetForegroundWindow(handle);
        if attached {
            let _ = AttachThreadInput(current, fg_thread, false);
        }
    }
}

fn active(window: &RawWindow, key: &str) -> Option<(String, String)> {
    // SAFETY: a read-only HWND query.
    let handle = unsafe { GetForegroundWindow() };
    if handle.0 as isize != window.hwnd || probe::pid_of(handle) != window.pid {
        return None;
    }
    let title = probe::title(window.hwnd);
    let title = if is_password_manager(&format!("{key}.exe"), &title) {
        String::new()
    } else {
        title
    };
    Some((display_name(key).into(), title))
}
