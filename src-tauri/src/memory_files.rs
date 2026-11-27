//! Materialize confirmed Markdown from the durable workspace snapshot.

use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

pub(crate) const WORKSPACE_KEY: &str = "m2d-workspace";
const MANIFEST: &str = ".memory-files.json";

fn known_segment(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 192
        && value != "."
        && value != ".."
        && !value.ends_with('.')
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric()
                || matches!(character, '.' | '-' | '_' | '\u{4e00}'..='\u{9fff}')
        })
        && !matches!(
            value
                .split('.')
                .next()
                .unwrap_or_default()
                .to_ascii_uppercase()
                .as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        )
}

fn hashed_segment(value: &str) -> String {
    format!("id-{:x}", Sha256::digest(value.as_bytes()))
}

fn segment(value: &str) -> String {
    if value.len() <= 189 && known_segment(value) {
        value.to_owned()
    } else {
        hashed_segment(value)
    }
}

fn checked_rel(relative: &str) -> Result<Vec<&str>, String> {
    let parts: Vec<_> = relative.split('/').collect();
    let shape = matches!(
        parts.as_slice(),
        ["memories", "global", _] | ["projects", _, "memories", _]
    );
    if !shape || !relative.ends_with(".md") || parts.iter().any(|part| !known_segment(part)) {
        return Err("Invalid memory original path".into());
    }
    Ok(parts)
}

pub(crate) fn normalize_paths(snapshot: &mut Value) {
    let mut seen = BTreeSet::new();
    for entry in snapshot
        .get_mut("memories")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        if entry["status"] != "confirmed" {
            continue;
        }
        let Some(id) = entry["id"].as_str() else {
            continue;
        };
        let prefix = match entry["scope"].as_str() {
            Some("global") => "memories/global".to_owned(),
            Some("project") => {
                let Some(project_id) = entry["projectId"].as_str() else {
                    continue;
                };
                format!("projects/{}/memories", segment(project_id))
            }
            _ => continue,
        };
        let mut path = format!("{prefix}/{}.md", segment(id));
        if !seen.insert(path.to_ascii_lowercase()) {
            path = format!("{prefix}/{}.md", hashed_segment(id));
            seen.insert(path.to_ascii_lowercase());
        }
        entry["relPath"] = Value::String(path);
    }
}

fn io_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Reparse points include both symbolic links and directory junctions.
        return meta.file_attributes() & 0x400 != 0;
    }
    #[cfg(not(windows))]
    meta.file_type().is_symlink()
}

fn safe_metadata(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if is_link(&meta) => Err("Memory originals cannot use redirected paths".into()),
        Ok(meta) => Ok(Some(meta)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(io_error(error)),
    }
}

fn ensure_dir(path: &Path) -> Result<(), String> {
    match safe_metadata(path)? {
        Some(meta) if meta.is_dir() => Ok(()),
        Some(_) => Err("Memory original directory is occupied".into()),
        None => fs::create_dir(path).map_err(io_error),
    }
}

fn materialized_path(
    root: &Path,
    relative: &str,
    create_parents: bool,
) -> Result<Option<PathBuf>, String> {
    let parts = checked_rel(relative)?;
    let (file, parents) = parts.split_last().ok_or("Missing memory filename")?;
    let mut path = root.to_path_buf();
    for part in parents {
        path.push(part);
        if create_parents {
            ensure_dir(&path)?;
        } else if !safe_metadata(&path)?.is_some_and(|meta| meta.is_dir()) {
            return Ok(None);
        }
    }
    Ok(Some(path.join(file)))
}

fn read_file(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match safe_metadata(path)? {
        Some(meta) if meta.is_file() => fs::read(path).map(Some).map_err(io_error),
        Some(_) => Err("Memory original path is occupied".into()),
        None => Ok(None),
    }
}

fn write_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if read_file(path)?.as_deref() == Some(bytes) {
        return Ok(());
    }
    let temp = path.with_extension("materializing");
    remove_file(&temp)?;
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temp)
        .map_err(io_error)?;
    file.write_all(bytes).map_err(io_error)?;
    file.sync_all().map_err(io_error)?;
    drop(file);
    fs::rename(temp, path).map_err(io_error)
}

