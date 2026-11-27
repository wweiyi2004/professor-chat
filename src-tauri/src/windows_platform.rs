//! Windows-only host operations. The shared host registers the IPC commands
//! and attaches its native generation shutdown hook.

use crate::android_platform::{
    FontInstallRequest, InstalledFont, normalize_sha256, validate_safe_segment, validate_service_id,
};
use std::{
    ffi::{OsString, c_void},
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{
    AppHandle, Emitter, Manager, Runtime, State, WebviewWindow, WindowEvent,
    async_runtime::{self, channel},
    ipc::{InvokeBody, Request, Response},
};
use tauri_plugin_http::reqwest::{Client, Url, redirect::Policy};
use tokio::sync::oneshot;

const CREDENTIAL_SERVICE: &str = "app.professorchat.client";
const FONT_LIMIT: usize = 32 * 1024 * 1024;
const FONT_HEADER_LIMIT: usize = 8192;
const SAVE_LIMIT: usize = 512 * 1024 * 1024;
static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);
const SHUTDOWN_ERROR: &str = "professor-chat://windows-shutdown-error";
const SHUTDOWN_REQUEST: &str = "professor-chat://windows-shutdown-request";

type ShutdownReply = oneshot::Sender<Result<(), String>>;

#[derive(Default)]
pub struct WindowsChatShutdown {
    ready: AtomicBool,
    sequence: AtomicU64,
    pending: Mutex<Option<(u64, ShutdownReply)>>,
}

#[tauri::command]
pub fn windows_chat_ready(shutdown: State<'_, WindowsChatShutdown>, ready: bool) {
    shutdown.ready.store(ready, Ordering::Release);
}

#[tauri::command]
pub fn windows_chat_shutdown_done(
    shutdown: State<'_, WindowsChatShutdown>,
    token: u64,
    error: Option<String>,
) -> Result<(), String> {
    let mut pending = shutdown
        .pending
        .lock()
        .map_err(|_| "Could not access the shutdown operation")?;
    if pending
        .as_ref()
        .is_some_and(|(expected, _)| *expected == token)
    {
        if let Some((_, reply)) = pending.take() {
            let _ = reply.send(error.map_or(Ok(()), Err));
        }
    }
    Ok(())
}

pub async fn wait_for_chat_shutdown<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let shutdown = app.state::<WindowsChatShutdown>();
    if !shutdown.ready.load(Ordering::Acquire) {
        return Ok(());
    }
    let token = shutdown.sequence.fetch_add(1, Ordering::Relaxed);
    let (reply, result) = oneshot::channel();
    *shutdown
        .pending
        .lock()
        .map_err(|_| "Could not start the shutdown operation")? = Some((token, reply));
    let outcome = match app.emit_to("main", SHUTDOWN_REQUEST, token) {
        Ok(()) => tokio::time::timeout(Duration::from_secs(15), result)
            .await
            .map_err(|_| "Timed out saving conversations before exit".to_string())
            .and_then(|ack| ack.map_err(|_| "The window did not confirm the save".to_string()))
            .and_then(|result| result),
        Err(error) => Err(error.to_string()),
    };
    if let Ok(mut pending) = shutdown.pending.lock() {
        pending.take();
    }
    outcome
}

fn credential(service_id: &str) -> Result<keyring::Entry, String> {
    let service_id = validate_service_id(service_id)?;
    let namespace = match crate::app_data::qa_directory()? {
        Some(dir) => format!(
            "{CREDENTIAL_SERVICE}.qa.{}",
            sha256(dir.to_string_lossy().as_bytes())?
        ),
        None => CREDENTIAL_SERVICE.to_owned(),
    };
    keyring::Entry::new(&namespace, &service_id).map_err(|error| error.to_string())
}

