use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};

pub(crate) fn local_data<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    if let Some(dir) = qa_directory()? {
        return Ok(dir);
    }
    app.path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "windows")]
pub(crate) fn qa_directory() -> Result<Option<PathBuf>, String> {
    if let Some(path) = std::env::var_os("PROFESSOR_CHAT_QA_DATA_DIR") {
        use std::{fs, path::Path};
        let path = Path::new(&path);
        if !path.is_absolute() {
            return Err("Testing data directory must be absolute".into());
        }
        let dir = fs::canonicalize(path).map_err(|error| error.to_string())?;
        let temp = fs::canonicalize(std::env::temp_dir()).map_err(|error| error.to_string())?;
        if dir == temp || !dir.starts_with(temp) {
            return Err("Testing data directory must be inside the temporary directory".into());
        }
        let marker = fs::read_to_string(dir.join(".professor-chat-qa"))
            .map_err(|_| "Missing Professor Chat testing data directory marker")?;
        if marker.trim() != "professor-chat-qa-v1" {
            return Err("Invalid Professor Chat testing data directory marker".into());
        }
        return Ok(Some(dir));
    }
    Ok(None)
}
