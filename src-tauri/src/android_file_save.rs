use crate::{android_platform, model_http};
use serde::Deserialize;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, Runtime, ipc::Request};

const STAGING_DIR: &str = "document-exports";
const SAVE_LIMIT: u64 = 512 * 1024 * 1024;
const MAX_CHUNK_BYTES: usize = 256 * 1024;
const STALE_AFTER: Duration = Duration::from_secs(24 * 60 * 60);
static NEXT: AtomicU64 = AtomicU64::new(0);
static APPEND_LOCK: Mutex<()> = Mutex::new(());

fn staging_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|path| path.join(STAGING_DIR))
        .map_err(|error| error.to_string())
}

fn staging_file<R: Runtime>(app: &AppHandle<R>, ticket: &str) -> Result<PathBuf, String> {
    let name = android_platform::validate_safe_segment(ticket, "document ticket")?;
    if !name.starts_with("save-") {
        return Err("Invalid document ticket".into());
    }
    Ok(staging_dir(app)?.join(name))
}

#[tauri::command]
pub fn android_save_begin<R: Runtime>(app: AppHandle<R>) -> Result<String, String> {
    let dir = staging_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    for entry in fs::read_dir(&dir)
        .map_err(|error| error.to_string())?
        .flatten()
    {
        let old = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age > STALE_AFTER);
        if old && entry.file_name().to_string_lossy().starts_with("save-") {
            let _ = fs::remove_file(entry.path());
        }
    }
    let sequence = NEXT.fetch_add(1, Ordering::Relaxed);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_nanos();
    let ticket = format!("save-{now:x}-{sequence:x}");
    OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(dir.join(&ticket))
        .map_err(|error| error.to_string())?;
    Ok(ticket)
}

#[derive(Deserialize)]
struct DocumentChunk {
    ticket: String,
    offset: u64,
}

#[tauri::command]
pub fn android_save_append<R: Runtime>(
    app: AppHandle<R>,
    request: Request<'_>,
) -> Result<(), String> {
    let (header, bytes): (DocumentChunk, Vec<u8>) = model_http::decode_frame_with_limit(
        request.body(),
        "document save",
        1024,
        MAX_CHUNK_BYTES,
    )?;
    if header.offset.saturating_add(bytes.len() as u64) > SAVE_LIMIT {
        return Err("The document exceeds the local export size limit".into());
    }
    let file = staging_file(&app, &header.ticket)?;
    let _guard = APPEND_LOCK.lock().map_err(|error| error.to_string())?;
    let mut target = OpenOptions::new()
        .append(true)
        .open(file)
        .map_err(|error| error.to_string())?;
    if target.metadata().map_err(|error| error.to_string())?.len() != header.offset {
        return Err("Unexpected document chunk offset".into());
    }
    target.write_all(&bytes).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn android_save_finish<R: Runtime>(
    app: AppHandle<R>,
    ticket: String,
    filename: String,
    mime_type: String,
    size: u64,
) -> Result<bool, String> {
    let staged = staging_file(&app, &ticket)?;
    let result = async {
        if filename.trim().is_empty()
            || filename.len() > 255
            || filename
                .chars()
                .any(|c| c.is_control() || c == '/' || c == '\\')
        {
            return Err("Invalid export filename".into());
        }
        if size > SAVE_LIMIT
            || fs::metadata(&staged)
                .map_err(|error| error.to_string())?
                .len()
                != size
        {
            return Err("The staged document size does not match the export".into());
        }
        android_platform::save_staged_document(&app, &ticket, &filename, &mime_type).await
    }
    .await;
    let _ = fs::remove_file(staged);
    result
}

#[tauri::command]
pub fn android_save_cancel<R: Runtime>(app: AppHandle<R>, ticket: String) -> Result<(), String> {
    match fs::remove_file(staging_file(&app, &ticket)?) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}
