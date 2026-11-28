//! Native transport for the existing chat, attachment and speech endpoints.
//! Credentials are indexed by the canonical base URL inside the host.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Arc, time::Duration};
use tauri::{
    AppHandle, Manager, Resource, ResourceId, Runtime, State, Webview,
    async_runtime::{Mutex, spawn_blocking},
    ipc::{InvokeBody, Request, Response as IpcResponse},
};
use tauri_plugin_http::reqwest::{
    Client, Method, Response, Url,
    header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderValue},
    redirect::Policy,
};
use tokio::sync::watch;

const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 128 * 1024 * 1024;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Operation {
    Balance,
    Messages,
    Chat,
    ChatPrefix,
    Anthropic,
    Gemini,
    Responses,
    UploadFile,
    DeleteFile,
    Transcribe,
    Synthesize,
    ImageGenerate,
    ImageEdit,
}

impl Operation {
    fn endpoint(self) -> (Method, &'static [&'static str]) {
        match self {
            Self::Balance => (Method::GET, &["user", "balance"]),
            Self::Messages => (Method::POST, &["anthropic", "v1", "messages"]),
            Self::Chat => (Method::POST, &["chat", "completions"]),
            Self::ChatPrefix => (Method::POST, &["beta", "chat", "completions"]),
            Self::Responses => (Method::POST, &["responses"]),
            Self::Anthropic => (Method::POST, &["messages"]),
            Self::Gemini => (Method::POST, &["models"]),
            Self::UploadFile => (Method::POST, &["anthropic", "v1", "files"]),
            Self::DeleteFile => (Method::DELETE, &["anthropic", "v1", "files"]),
            Self::Transcribe => (Method::POST, &["v1", "tools", "asr"]),
            Self::Synthesize => (Method::POST, &["v1", "tools", "tts"]),
            Self::ImageGenerate => (Method::POST, &["images", "generations"]),
            Self::ImageEdit => (Method::POST, &["images", "edits"]),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RequestOptions {
    base_url: String,
    operation: Operation,
    file_id: Option<String>,
    model: Option<String>,
    content_type: Option<String>,
    files_beta: Option<bool>,
    service_id: Option<String>,
    generation: Option<crate::generation_replay::GenerationInput>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResponseHead {
    pub status: u16,
    pub status_text: String,
    pub content_type: Option<String>,
    #[serde(default)]
    pub quota: BTreeMap<String, String>,
    pub has_body: bool,
}

pub struct ModelHttp {
    pub(crate) client: Client,
    public_client: Client,
    pub(crate) credential_write: Mutex<()>,
}

impl ModelHttp {
    pub fn new() -> Result<Self, String> {
        let client = Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(30))
            .build()
            .map_err(network_error)?;
        let public_client = Client::builder()
            .redirect(Policy::limited(5))
            .connect_timeout(Duration::from_secs(30))
            .build()
            .map_err(network_error)?;
        Ok(Self {
            client,
            public_client,
            credential_write: Mutex::new(()),
        })
    }
}

pub(crate) struct PendingRequest {
    options: RequestOptions,
    base_url: Url,
    url: Url,
    bytes: Vec<u8>,
}

impl PendingRequest {
    pub(crate) fn operation(&self) -> Operation {
        self.options.operation
    }

    pub(crate) fn generation(&mut self) -> Option<crate::generation_replay::GenerationInput> {
        self.options.generation.take()
    }
}

struct ModelRequest {
    pending: Mutex<Option<PendingRequest>>,
    response: Mutex<Option<Response>>,
    cancellation: watch::Sender<bool>,
}

impl Resource for ModelRequest {
    fn close(self: Arc<Self>) {
        self.cancellation.send_replace(true);
    }
}

fn network_error(error: tauri_plugin_http::reqwest::Error) -> String {
    error.without_url().to_string()
}

fn parse_base_url(input: &str) -> Result<Url, String> {
    let url = Url::parse(input.trim()).map_err(|_| "Invalid model service URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Invalid model service URL".into());
    }
    Ok(url)
}

fn credential_id(url: &Url) -> String {
    let digest = Sha256::digest(url.as_str().trim_end_matches('/'));
    format!("chat-v1-{digest:x}")
}

pub(crate) fn profile_credential_id(url: &Url, service_id: Option<&str>) -> Result<String, String> {
    let Some(service_id) = service_id else {
        return Ok(credential_id(url));
    };
    let service_id = crate::android_platform::validate_service_id(service_id)?;
    if !service_id.starts_with("model-") || service_id.len() == "model-".len() {
        return Err("Invalid model profile ID".into());
    }
    let mut hash = Sha256::new();
    hash.update(url.as_str().trim_end_matches('/'));
    hash.update([0]);
    hash.update(service_id);
    Ok(format!("chat-profile-v1-{:x}", hash.finalize()))
}

fn endpoint(base: &Url, parts: &[&str], file_id: Option<&str>) -> Result<Url, String> {
    let mut url = base.clone();
    let trimmed = base.path().trim_end_matches('/');
    url.set_path(trimmed);
    {
        let mut path = url
            .path_segments_mut()
            .map_err(|_| "Invalid model service URL")?;
        path.pop_if_empty();
        path.extend(parts.iter().copied());
        if let Some(file_id) = file_id {
            if file_id.is_empty() || matches!(file_id, "." | "..") || file_id.len() > 1024 {
                return Err("Invalid remote attachment ID".into());
            }
            path.push(file_id);
        }
    }
    Ok(url)
}

pub(crate) fn read_secret<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
) -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    return crate::android_platform::read_credential_secret(app, id);
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        return crate::windows_platform::read_credential_secret(id);
    }
    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    {
        let _ = (app, id);
        Err("Native model credentials are unavailable".into())
    }
}

