//! Application-owned streaming transport. The disk journal remains readable if the
//! originating WebView disappears, and the next reader starts at byte zero.

use crate::android_platform::{
    GenerationTaskFinish, finish_generation_foreground, validate_safe_segment,
};
use crate::model_http::{ModelHttp, Operation, ResponseHead, decode_request, perform_request};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{
    AppHandle, Manager, Runtime, State,
    async_runtime::{spawn, spawn_blocking},
    ipc::{Request, Response},
};
use tokio::sync::watch;
use tokio::time::{Instant, MissedTickBehavior, interval_at};

const MAX_JOURNAL: u64 = 64 * 1024 * 1024;
const READ_BYTES: usize = 64 * 1024;
const JOURNAL_FLUSH_INTERVAL: Duration = Duration::from_millis(60);

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GenerationInput {
    task_id: String,
    session_id: String,
    reply_id: String,
    workspace: Option<String>,
    base_blocks: Vec<Value>,
    operation: Option<Operation>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoverableGeneration {
    task_id: String,
    session_id: String,
    reply_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplayResponse {
    head: ResponseHead,
    base_blocks: Vec<Value>,
    operation: Operation,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Terminal {
    Done,
    Error,
    Interrupted,
    Stopped,
    Timeout,
}

impl Terminal {
    fn status(self) -> &'static str {
        match self {
            Self::Done => "done",
            Self::Error => "error",
            Self::Interrupted => "interrupted",
            Self::Stopped => "stopped",
            Self::Timeout => "timeout",
        }
    }
}

struct Running {
    cancel: watch::Sender<Option<Terminal>>,
    // Published bytes have already reached the journal.
    progress: watch::Sender<u64>,
    finished: watch::Sender<bool>,
}

#[derive(Default)]
pub(crate) struct GenerationReplay(Mutex<HashMap<PathBuf, Arc<Running>>>);

fn directory<R: Runtime>(app: &AppHandle<R>, workspace: Option<&str>) -> Result<PathBuf, String> {
    Ok(crate::app_data::local_data(app)?
        .join("generation-streams")
        .join(crate::chat_storage::workspace_filename(workspace)?))
}

fn task_path<R: Runtime>(
    app: &AppHandle<R>,
    workspace: Option<&str>,
    task_id: &str,
) -> Result<PathBuf, String> {
    Ok(directory(app, workspace)?.join(validate_safe_segment(task_id, "taskId")?))
}

fn string_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn write_json<T: Serialize>(path: &Path, name: &str, value: &T) -> Result<(), String> {
    let temp = path.join(format!("{name}.part"));
    let mut file = File::create(&temp).map_err(string_error)?;
    serde_json::to_writer(&mut file, value).map_err(string_error)?;
    file.sync_all().map_err(string_error)?;
    drop(file);
    fs::rename(temp, path.join(name)).map_err(string_error)
}

fn read_json<T: DeserializeOwned>(path: &Path, name: &str) -> Result<Option<T>, String> {
    match File::open(path.join(name)) {
        Ok(file) => serde_json::from_reader(file)
            .map(Some)
            .map_err(string_error),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(string_error(error)),
    }
}

impl GenerationReplay {
    fn task(&self, path: &Path) -> Result<Option<Arc<Running>>, String> {
        Ok(self.0.lock().map_err(string_error)?.get(path).cloned())
    }

    #[cfg(target_os = "android")]
    pub(crate) fn cancel_android(&self, task_id: &str, kind: &str) {
        if let Ok(tasks) = self.0.lock() {
            for (_, task) in tasks.iter().filter(|(path, _)| {
                path.file_name().and_then(|name| name.to_str()) == Some(task_id)
            }) {
                let terminal = match kind {
                    "stop" => Terminal::Stopped,
                    "timeout" => Terminal::Timeout,
                    "task_removed" => Terminal::Interrupted,
                    _ => continue,
                };
                task.cancel.send_if_modified(|value| {
                    if value.is_some() {
                        return false;
                    }
                    *value = Some(terminal);
                    true
                });
            }
        }
    }
}

/// Mirrors the three clients' terminal predicates for the foreground notification.
/// The frontend protocol decoders remain responsible for applying the full output.
fn terminal_from_sse(operation: Operation, event: &[u8], data: &[u8]) -> Option<Terminal> {
    if event == b"error" {
        return Some(Terminal::Error);
    }
    let value: Value = serde_json::from_slice(data).ok()?;
    if value["error"].is_object() || value["type"] == "error" {
        return Some(Terminal::Error);
    }
    match operation {
        Operation::Messages | Operation::Anthropic if value["type"] == "message_stop" => {
            Some(Terminal::Done)
        }
        Operation::Gemini
            if value["candidates"][0]["finishReason"].is_string()
                || value["promptFeedback"]["blockReason"].is_string() =>
        {
            Some(Terminal::Done)
        }
        Operation::Responses
            if matches!(
                value["type"].as_str(),
                Some("response.completed" | "response.incomplete")
            ) =>
        {
            Some(Terminal::Done)
        }
        Operation::Responses if value["type"] == "response.failed" => Some(Terminal::Error),
        Operation::Chat | Operation::ChatPrefix => {
            match value["choices"][0]["finish_reason"].as_str() {
                Some("aborted" | "insufficient_system_resource") => Some(Terminal::Error),
                Some(_) => Some(Terminal::Done),
                None => None,
            }
        }
        _ => None,
    }
}

#[derive(Default)]
struct EventBoundary {
    line: Vec<u8>,
    event: Vec<u8>,
    data: Vec<u8>,
    previous_cr: bool,
}

impl EventBoundary {
    fn read(&mut self, operation: Operation, bytes: &[u8]) -> Option<Terminal> {
        for &byte in bytes {
            let skip = self.previous_cr && byte == b'\n';
            self.previous_cr = byte == b'\r';
            if skip {
                continue;
            }
            if !matches!(byte, b'\r' | b'\n') {
                self.line.push(byte);
                continue;
            }
            if self.line.is_empty() {
                let terminal = terminal_from_sse(operation, &self.event, &self.data);
                self.event.clear();
                self.data.clear();
                if terminal.is_some() {
                    return terminal;
                }
            } else if let Some(value) = self.line.strip_prefix(b"data:") {
                if !self.data.is_empty() {
                    self.data.push(b'\n');
                }
                self.data
                    .extend_from_slice(value.strip_prefix(b" ").unwrap_or(value));
            } else if let Some(value) = self.line.strip_prefix(b"event:") {
                self.event.clear();
                self.event
                    .extend_from_slice(value.strip_prefix(b" ").unwrap_or(value));
            }
            self.line.clear();
        }
        None
    }
}

#[tauri::command]
pub(crate) async fn generation_replay_open<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, GenerationReplay>,
    http: State<'_, ModelHttp>,
    request: Request<'_>,
) -> Result<(), String> {
    let mut pending = decode_request(request.body(), 4 * 1024 * 1024)?;
    let operation = pending.operation();
    if !matches!(
        operation,
        Operation::Messages
            | Operation::Anthropic
            | Operation::Gemini
            | Operation::Chat
            | Operation::ChatPrefix
            | Operation::Responses
    ) {
        return Err("Generation replay requires a streaming model operation".into());
    }
    let mut input = pending.generation().ok_or("Missing generation metadata")?;
    input.operation = Some(operation);
    let path = task_path(&app, input.workspace.as_deref(), &input.task_id)?;
    let running = {
        let mut tasks = state.0.lock().map_err(string_error)?;
        if tasks.contains_key(&path) || path.exists() {
            return Err("Generation already exists".into());
        }
        fs::create_dir_all(&path).map_err(string_error)?;
        if let Err(error) = write_json(&path, "meta.json", &input) {
            let _ = fs::remove_dir_all(&path);
            return Err(error);
        }
        let running = Arc::new(Running {
            cancel: watch::channel(None).0,
            progress: watch::channel(0).0,
            finished: watch::channel(false).0,
        });
        tasks.insert(path.clone(), running.clone());
        running
    };
    let client = http.client.clone();
    spawn(async move {
        let mut cancel = running.cancel.subscribe();
        let terminal = tokio::select! {
            biased;
            cancelled = cancel.wait_for(Option::is_some) => cancelled
                .ok().and_then(|status| *status).unwrap_or(Terminal::Stopped),
            terminal = async {
                let (head, response) = perform_request(app.clone(), client, pending).await?;
                write_json(&path, "head.json", &head)?;
                let mut response = response.ok_or("The model response has no body")?;
                let mut stream = OpenOptions::new().create_new(true).write(true).open(path.join("stream")).map_err(string_error)?;
                let mut length = 0;
                let mut published = 0;
                let mut events = EventBoundary::default();
                let mut timer = interval_at(Instant::now() + JOURNAL_FLUSH_INTERVAL, JOURNAL_FLUSH_INTERVAL);
                timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
                loop {
                    // Sync and publish the first bytes immediately. Amortize subsequent
                    // disk syncs and WebView IPC while preserving a durable replay cursor.
                    let chunk = tokio::select! {
                        biased;
                        _ = timer.tick(), if length > published => {
                            stream.sync_data().map_err(string_error)?;
                            running.progress.send_replace(length);
                            published = length;
                            continue;
                        }
                        chunk = response.chunk() => chunk.map_err(|error| error.without_url().to_string())?,
                    };
                    let Some(bytes) = chunk else { break };
                    length += bytes.len() as u64;
                    if length > MAX_JOURNAL {
                        return Err("Generation stream exceeds storage limit".to_owned());
                    }
                    stream.write_all(&bytes).map_err(string_error)?;
                    let terminal = events.read(operation, &bytes);
                    if published == 0 || length - published >= READ_BYTES as u64 || terminal.is_some() {
                        stream.sync_data().map_err(string_error)?;
                        running.progress.send_replace(length);
                        published = length;
                        timer.reset();
                    }
                    if let Some(terminal) = terminal {
                        return Ok(terminal);
                    }
                }
                Ok::<Terminal, String>(if head.status < 300 { Terminal::Interrupted } else { Terminal::Error })
            } => terminal.unwrap_or(Terminal::Error),
        };
        // A cancellation or truncated connection may precede the next timer tick.
        // Make its remaining bytes available before readers observe termination.
        let terminal = match OpenOptions::new().write(true).open(path.join("stream")) {
            Ok(stream) => match stream.sync_data().and_then(|()| stream.metadata()) {
                Ok(meta) => { running.progress.send_replace(meta.len()); terminal }
                Err(_) => Terminal::Error,
            },
            Err(_) => terminal,
        };
        let _ = write_json(&path, "terminal.json", &terminal);
        running.finished.send_replace(true);
        if let Ok(mut tasks) = app.state::<GenerationReplay>().0.lock() {
            tasks.remove(&path);
        }
        let _ = spawn_blocking(move || {
            finish_generation_foreground(
                &app,
                GenerationTaskFinish {
                    task_id: input.task_id,
                    status: terminal.status().to_owned(),
                    title: None,
                    preview: None,
                    notify_on_finish: Some(false),
                },
            )
        })
        .await;
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn generation_replay_list<R: Runtime>(
    app: AppHandle<R>,
    workspace: Option<String>,
) -> Result<Vec<RecoverableGeneration>, String> {
    let path = directory(&app, workspace.as_deref())?;
    spawn_blocking(move || {
        let mut result = Vec::new();
        if !path.exists() {
            return Ok(result);
        }
        for entry in fs::read_dir(path).map_err(string_error)? {
            let path = entry.map_err(string_error)?.path();
            if let Ok(Some(meta)) = read_json::<GenerationInput>(&path, "meta.json") {
                result.push(RecoverableGeneration {
                    task_id: meta.task_id,
                    session_id: meta.session_id,
                    reply_id: meta.reply_id,
                });
            }
        }
        Ok(result)
    })
    .await
    .map_err(string_error)?
}

#[tauri::command]
pub(crate) async fn generation_replay_attach<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, GenerationReplay>,
    workspace: Option<String>,
    task_id: String,
) -> Result<Option<ReplayResponse>, String> {
    let path = task_path(&app, workspace.as_deref(), &task_id)?;
    let task = state.task(&path)?;
    let Some(meta) = read_json::<GenerationInput>(&path, "meta.json")? else {
        return Ok(None);
    };
    // Headers are normally ready before the first bytes. Waiting for first progress
    // (or completion) also covers empty responses and process restarts.
    if let Some(task) = task {
        let mut progress = task.progress.subscribe();
        let mut finished = task.finished.subscribe();
        if !path.join("head.json").exists() {
            tokio::select! {
                _ = progress.wait_for(|bytes| *bytes > 0) => {},
                _ = finished.wait_for(|done| *done) => {},
            }
        }
    }
    let head =
        read_json(&path, "head.json")?.ok_or("The generation ended before response headers")?;
    Ok(Some(ReplayResponse {
        head,
        base_blocks: meta.base_blocks,
        operation: meta.operation.ok_or("Missing generation protocol")?,
    }))
}

#[tauri::command]
pub(crate) async fn generation_replay_read<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, GenerationReplay>,
    workspace: Option<String>,
    task_id: String,
    offset: u64,
) -> Result<Response, String> {
    let path = task_path(&app, workspace.as_deref(), &task_id)?;
    let task = state.task(&path)?;
    let limit = if let Some(task) = task {
        let mut progress = task.progress.subscribe();
        let mut finished = task.finished.subscribe();
        tokio::select! {
            _ = progress.wait_for(|bytes| *bytes > offset) => {},
            _ = finished.wait_for(|done| *done) => {},
        }
        Some(*progress.borrow())
    } else {
        None
    };
    spawn_blocking(move || {
        let available = match limit {
            Some(limit) => limit,
            None => fs::metadata(path.join("stream"))
                .map(|meta| meta.len())
                .unwrap_or(0),
        };
        let length = available.saturating_sub(offset).min(READ_BYTES as u64) as usize;
        if length == 0 {
            let terminal = read_json::<Terminal>(&path, "terminal.json")?;
            let code = match terminal {
                Some(Terminal::Stopped) => 2,
                Some(Terminal::Timeout) => 3,
                _ => 0,
            };
            return Ok(Response::new(vec![code]));
        }
        let mut file = File::open(path.join("stream")).map_err(string_error)?;
        file.seek(SeekFrom::Start(offset)).map_err(string_error)?;
        let mut frame = vec![1; length + 1];
        file.read_exact(&mut frame[1..]).map_err(string_error)?;
        Ok(Response::new(frame))
    })
    .await
    .map_err(string_error)?
}

#[tauri::command]
pub(crate) fn generation_replay_cancel<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, GenerationReplay>,
    workspace: Option<String>,
    task_id: String,
) -> Result<(), String> {
    let path = task_path(&app, workspace.as_deref(), &task_id)?;
    if let Some(task) = state.task(&path)? {
        task.cancel.send_if_modified(|value| {
            if value.is_some() {
                return false;
            }
            *value = Some(Terminal::Stopped);
            true
        });
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn generation_replay_acknowledge<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, GenerationReplay>,
    workspace: Option<String>,
    task_id: String,
) -> Result<(), String> {
    let path = task_path(&app, workspace.as_deref(), &task_id)?;
    if let Some(task) = state.task(&path)? {
        let mut finished = task.finished.subscribe();
        let _ = finished.wait_for(|done| *done).await;
    }
    match fs::remove_dir_all(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(string_error(error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_notification_waits_for_a_complete_event_in_each_protocol() {
        let fixtures: &[(Operation, &[u8], &[u8])] = &[
            (
                Operation::Messages,
                b"event: message_stop\r\ndata: {\"type\":\"message_stop\"}\r",
                b"\n\r\n",
            ),
            (
                Operation::Chat,
                b"data: {\"choices\":[{\"finish_reason\":\"stop\"}]}\n",
                b"\n",
            ),
            (
                Operation::Responses,
                b"data: {\"type\":\n",
                b"data: \"response.completed\"}\n\n",
            ),
        ];
        for &(operation, start, end) in fixtures {
            let mut events = EventBoundary::default();
            assert!(events.read(operation, start).is_none());
            assert!(matches!(events.read(operation, end), Some(Terminal::Done)));
        }
        let mut events = EventBoundary::default();
        assert!(matches!(
            events.read(
                Operation::Chat,
                b"data: {\"choices\":[{\"finish_reason\":\"aborted\"}]}\n\n"
            ),
            Some(Terminal::Error)
        ));
    }
}