/// Rust clients obtain the secret at request time. IPC only exposes set, status and delete.
pub(crate) fn read_credential_secret(service_id: &str) -> Result<Option<String>, String> {
    match credential(service_id)?.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub fn windows_credential_has(service_id: String) -> Result<bool, String> {
    read_credential_secret(&service_id).map(|secret| secret.is_some())
}

#[tauri::command]
pub fn windows_credential_set(service_id: String, secret: String) -> Result<(), String> {
    if secret.trim().is_empty() {
        return Err("Credential must contain a value".into());
    }
    credential(&service_id)?
        .set_password(&secret)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn windows_credential_delete(service_id: String) -> Result<bool, String> {
    match credential(&service_id)?.delete_credential() {
        Ok(()) => Ok(true),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

/// Keep WebView2 and native requests alive on minimize. On normal close, invoke
/// the owner of native generation once, then exit after its stop-and-flush returns.
pub(crate) fn attach_shutdown<R, F, Fut>(window: &WebviewWindow<R>, shutdown: F)
where
    R: Runtime,
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<(), String>> + Send + 'static,
{
    let app = window.app_handle().clone();
    let closing = Arc::new(AtomicBool::new(false));
    let shutdown = Arc::new(shutdown);
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            if !closing.swap(true, Ordering::AcqRel) {
                let shutdown = shutdown.clone();
                let app = app.clone();
                let closing = closing.clone();
                async_runtime::spawn(async move {
                    let error = match async_runtime::spawn(async move { shutdown().await }).await {
                        Ok(Ok(())) => {
                            app.exit(0);
                            return;
                        }
                        Ok(Err(error)) => error,
                        Err(error) => error.to_string(),
                    };
                    closing.store(false, Ordering::Release);
                    let _ = app.emit(SHUTDOWN_ERROR, error);
                });
            }
        }
    });
}

#[repr(C)]
struct OpenFileName {
    size: u32,
    owner: *mut c_void,
    instance: *mut c_void,
    filter: *const u16,
    custom_filter: *mut u16,
    max_custom_filter: u32,
    filter_index: u32,
    file: *mut u16,
    max_file: u32,
    file_title: *mut u16,
    max_file_title: u32,
    initial_dir: *const u16,
    title: *const u16,
    flags: u32,
    file_offset: u16,
    file_extension: u16,
    default_extension: *const u16,
    custom_data: isize,
    hook: *mut c_void,
    template_name: *const u16,
    reserved: *mut c_void,
    reserved_flags: u32,
    extended_flags: u32,
}

#[link(name = "Comdlg32")]
unsafe extern "system" {
    fn GetSaveFileNameW(dialog: *mut OpenFileName) -> i32;
    fn CommDlgExtendedError() -> u32;
}

fn choose_file(owner: *mut c_void, name: &str) -> Result<Option<PathBuf>, String> {
    let mut path = vec![0u16; 32768];
    let suggested: Vec<_> = name.encode_utf16().collect();
    path[..suggested.len()].copy_from_slice(&suggested);
    let extension = Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.encode_utf16().chain([0]).collect::<Vec<_>>());
    let mut dialog = OpenFileName {
        size: size_of::<OpenFileName>() as u32,
        owner,
        instance: null_mut(),
        filter: null(),
        custom_filter: null_mut(),
        max_custom_filter: 0,
        filter_index: 0,
        file: path.as_mut_ptr(),
        max_file: path.len() as u32,
        file_title: null_mut(),
        max_file_title: 0,
        initial_dir: null(),
        title: null(),
        // Explorer dialog, no CWD changes, valid directory and confirmation on overwrite.
        flags: 0x0008_0000 | 0x0000_0008 | 0x0000_0800 | 0x0000_0002,
        file_offset: 0,
        file_extension: 0,
        default_extension: extension.as_ref().map_or(null(), |value| value.as_ptr()),
        custom_data: 0,
        hook: null_mut(),
        template_name: null(),
        reserved: null_mut(),
        reserved_flags: 0,
        extended_flags: 0,
    };
    // The C-layout structure and its UTF-16 buffers stay alive through the modal call.
    if unsafe { GetSaveFileNameW(&mut dialog) } == 0 {
        let code = unsafe { CommDlgExtendedError() };
        return if code == 0 {
            Ok(None)
        } else {
            Err(format!("Windows Save As dialog failed ({code:#x})"))
        };
    }
    let end = path
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(path.len());
    Ok(Some(PathBuf::from(OsString::from_wide(&path[..end]))))
}

fn save_frame(body: &InvokeBody) -> Result<(&str, &[u8]), String> {
    let InvokeBody::Raw(bytes) = body else {
        return Err("File export requires binary IPC".into());
    };
    let [lo, hi, rest @ ..] = bytes.as_slice() else {
        return Err("Invalid file export header".into());
    };
    let length = u16::from_le_bytes([*lo, *hi]) as usize;
    let (name, data) = rest
        .split_at_checked(length)
        .ok_or("Invalid file export header")?;
    let name = std::str::from_utf8(name).map_err(|_| "File name is not UTF-8")?;
    if name.is_empty()
        || name.len() > 1024
        || name.encode_utf16().count() > 255
        || name.ends_with([' ', '.'])
        || name
            .chars()
            .any(|ch| ch.is_control() || "/\\:*?\"<>|".contains(ch))
        || data.len() > SAVE_LIMIT
    {
        return Err("Invalid file name or export size".into());
    }
    Ok((name, data))
}