pub(crate) fn write_secret<R: Runtime>(
    app: &AppHandle<R>,
    id: String,
    secret: String,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return crate::android_platform::write_credential_secret(app, &id, &secret);
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        return crate::windows_platform::windows_credential_set(id, secret);
    }
    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    {
        let _ = (app, id, secret);
        Err("Native model credentials are unavailable".into())
    }
}

fn authenticate(
    builder: tauri_plugin_http::reqwest::RequestBuilder,
    anthropic: bool,
    secret: &str,
) -> Result<tauri_plugin_http::reqwest::RequestBuilder, String> {
    let key = if anthropic {
        secret.to_owned()
    } else {
        format!("Bearer {secret}")
    };
    let mut value = HeaderValue::from_str(&key).map_err(|_| "Invalid API Key")?;
    value.set_sensitive(true);
    Ok(builder.header(
        if anthropic {
            "x-api-key"
        } else {
            AUTHORIZATION.as_str()
        },
        value,
    ))
}

#[tauri::command]
pub async fn model_credential_status<R: Runtime>(
    app: AppHandle<R>,
    base_url: String,
    service_id: Option<String>,
) -> Result<bool, String> {
    if crate::chatgpt::is_profile(service_id.as_deref()) {
        return Ok(base_url.trim_end_matches('/') == crate::chatgpt::API
            && crate::chatgpt::configured(&app, service_id.as_deref())?);
    }
    let id = profile_credential_id(&parse_base_url(&base_url)?, service_id.as_deref())?;
    spawn_blocking(move || read_secret(&app, &id).map(|secret| secret.is_some()))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn opencode_editor<R: Runtime>(
    app: AppHandle<R>,
    service: State<'_, ModelHttp>,
    operation: String,
    key: Option<String>,
    session: Option<String>,
    model: Option<String>,
    source: Option<String>,
    instruction: Option<String>,
) -> Result<serde_json::Value, String> {
    const BASE: &str = "https://opencode.ai/inference/go/openai/v1";
    let id = profile_credential_id(&parse_base_url(BASE)?, Some("model-opencode-editor"))?;
    let token = match key {
        Some(k) if operation == "models" && !k.trim().is_empty() => k,
        _ => read_secret(&app, &id)?.ok_or("Configure OpenCode Go in the code editor")?,
    };
    let request = match operation.as_str() {
        "models" => service.client.get(format!("{BASE}/models")),
        "usage" => service
            .client
            .get("https://opencode.ai/inference/go/v1/usage"),
        "edit" => {
            let model = model.ok_or("Missing model")?;
            let source = source.ok_or("Missing source")?;
            let instruction = instruction.ok_or("Missing change request")?;
            let session = crate::android_platform::validate_service_id(
                session.as_deref().ok_or("Missing coding session")?,
            )?;
            if model.len() > 200 || source.len() > 1000000 || instruction.len() > 16000 {
                return Err("Input too large".into());
            }
            service.client.post(format!("{BASE}/chat/completions")).header("x-opencode-session",session)
                .header(CONTENT_TYPE,"application/json").body(serde_json::json!({"model":model,"messages":[
                {"role":"system","content":"You edit HTML and SVG. Return the full edited source without markdown fences. The user reviews changes before applying."},
                {"role":"user","content":format!("Requested edit:\\n{instruction}\\nCurrent source:\\n{source}")}]}).to_string())
        }
        _ => return Err("Unsupported code operation".into()),
    };
    let res = request
        .bearer_auth(token)
        .header(
            "user-agent",
            concat!("ProfessorChat-CodeEditor/", env!("CARGO_PKG_VERSION")),
        )
        .timeout(Duration::from_secs(90))
        .send()
        .await
        .map_err(network_error)?;
    if !res.status().is_success() {
        return Err(format!("OpenCode HTTP {}", res.status().as_u16()));
    }
    serde_json::from_slice(&res.bytes().await.map_err(network_error)?)
        .map_err(|_| "Invalid OpenCode response".into())
}

fn profile_probe_target(base: &Url, url: &Url, method: &str) -> bool {
    if url.origin() != base.origin()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    let root = base.path().trim_end_matches('/');
    let Some(relative) = url.path().strip_prefix(root) else {
        return false;
    };
    let path = ["/v1", "/v1beta", "/anthropic/v1"]
        .into_iter()
        .find_map(|prefix| relative.strip_prefix(prefix).filter(|s| s.starts_with('/')))
        .unwrap_or(relative);
    match method {
        "GET" => {
            path == "/models"
                && url
                    .query_pairs()
                    .all(|(key, _)| matches!(key.as_ref(), "pageToken" | "after" | "after_id"))
        }
        "POST" => {
            matches!(path, "/chat/completions" | "/responses" | "/messages")
                && url.query().is_none()
                || path
                    .strip_prefix("/models/")
                    .is_some_and(|s| !s.contains('/') && s.ends_with(":streamGenerateContent"))
                    && url.query() == Some("alt=sse")
        }
        _ => false,
    }
}

#[tauri::command]
pub async fn model_profile_probe<R: Runtime>(
    app: AppHandle<R>,
    service: State<'_, ModelHttp>,
    profile_id: String,
    base_url: String,
    url: String,
    method: String,
    auth: String,
    body: Option<String>,
) -> Result<serde_json::Value, String> {
    let base = parse_base_url(&base_url)?;
    let target = Url::parse(&url).map_err(|_| "Invalid model probe URL")?;
    if !profile_probe_target(&base, &target, &method)
        || body.as_ref().is_some_and(|v| v.len() > 64 * 1024)
        || crate::chatgpt::is_profile(Some(&profile_id))
    {
        return Err("Probe is outside the saved model service".into());
    }
    let slot = profile_credential_id(&base, Some(&profile_id))?;
    let key = spawn_blocking(move || read_secret(&app, &slot))
        .await
        .map_err(|err| err.to_string())??
        .ok_or("This model has no saved API key")?;
    let mut builder = if method == "GET" {
        service
            .client
            .get(target)
            .header(ACCEPT, "application/json")
    } else {
        service
            .client
            .post(target)
            .header(ACCEPT, "text/event-stream")
    };
    builder = match auth.as_str() {
        "anthropic" => builder
            .header("x-api-key", key)
            .header("anthropic-version", "2023-06-01"),
        "gemini" => builder.header("x-goog-api-key", key),
        "bearer" => builder.bearer_auth(key),
        _ => return Err("Unsupported model probe authentication".into()),
    };
    if let Some(data) = body {
        builder = builder.header(CONTENT_TYPE, "application/json").body(data);
    }
    let mut response = builder
        .timeout(Duration::from_secs(25))
        .send()
        .await
        .map_err(network_error)?;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if bytes.len().saturating_add(chunk.len()) > 2 * 1024 * 1024 {
            return Err("Model response too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(
        serde_json::json!({"status":status,"contentType":content_type,"body":String::from_utf8_lossy(&bytes)}),
    )
}

#[tauri::command]
pub async fn model_profile_copy_key<R: Runtime>(
    app: AppHandle<R>,
    service: State<'_, ModelHttp>,
    base_url: String,
    source_id: String,
    target_id: String,
    target_base_url: String,
) -> Result<(), String> {
    let base = parse_base_url(&base_url)?;
    let target = parse_base_url(&target_base_url)?;
    if !profile_probe_target(&base, &endpoint(&target, &["models"], None)?, "GET")
        || [source_id.as_str(), target_id.as_str()]
            .iter()
            .any(|id| crate::chatgpt::is_profile(Some(id)))
    {
        return Err("The saved key can only be copied within the same model service".into());
    }
    let original = profile_credential_id(&base, Some(&source_id))?;
    let destination = profile_credential_id(&target, Some(&target_id))?;
    if original == destination {
        return Ok(());
    }
    let _guard = service.credential_write.lock().await;
    spawn_blocking(move || {
        let key = read_secret(&app, &original)?.ok_or("This model has no saved API key")?;
        write_secret(&app, destination.clone(), key.clone())?;
        if base_url == crate::billing::OD && target_base_url == crate::billing::OD {
            crate::billing::clone_opendesign_authorization(&app, &original, &destination, &key)?;
        }
        Ok(())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProfileRef {
    id: String,
    base_url: String,
}

#[tauri::command]
pub async fn model_profile_identities<R: Runtime>(
    app: AppHandle<R>,
    profiles: Vec<ModelProfileRef>,
) -> Result<serde_json::Value, String> {
    if profiles.len() > 100 {
        return Err("Too many model profiles".into());
    }
    spawn_blocking(move || {
        let mut groups = BTreeMap::<(String, String), (String, bool)>::new();
        let mut found = Vec::new();
        for profile in profiles {
            if crate::chatgpt::is_profile(Some(&profile.id)) {
                continue;
            }
            let Ok(base) = parse_base_url(&profile.base_url) else {
                continue;
            };
            let Ok(slot) = profile_credential_id(&base, Some(&profile.id)) else {
                continue;
            };
            let Some(key) = read_secret(&app, &slot).ok().flatten() else {
                continue;
            };
            let endpoint = base.as_str().trim_end_matches('/').to_string();
            let subscription = endpoint == crate::billing::OD
                && crate::billing::has_opendesign_authorization(&app, &slot, &key);
            let identity = (endpoint, key);
            let group = groups
                .entry(identity.clone())
                .or_insert_with(|| (profile.id.clone(), false));
            group.1 |= subscription;
            found.push((profile.id, identity));
        }
        let identities: Vec<_> = found.into_iter().filter_map(|(id, identity)| {
            let (account, subscription) = groups.get(&identity)?;
            Some(serde_json::json!({ "id": id, "account": account, "subscription": subscription }))
        }).collect();
        Ok(serde_json::json!(identities))
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn model_profile_matching_ids<R: Runtime>(
    app: AppHandle<R>,
    base_url: String,
    candidates: Vec<String>,
    secret: Option<String>,
    source_id: Option<String>,
) -> Result<Vec<String>, String> {
    if candidates.len() > 100 {
        return Err("Too many model profiles".into());
    }
    let base = parse_base_url(&base_url)?;
    spawn_blocking(move || {
        let key = match (secret, source_id) {
            (Some(key), None) => Some(key),
            (None, Some(id)) if !crate::chatgpt::is_profile(Some(&id)) => {
                read_secret(&app, &profile_credential_id(&base, Some(&id))?)?
            }
            _ => None,
        };
        let Some(key) = key else {
            return Ok(Vec::new());
        };
        let mut matching = Vec::new();
        for id in candidates
            .into_iter()
            .filter(|id| !crate::chatgpt::is_profile(Some(id)))
        {
            let slot = profile_credential_id(&base, Some(&id))?;
            if read_secret(&app, &slot).ok().flatten().as_deref() == Some(key.as_str()) {
                matching.push(id);
            }
        }
        Ok(matching)
    })
    .await
    .map_err(|err| err.to_string())?
}

fn delete_secret<R: Runtime>(app: &AppHandle<R>, slot: &str) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return crate::android_platform::android_credential_delete(app.clone(), slot.to_owned()).map(|_| ());
    #[cfg(windows)]
    {
        let _ = app;
        return crate::windows_platform::windows_credential_delete(slot.to_owned()).map(|_| ());
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = (app, slot);
        Err("Native model credentials are unavailable".into())
    }
}

#[tauri::command]
pub async fn model_profile_forget<R: Runtime>(
    app: AppHandle<R>, state: State<'_, ModelHttp>, base_url: String, service_id: String,
) -> Result<(), String> {
    if crate::chatgpt::is_profile(Some(&service_id)) {
        return crate::chatgpt::chatgpt_logout(app, Some(service_id)).await;
    }
    let base = parse_base_url(&base_url)?;
    let slot = profile_credential_id(&base, Some(&service_id))?;
    let _guard = state.credential_write.lock().await;
    spawn_blocking(move || {
        if base.as_str().trim_end_matches('/') == crate::billing::OD &&
            let Some(key) = read_secret(&app, &slot)? {
            delete_secret(&app, &crate::billing::control_slot(&slot, &key))?;
        }
        delete_secret(&app, &slot)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn model_profile_store_key<R: Runtime>(
    app: AppHandle<R>,
    service: State<'_, ModelHttp>,
    base_url: String,
    service_id: String,
    secret: String,
) -> Result<(), String> {
    let id = profile_credential_id(&parse_base_url(&base_url)?, Some(&service_id))?;
    if secret.trim().is_empty() || crate::chatgpt::is_profile(Some(&service_id)) {
        return Err("Invalid API key profile".into());
    }
    let _guard = service.credential_write.lock().await;
    spawn_blocking(move || write_secret(&app, id, secret))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn model_credential_import<R: Runtime>(
    app: AppHandle<R>,
    service: State<'_, ModelHttp>,
    base_url: String,
    secret: String,
) -> Result<(), String> {
    let id = credential_id(&parse_base_url(&base_url)?);
    let _guard = service.credential_write.lock().await;
    spawn_blocking(move || {
        if read_secret(&app, &id)?.is_none() {
            write_secret(&app, id, secret)?;
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn model_credential_verify<R: Runtime>(
    app: AppHandle<R>,
    service: State<'_, ModelHttp>,
    base_url: String,
    secret: String,
    service_id: Option<String>,
) -> Result<u16, String> {
    let base = parse_base_url(&base_url)?;
    let id = profile_credential_id(&base, service_id.as_deref())?;
    let url = endpoint(&base, &["models"], None)?;
    let response = authenticate(service.client.get(url), false, &secret)?
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(network_error)?;
    let status = response.status();
    if status.is_success() {
        let _guard = service.credential_write.lock().await;
        spawn_blocking(move || write_secret(&app, id, secret))
            .await
            .map_err(|error| error.to_string())??;
    }
    Ok(status.as_u16())
}

#[tauri::command]
pub async fn model_credential_copy_legacy<R: Runtime>(
    app: AppHandle<R>,
    service: State<'_, ModelHttp>,
    base_url: String,
    service_id: String,
) -> Result<bool, String> {
    let base = parse_base_url(&base_url)?;
    let destination = profile_credential_id(&base, Some(&service_id))?;
    let origin = credential_id(&base);
    let _guard = service.credential_write.lock().await;
    spawn_blocking(move || {
        if read_secret(&app, &destination)?.is_some() {
            return Ok(false);
        }
        let Some(secret) = read_secret(&app, &origin)? else {
            return Ok(false);
        };
        write_secret(&app, destination, secret)?;
        Ok(true)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Extracts binary IPC bytes from either desktop raw request bodies or Android's JSON-encoded
/// `postMessage` byte array fallback.
pub(crate) fn extract_ipc_bytes<'a>(
    body: &'a InvokeBody,
    label: &str,
    max_total_bytes: usize,
) -> Result<std::borrow::Cow<'a, [u8]>, String> {
    match body {
        InvokeBody::Raw(frame) => {
            if frame.len() > max_total_bytes {
                return Err(format!("{label} exceeds the byte limit"));
            }
            Ok(std::borrow::Cow::Borrowed(frame.as_slice()))
        }
        // Tauri Android routes IPC through window.ipc.postMessage and serializes Uint8Array as a JSON array of bytes.
        InvokeBody::Json(serde_json::Value::Array(items)) => {
            if items.len() > max_total_bytes {
                return Err(format!("{label} exceeds the byte limit"));
            }
            let mut bytes = Vec::with_capacity(items.len());
            for item in items {
                let byte = item
                    .as_u64()
                    .and_then(|value| u8::try_from(value).ok())
                    .ok_or_else(|| format!("Invalid {label} frame"))?;
                bytes.push(byte);
            }
            Ok(std::borrow::Cow::Owned(bytes))
        }
        _ => Err(format!("{label} requires binary IPC")),
    }
}

/// Decodes a `<u32 LE header len><JSON header><payload>` IPC frame with header and body size bounds.
pub(crate) fn decode_frame_with_limit<T: serde::de::DeserializeOwned>(
    body: &InvokeBody,
    label: &str,
    max_header_bytes: usize,
    max_body_bytes: usize,
) -> Result<(T, Vec<u8>), String> {
    let frame = extract_ipc_bytes(
        body,
        label,
        max_header_bytes
            .saturating_add(max_body_bytes)
            .saturating_add(4),
    )?;
    let (prefix, payload) = frame
        .split_at_checked(4)
        .ok_or_else(|| format!("Invalid {label} frame"))?;
    let header_len = u32::from_le_bytes(
        prefix
            .try_into()
            .map_err(|_| format!("Invalid {label} header"))?,
    ) as usize;
    if !(1..=max_header_bytes).contains(&header_len) {
        return Err(format!("Invalid {label} header size"));
    }
    let (header, bytes) = payload
        .split_at_checked(header_len)
        .ok_or_else(|| format!("Invalid {label} frame"))?;
    if bytes.len() > max_body_bytes {
        return Err(format!("{label} exceeds the byte limit"));
    }
    let parsed: T =
        serde_json::from_slice(header).map_err(|_| format!("Invalid {label} header"))?;
    Ok((parsed, bytes.to_vec()))
}

fn decode_frame<T: serde::de::DeserializeOwned>(
    body: &InvokeBody,
    label: &str,
) -> Result<(T, Vec<u8>), String> {
    decode_frame_with_limit(body, label, MAX_HEADER_BYTES, MAX_BODY_BYTES)
}

pub(crate) fn decode_request(
    body: &InvokeBody,
    max_header: usize,
) -> Result<PendingRequest, String> {
    let (mut options, bytes): (RequestOptions, Vec<u8>) =
        decode_frame_with_limit(body, "Model request", max_header, MAX_BODY_BYTES)?;
    if let Some(ref sid) = options.service_id {
        options.service_id = Some(crate::android_platform::validate_service_id(sid)?);
    }
    let base_url = parse_base_url(&options.base_url)?;
    let (method, parts) = options.operation.endpoint();
    let file_id = if matches!(options.operation, Operation::DeleteFile) {
        Some(
            options
                .file_id
                .as_deref()
                .ok_or("Missing remote attachment ID")?,
        )
    } else {
        None
    };
    if method != Method::POST && !bytes.is_empty() {
        return Err("This model operation does not take a request body".into());
    }
    let mut url = endpoint(&base_url, parts, file_id)?;
    if matches!(options.operation, Operation::Gemini) {
        let model = options.model.as_deref().ok_or("Missing Gemini model")?;
        if model.is_empty()
            || model.len() > 200
            || !model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        {
            return Err("Invalid Gemini model ID".into());
        }
        url.path_segments_mut()
            .map_err(|_| "Invalid URL")?
            .push(&format!("{model}:streamGenerateContent"));
        url.set_query(Some("alt=sse"));
    }
    Ok(PendingRequest {
        options,
        base_url,
        url,
        bytes,
    })
}

#[tauri::command]
pub async fn model_http_open<R: Runtime>(
    webview: Webview<R>,
    request: Request<'_>,
) -> Result<ResourceId, String> {
    let pending = decode_request(request.body(), MAX_HEADER_BYTES)?;
    let (cancellation, _) = watch::channel(false);
    Ok(webview.resources_table().add(ModelRequest {
        pending: Mutex::new(Some(pending)),
        response: Mutex::new(None),
        cancellation,
    }))
}

#[tauri::command]
pub async fn model_http_send<R: Runtime>(
    webview: Webview<R>,
    service: State<'_, ModelHttp>,
    rid: ResourceId,
) -> Result<ResponseHead, String> {
    let request = webview
        .resources_table()
        .get::<ModelRequest>(rid)
        .map_err(|error| error.to_string())?;
    let pending = request
        .pending
        .lock()
        .await
        .take()
        .ok_or("The model request was already sent")?;
    let mut cancel = request.cancellation.subscribe();
    let result = perform_request(
        webview.app_handle().clone(),
        service.client.clone(),
        pending,
    );
    let (head, response) = tokio::select! {
        biased;
        _ = cancel.wait_for(|value| *value) => return Err("The model request was cancelled".into()),
        result = result => result?,
    };
    *request.response.lock().await = response;
    Ok(head)
}

pub(crate) async fn perform_request<R: Runtime>(
    app: AppHandle<R>,
    client: Client,
    pending: PendingRequest,
) -> Result<(ResponseHead, Option<Response>), String> {
    let response = async {
        let id = match pending.options.service_id.as_deref() {
            Some(id) if !id.starts_with("model-") => id.to_owned(),
            profile => profile_credential_id(&pending.base_url, profile)?,
        };
        let key = if crate::chatgpt::is_profile(pending.options.service_id.as_deref()) {
            if pending.url.as_str() != "https://api.openai.com/v1/responses"
                || !matches!(pending.options.operation, Operation::Responses)
            {
                return Err("ChatGPT plan access requires the official Responses endpoint".into());
            }
            Some(crate::chatgpt::access_token(&app, pending.options.service_id.as_deref()).await?)
        } else {
            if id.starts_with("private:") {
                return Err("Invalid credential slot".into());
            }
            spawn_blocking(move || read_secret(&app, &id))
                .await
                .map_err(|error| error.to_string())??
        };
        let Some(secret) = key else {
            return Ok(None);
        };
        let operation = pending.options.operation;
        let (method, _) = operation.endpoint();
        let is_post = method == Method::POST;
        let uses_anthropic = matches!(
            operation,
            Operation::Messages
                | Operation::Anthropic
                | Operation::UploadFile
                | Operation::DeleteFile
        );
        let request = client.request(method, pending.url);
        let mut builder = if matches!(operation, Operation::Gemini) {
            request.header("x-goog-api-key", &secret)
        } else {
            authenticate(request, uses_anthropic, &secret)?
        };
        if matches!(operation, Operation::Anthropic) {
            builder = builder.header("anthropic-version", "2023-06-01");
        }
        if pending.options.files_beta == Some(true) {
            builder = builder.header("anthropic-beta", "files-api-2025-04-14");
        }
        if matches!(
            operation,
            Operation::Messages
                | Operation::Anthropic
                | Operation::Gemini
                | Operation::Chat
                | Operation::ChatPrefix
                | Operation::Responses
        ) {
            builder = builder.header(ACCEPT, "text/event-stream");
        }
        if is_post {
            let content_type = pending
                .options
                .content_type
                .as_deref()
                .ok_or("Missing model Content-Type")?;
            if content_type != "application/json"
                && !content_type.starts_with("multipart/form-data; boundary=")
            {
                return Err("Unsupported model Content-Type".into());
            }
            builder = builder
                .header(CONTENT_TYPE, content_type)
                .body(pending.bytes);
        }
        builder.send().await.map(Some).map_err(network_error)
    }
    .await?;
    let Some(response) = response else {
        return Ok((
            ResponseHead {
                status: 401,
                status_text: "API Key required".into(),
                content_type: None,
                quota: BTreeMap::new(),
                has_body: false,
            },
            None,
        ));
    };
    let status = response.status();
    let has_body = !matches!(status.as_u16(), 204 | 205 | 304);
    let head = ResponseHead {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or_default().into(),
        content_type: response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned),
        quota: response
            .headers()
            .iter()
            .filter_map(|(k, v)| {
                let name = k.as_str();
                if name.starts_with("x-ratelimit-")
                    || name.starts_with("x-codex-primary-")
                    || name.starts_with("x-codex-secondary-")
                    || name.starts_with("anthropic-ratelimit-")
                    || name == "retry-after"
                {
                    let s = v.to_str().ok()?;
                    if s.len() <= 120 {
                        return Some((name.to_owned(), s.to_owned()));
                    }
                }
                None
            })
            .collect(),
        has_body,
    };
    Ok((head, has_body.then_some(response)))
}

#[tauri::command]
pub async fn model_http_read<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<IpcResponse, String> {
    let request = webview
        .resources_table()
        .get::<ModelRequest>(rid)
        .map_err(|error| error.to_string())?;
    let mut response = request.response.lock().await;
    let response = response
        .as_mut()
        .ok_or("The model response is unavailable")?;
    let mut cancel = request.cancellation.subscribe();
    let chunk = tokio::select! {
        biased;
        _ = cancel.wait_for(|value| *value) => return Err("The model request was cancelled".into()),
        chunk = response.chunk() => chunk.map_err(network_error)?,
    };
    let frame = match chunk {
        Some(bytes) => {
            let mut frame = Vec::with_capacity(bytes.len() + 1);
            frame.push(1);
            frame.extend_from_slice(&bytes);
            frame
        }
        None => vec![0],
    };
    Ok(IpcResponse::new(frame))
}

#[tauri::command]
pub fn model_http_close<R: Runtime>(webview: Webview<R>, rid: ResourceId) {
    let mut table = webview.resources_table();
    if table.get::<ModelRequest>(rid).is_ok() {
        let _ = table.close(rid);
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolFetchOptions {
    url: String,
    method: Option<String>,
    headers: Option<BTreeMap<String, String>>,
    service_id: Option<String>,
    allow_redirects: Option<bool>,
    require_https: Option<bool>,
    max_response_bytes: Option<usize>,
}

struct PendingToolRequest {
    url: Url,
    method: Method,
    headers: BTreeMap<String, String>,
    service_id: Option<String>,
    allow_redirects: bool,
    max_response_bytes: usize,
    bytes: Vec<u8>,
}

struct ToolFetchRequest {
    pending: Mutex<Option<PendingToolRequest>>,
    cancellation: watch::Sender<bool>,
}

impl Resource for ToolFetchRequest {
    fn close(self: Arc<Self>) {
        self.cancellation.send_replace(true);
    }
}

#[tauri::command]
pub async fn tool_http_open<R: Runtime>(
    webview: Webview<R>,
    request: Request<'_>,
) -> Result<ResourceId, String> {
    let (options, bytes): (ToolFetchOptions, Vec<u8>) =
        decode_frame(request.body(), "Tool request")?;
    let url = Url::parse(options.url.trim()).map_err(|_| "Invalid tool URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Unsupported or unsafe tool URL".into());
    }
    if options.require_https == Some(true) && url.scheme() != "https" {
        return Err("Tool URL must use HTTPS".into());
    }
    let method = match options
        .method
        .as_deref()
        .unwrap_or("GET")
        .trim()
        .to_ascii_uppercase()
        .as_str()
    {
        "GET" => Method::GET,
        "POST" => Method::POST,
        _ => return Err("Unsupported tool HTTP method".into()),
    };
    let service_id = options
        .service_id
        .as_deref()
        .map(crate::android_platform::validate_service_id)
        .transpose()?;
    let max_response_bytes = options
        .max_response_bytes
        .unwrap_or(8 * 1024 * 1024)
        .clamp(1024, 64 * 1024 * 1024);
    let (cancellation, _) = watch::channel(false);
    Ok(webview.resources_table().add(ToolFetchRequest {
        pending: Mutex::new(Some(PendingToolRequest {
            url,
            method,
            headers: options.headers.unwrap_or_default(),
            service_id,
            allow_redirects: options.allow_redirects.unwrap_or(false),
            max_response_bytes,
            bytes,
        })),
        cancellation,
    }))
}

#[tauri::command]
pub async fn tool_http_run<R: Runtime>(
    webview: Webview<R>,
    service: State<'_, ModelHttp>,
    rid: ResourceId,
) -> Result<IpcResponse, String> {
    let request = webview
        .resources_table()
        .get::<ToolFetchRequest>(rid)
        .map_err(|error| error.to_string())?;
    let pending = request
        .pending
        .lock()
        .await
        .take()
        .ok_or("Tool request was already executed")?;
    let mut cancel = request.cancellation.subscribe();
    let app = webview.app_handle().clone();
    let has_auth_header = pending.headers.keys().any(|key| {
        key.eq_ignore_ascii_case("authorization") || key.eq_ignore_ascii_case("x-api-key")
    });
    let client = if pending.service_id.is_some() || has_auth_header || !pending.allow_redirects {
        &service.client
    } else {
        &service.public_client
    };
    let mut builder = client.request(pending.method.clone(), pending.url);
    if let Some(service_id) = pending.service_id {
        if service_id.starts_with("private:") {
            return Err("Invalid tool credential slot".into());
        }
        let key = spawn_blocking(move || read_secret(&app, &service_id))
            .await
            .map_err(|error| error.to_string())??;
        if let Some(secret) = key {
            builder = authenticate(builder, false, &secret)?;
        }
    }
    for (name, value) in &pending.headers {
        builder = builder.header(name.as_str(), value.as_str());
    }
    if pending.method == Method::POST && !pending.bytes.is_empty() {
        builder = builder.body(pending.bytes);
    }
    let mut response = tokio::select! {
        biased;
        _ = cancel.wait_for(|value| *value) => return Err("The tool request was cancelled".into()),
        res = builder.timeout(Duration::from_secs(30)).send() => res.map_err(network_error)?,
    };
    let status = response.status();
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    if let Some(len) = response.content_length() {
        if len as usize > pending.max_response_bytes {
            return Err("Tool response exceeded the byte limit".into());
        }
    }
    let mut body = Vec::new();
    loop {
        let chunk = tokio::select! {
            biased;
            _ = cancel.wait_for(|value| *value) => return Err("The tool request was cancelled".into()),
            chunk = response.chunk() => chunk.map_err(network_error)?,
        };
        let Some(bytes) = chunk else {
            break;
        };
        if body.len().saturating_add(bytes.len()) > pending.max_response_bytes {
            return Err("Tool response exceeded the byte limit".into());
        }
        body.extend_from_slice(&bytes);
    }
    let head = serde_json::json!({
        "status": status.as_u16(),
        "statusText": status.canonical_reason().unwrap_or_default(),
        "contentType": content_type,
    })
    .to_string();
    let head_bytes = head.as_bytes();
    let mut frame = Vec::with_capacity(4 + head_bytes.len() + body.len());
    frame.extend_from_slice(&(head_bytes.len() as u32).to_le_bytes());
    frame.extend_from_slice(head_bytes);
    frame.extend_from_slice(&body);
    Ok(IpcResponse::new(frame))
}

#[tauri::command]
pub fn tool_http_close<R: Runtime>(webview: Webview<R>, rid: ResourceId) {
    let mut table = webview.resources_table();
    if table.get::<ToolFetchRequest>(rid).is_ok() {
        let _ = table.close(rid);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_profiles_are_isolated_by_id_and_endpoint() {
        let first = parse_base_url("https://fixture.invalid/v1/").unwrap();
        let equivalent = parse_base_url("https://fixture.invalid/v1").unwrap();
        let other = parse_base_url("https://other.fixture.invalid/v1").unwrap();
        let a = profile_credential_id(&first, Some("model-a")).unwrap();
        let b = profile_credential_id(&first, Some("model-b")).unwrap();
        assert_eq!(
            a,
            profile_credential_id(&equivalent, Some("model-a")).unwrap()
        );
        assert_ne!(a, b);
        assert_ne!(a, profile_credential_id(&other, Some("model-a")).unwrap());
        assert_ne!(a, credential_id(&first));
        assert_eq!(
            profile_credential_id(&first, None).unwrap(),
            credential_id(&first)
        );
        assert!(profile_credential_id(&first, Some("image-a")).is_err());
    }

    #[test]
    fn decodes_raw_and_android_json_byte_array_frames() {
        let header = br#"{"operation":"balance","baseUrl":"https://api.deepseek.com"}"#;
        let payload = b"ok";
        let mut frame = Vec::with_capacity(4 + header.len() + payload.len());
        frame.extend_from_slice(&(header.len() as u32).to_le_bytes());
        frame.extend_from_slice(header);
        frame.extend_from_slice(payload);

        let raw_body = InvokeBody::Raw(frame.clone());
        let (raw_opts, raw_bytes): (RequestOptions, Vec<u8>) =
            decode_frame(&raw_body, "Model request").expect("raw frame should decode");
        assert!(matches!(raw_opts.operation, Operation::Balance));
        assert_eq!(raw_bytes, payload);

        let json_body = InvokeBody::Json(serde_json::Value::Array(
            frame
                .into_iter()
                .map(|byte| serde_json::Value::from(byte))
                .collect(),
        ));
        let (json_opts, json_bytes): (RequestOptions, Vec<u8>) =
            decode_frame(&json_body, "Model request")
                .expect("Android byte-array frame should decode");
        assert!(matches!(json_opts.operation, Operation::Balance));
        assert_eq!(json_bytes, payload);

        let bad_body = InvokeBody::Json(serde_json::json!({ "unexpected": true }));
        assert!(decode_frame::<RequestOptions>(&bad_body, "Model request").is_err());
    }
}