fn remove_file(path: &Path) -> Result<(), String> {
    match safe_metadata(path)? {
        Some(meta) if meta.is_file() => fs::remove_file(path).map_err(io_error),
        Some(_) => Err("Memory original path is occupied".into()),
        None => Ok(()),
    }
}

pub(crate) fn sync_memory_originals(dir: &Path, snapshot: &Value) -> Result<(), String> {
    let mut sources = BTreeMap::new();
    for entry in snapshot["memories"].as_array().into_iter().flatten() {
        if entry["status"] == "confirmed"
            && entry["id"].is_string()
            && (entry["scope"] == "global"
                || (entry["scope"] == "project" && entry["projectId"].is_string()))
        {
            if let (Some(relative), Some(body)) =
                (entry["relPath"].as_str(), entry["markdown"].as_str())
            {
                checked_rel(relative)?;
                sources.insert(relative, body);
            }
        }
    }
    if sources.is_empty() && safe_metadata(dir)?.is_none() {
        return Ok(());
    }
    ensure_dir(
        dir.parent()
            .ok_or("Missing workspace originals directory")?,
    )?;
    ensure_dir(dir)?;
    let manifest = dir.join(MANIFEST);
    let prior: BTreeSet<String> = read_file(&manifest)?
        .map(|raw| serde_json::from_slice(&raw))
        .transpose()
        .map_err(io_error)?
        .unwrap_or_default();
    let expected: BTreeSet<_> = sources.keys().map(|path| (*path).to_owned()).collect();
    // Record every file about to be written first. A failed write or process
    // restart can then repair it or remove it when the memory is dismissed.
    let inventory: BTreeSet<_> = prior.union(&expected).cloned().collect();
    write_file(
        &manifest,
        &serde_json::to_vec(&inventory).map_err(io_error)?,
    )?;
    for (relative, body) in sources {
        let path =
            materialized_path(dir, relative, true)?.ok_or("Cannot create memory original path")?;
        write_file(&path, body.as_bytes())?;
    }
    for relative in prior.difference(&expected) {
        if let Some(path) = materialized_path(dir, relative, false)? {
            remove_file(&path)?;
            remove_file(&path.with_extension("materializing"))?;
        }
    }
    write_file(&manifest, &serde_json::to_vec(&expected).map_err(io_error)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn markdown_originals_preserve_bytes_across_copies_and_retry() {
        let base = std::env::temp_dir().join(format!("professor-memory-{}", std::process::id()));
        fs::create_dir(&base).unwrap();
        let root = base.join("workspace-originals");
        let live = root.join("live");
        let copy = root.join("copy-example");
        let mut snapshot = json!({"memories": [
            {"id":"a","scope":"global","status":"confirmed","relPath":"../../other.md","markdown":"# 数据\n"},
            {"id":"b","scope":"project","projectId":"proj","status":"candidate","markdown":"draft"},
            {"id":"c","scope":"project","projectId":"../outside","status":"confirmed","markdown":"# 记录"}
        ]});
        normalize_paths(&mut snapshot);
        assert_eq!(snapshot["memories"][0]["relPath"], "memories/global/a.md");
        assert!(
            snapshot["memories"][2]["relPath"]
                .as_str()
                .unwrap()
                .starts_with("projects/id-")
        );
        sync_memory_originals(&live, &snapshot).unwrap();
        sync_memory_originals(&copy, &snapshot).unwrap();
        assert_eq!(
            fs::read_to_string(live.join("memories/global/a.md")).unwrap(),
            "# 数据\n"
        );
        assert!(!live.join("projects/proj/memories/b.md").exists());
        let target = live.join("memories/global/a.md");
        fs::remove_file(&target).unwrap();
        fs::create_dir(&target).unwrap();
        assert!(sync_memory_originals(&live, &snapshot).is_err());
        fs::remove_dir(&target).unwrap();
        sync_memory_originals(&live, &snapshot).unwrap();
        snapshot["memories"][0]["status"] = json!("dismissed");
        sync_memory_originals(&live, &snapshot).unwrap();
        assert!(!target.exists());
        assert!(copy.join("memories/global/a.md").is_file());
        fs::remove_dir_all(base).unwrap();
    }
}