fn replace_file(path: &Path, parts: &[&[u8]]) -> io::Result<()> {
    let directory = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let suffix = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let staging = directory.join(format!(
        ".professor-chat-{}-{suffix}.tmp",
        std::process::id()
    ));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&staging)?;
    let result = (|| {
        for bytes in parts {
            file.write_all(bytes)?;
        }
        file.sync_all()
    })();
    drop(file);
    let result = result.and_then(|_| fs::rename(&staging, path));
    if result.is_err() {
        let _ = fs::remove_file(&staging);
    }
    result
}

#[tauri::command]
pub async fn windows_save_file<R: Runtime>(
    window: WebviewWindow<R>,
    request: Request<'_>,
) -> Result<bool, String> {
    let (name, bytes) = save_frame(request.body())?;
    let name = name.to_owned();
    let (send, mut receive) = channel(1);
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let result = owner
                .hwnd()
                .map_err(|error| error.to_string())
                .and_then(|hwnd| choose_file(hwnd.0, &name));
            let _ = send.try_send(result);
        })
        .map_err(|error| error.to_string())?;
    let Some(path) = receive
        .recv()
        .await
        .ok_or("Windows Save As dialog was closed")??
    else {
        return Ok(false);
    };
    let bytes = bytes.to_vec();
    async_runtime::spawn_blocking(move || replace_file(&path, &[&bytes]))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    Ok(true)
}

#[link(name = "bcrypt")]
unsafe extern "system" {
    fn BCryptHash(
        algorithm: *mut c_void,
        secret: *const u8,
        secret_size: u32,
        input: *const u8,
        input_size: u32,
        output: *mut u8,
        output_size: u32,
    ) -> i32;
}

fn sha256(bytes: &[u8]) -> Result<String, String> {
    let mut digest = [0u8; 32];
    let size = u32::try_from(bytes.len()).map_err(|_| "SHA-256 input exceeds the limit")?;
    // 0x41 is BCRYPT_SHA256_ALG_HANDLE. All byte buffers live until the call returns.
    let status = unsafe {
        BCryptHash(
            0x41usize as *mut c_void,
            null(),
            0,
            bytes.as_ptr(),
            size,
            digest.as_mut_ptr(),
            32,
        )
    };
    if status < 0 {
        return Err(format!("Windows SHA-256 failed ({status:#x})"));
    }
    Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn font_directory<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(crate::app_data::local_data(app)?.join("windows-fonts"))
}

fn font_path(root: &Path, id: &str, version: &str) -> Result<PathBuf, String> {
    let id = validate_safe_segment(id, "fontId")?;
    let version = validate_safe_segment(version, "version")?;
    Ok(root
        .join(sha256(id.as_bytes())?)
        .join(format!("{}.font", sha256(version.as_bytes())?)))
}

fn font_type(bytes: &[u8]) -> Result<(&'static str, &'static str), String> {
    match bytes.get(..4) {
        Some(b"wOF2") => Ok(("woff2", "font/woff2")),
        Some(b"wOFF") => Ok(("woff", "font/woff")),
        Some(b"OTTO") => Ok(("otf", "font/otf")),
        Some(b"\x00\x01\x00\x00") => Ok(("ttf", "font/ttf")),
        _ => Err("Unsupported font file format".into()),
    }
}

fn read_font_header(file: &mut File) -> Result<InstalledFont, String> {
    let mut length = [0u8; 4];
    file.read_exact(&mut length)
        .map_err(|error| error.to_string())?;
    let length = u32::from_le_bytes(length) as usize;
    if !(1..=FONT_HEADER_LIMIT).contains(&length) {
        return Err("Invalid font cache header".into());
    }
    let mut header = vec![0; length];
    file.read_exact(&mut header)
        .map_err(|error| error.to_string())?;
    serde_json::from_slice(&header).map_err(|error| error.to_string())
}

fn entries(path: &Path) -> Result<Vec<PathBuf>, String> {
    match fs::read_dir(path) {
        Ok(entries) => entries
            .map(|entry| {
                entry
                    .map(|entry| entry.path())
                    .map_err(|error| error.to_string())
            })
            .collect(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub async fn windows_font_install<R: Runtime>(
    app: AppHandle<R>,
    request: FontInstallRequest,
) -> Result<InstalledFont, String> {
    let id = validate_safe_segment(&request.font_id, "fontId")?;
    let version = validate_safe_segment(&request.version, "version")?;
    let family = request.family_name.trim();
    if family.is_empty() || family.len() > 200 || family.chars().any(char::is_control) {
        return Err("Invalid font family name".into());
    }
    let max = match request.max_bytes {
        Some(limit) if limit > 0 && limit <= FONT_LIMIT as i64 => limit as usize,
        None => FONT_LIMIT,
        _ => return Err("Invalid font download limit".into()),
    };
    let expected = normalize_sha256(&request.expected_sha256)?;
    let url = Url::parse(&request.url).map_err(|error| error.to_string())?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err("Font download requires an HTTPS URL without credentials".into());
    }
    let path = font_path(&font_directory(&app)?, &id, &version)?;
    let mut response = Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(120))
        .redirect(Policy::limited(5))
        .build()
        .map_err(|error| error.to_string())?
        .get(url)
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(|error| error.without_url().to_string())?;
    if response
        .content_length()
        .is_some_and(|length| length > max as u64)
    {
        return Err("Font download exceeds the byte limit".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| error.without_url().to_string())?
    {
        if chunk.len() > max - bytes.len() {
            return Err("Font download exceeds the byte limit".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let (extension, mime) = font_type(&bytes)?;
    if sha256(&bytes)? != expected {
        return Err("Font SHA-256 does not match the catalog".into());
    }
    let metadata = InstalledFont {
        file_name: format!("{id}-{version}.{extension}"),
        font_id: id,
        version,
        family_name: family.to_owned(),
        mime_type: mime.into(),
        sha256: expected,
        size_bytes: bytes.len() as i64,
        local_path: path.to_string_lossy().into_owned(),
        installed_at_ms: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64,
    };
    async_runtime::spawn_blocking(move || {
        let header = serde_json::to_vec(&metadata).map_err(|error| error.to_string())?;
        if header.len() > FONT_HEADER_LIMIT {
            return Err("Font cache header exceeds the byte limit".into());
        }
        let directory = path.parent().ok_or("Font cache path is invalid")?;
        fs::create_dir_all(directory).map_err(|error| error.to_string())?;
        replace_file(
            &path,
            &[&(header.len() as u32).to_le_bytes(), &header, &bytes],
        )
        .map_err(|error| error.to_string())?;
        Ok(metadata)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn windows_font_list<R: Runtime>(app: AppHandle<R>) -> Result<Vec<InstalledFont>, String> {
    let mut fonts = Vec::new();
    for directory in entries(&font_directory(&app)?)?
        .into_iter()
        .filter(|path| path.is_dir())
    {
        for path in entries(&directory)?
            .into_iter()
            .filter(|path| path.extension().is_some_and(|ext| ext == "font"))
        {
            if let Ok(mut file) = File::open(path) {
                if let Ok(font) = read_font_header(&mut file) {
                    fonts.push(font);
                }
            }
        }
    }
    fonts.sort_by(|a, b| (&a.font_id, &a.version).cmp(&(&b.font_id, &b.version)));
    Ok(fonts)
}

#[tauri::command]
pub fn windows_font_remove<R: Runtime>(
    app: AppHandle<R>,
    font_id: String,
    version: String,
) -> Result<bool, String> {
    let path = font_path(&font_directory(&app)?, &font_id, &version)?;
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub async fn windows_font_read<R: Runtime>(
    app: AppHandle<R>,
    font_id: String,
    version: String,
) -> Result<Response, String> {
    let path = font_path(&font_directory(&app)?, &font_id, &version)?;
    async_runtime::spawn_blocking(move || {
        let mut file = File::open(path).map_err(|error| error.to_string())?;
        let font = read_font_header(&mut file)?;
        let mut bytes = Vec::new();
        file.take(FONT_LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| error.to_string())?;
        if font.font_id != font_id
            || font.version != version
            || font.size_bytes != bytes.len() as i64
            || bytes.len() > FONT_LIMIT
            || sha256(&bytes)? != font.sha256
        {
            return Err("Font cache content failed validation".into());
        }
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(name: &str, bytes: &[u8]) -> InvokeBody {
        InvokeBody::Raw(
            [
                &(name.len() as u16).to_le_bytes()[..],
                name.as_bytes(),
                bytes,
            ]
            .concat(),
        )
    }

    #[test]
    fn export_frame_accepts_unicode_and_rejects_paths() {
        let input = frame("论文记录.zip", b"archive");
        assert_eq!(
            save_frame(&input).unwrap(),
            ("论文记录.zip", &b"archive"[..])
        );
        assert!(save_frame(&frame("..\\record.zip", &[])).is_err());
        assert!(save_frame(&frame("export.zip.", &[])).is_err());
        assert!(save_frame(&InvokeBody::Raw(vec![4, 0, 1])).is_err());
    }

    #[test]
    fn native_hash_and_font_format_match_catalog_fields() {
        assert_eq!(
            sha256(b"abc").unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(font_type(b"wOF2").unwrap(), ("woff2", "font/woff2"));
        assert!(font_type(b"html").is_err());
        let root = Path::new("windows-fonts");
        assert!(font_path(root, "..", "1").is_err());
        assert_ne!(
            font_path(root, "paper-font", "1").unwrap(),
            font_path(root, "paper-font", "2").unwrap()
        );
    }
}
