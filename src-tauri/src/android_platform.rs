//! Android platform integration plugin and typed Rust/Tauri bridge.
//!
//! Bridges Kotlin services (`CredentialVault`, `GenerationForegroundService`,
//! `ShareIntake`, `FontCacheManager`, and edge-to-edge `WindowInsetsCompat`) into
//! Rust core modules and Tauri IPC commands. Secret retrieval stays strictly
//! internal (`pub(crate) fn read_credential_secret`) and is never exposed as a
//! WebView command.

use serde::{Deserialize, Serialize};
#[cfg(target_os = "android")]
use tauri::ipc::{Channel, InvokeResponseBody};
#[cfg(target_os = "android")]
use tauri::plugin::{Builder as PluginBuilder, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Runtime};
#[cfg(target_os = "android")]
use tauri::{Emitter, Manager};

/// Tauri event emitted for every Android platform event envelope.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub const EVENT_ANDROID_PLATFORM: &str = "professor-chat://android-event";
/// Tauri event emitted when Android delivers an incoming system share payload.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub const EVENT_SHARE_RECEIVED: &str = "professor-chat://share-received";
/// Tauri event emitted when a generation notification routes back to a session.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub const EVENT_NOTIFICATION_ROUTE: &str = "professor-chat://notification-route";
/// Tauri event emitted when a foreground notification action stops or times out a task.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub const EVENT_GENERATION_ACTION: &str = "professor-chat://generation-action";
/// Tauri event emitted when soft keyboard or system bar window insets change.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub const EVENT_WINDOW_INSETS: &str = "professor-chat://window-insets";

#[cfg(target_os = "android")]
struct AndroidPlatformBridge<R: Runtime> {
    handle: PluginHandle<R>,
    _event_channel: Channel<serde_json::Value>,
}

/// Validates a service/credential identifier before crossing native boundaries.
pub fn validate_service_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err("Invalid serviceId: length must be between 1 and 128".to_string());
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
    {
        return Err("Invalid serviceId: contains disallowed characters".to_string());
    }
    Ok(trimmed.to_string())
}

/// Validates a single safe directory/file segment (such as `fontId` or `version`).
pub fn validate_safe_segment(raw: &str, field: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 || trimmed == "." || trimmed == ".." {
        return Err(format!(
            "Invalid {field}: must be a non-empty safe path segment"
        ));
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(format!("Invalid {field}: contains disallowed characters"));
    }
    Ok(trimmed.to_string())
}

/// Normalizes and validates a 64-character lowercase hexadecimal SHA-256 digest.
pub fn normalize_sha256(raw: &str) -> Result<String, String> {
    let normalized = raw.trim().to_ascii_lowercase();
    if normalized.len() != 64 || !normalized.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid sha256: expected 64 hexadecimal characters".to_string());
    }
    Ok(normalized)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GenerationTaskStart {
    pub task_id: String,
    pub session_id: String,
    pub reply_id: String,
    pub title: String,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GenerationTaskUpdate {
    pub task_id: String,
    pub title: Option<String>,
    pub preview: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GenerationTaskFinish {
    pub task_id: String,
    pub status: String,
    pub title: Option<String>,
    pub preview: Option<String>,
    pub notify_on_finish: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GenerationTaskInfo {
    pub task_id: String,
    pub session_id: String,
    pub reply_id: String,
    pub title: String,
    pub preview: String,
    pub status: String,
    pub started_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GenerationControlAction {
    pub action: String,
    pub task_id: String,
    pub session_id: String,
    pub reply_id: String,
    pub reason: String,
    pub at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationRoute {
    pub route_id: String,
    pub session_id: String,
    pub reply_id: String,
    pub task_id: Option<String>,
    pub status: String,
    pub received_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationPermissionStatus {
    pub granted: bool,
    pub can_prompt: bool,
    pub sdk_int: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharedFileItem {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub local_path: String,
    pub source_uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharedPayload {
    pub id: String,
    pub received_at_ms: i64,
    pub action: String,
    pub mime_type: Option<String>,
    pub subject: Option<String>,
    pub text: Option<String>,
    pub urls: Vec<String>,
    pub files: Vec<SharedFileItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharedFileData {
    pub local_path: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowInsetsSnapshot {
    pub top: i32,
    pub bottom: i32,
    pub left: i32,
    pub right: i32,
    pub ime_bottom: i32,
    pub ime_visible: bool,
    pub density: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FontInstallRequest {
    pub font_id: String,
    pub version: String,
    pub family_name: String,
    pub url: String,
    pub expected_sha256: String,
    pub max_bytes: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InstalledFont {
    pub font_id: String,
    pub version: String,
    pub family_name: String,
    pub file_name: String,
    pub mime_type: String,
    pub sha256: String,
    pub size_bytes: i64,
    pub local_path: String,
    pub installed_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FontBinaryData {
    pub font_id: String,
    pub version: String,
    pub mime_type: String,
    pub sha256: String,
    pub size_bytes: i64,
    pub base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub struct AndroidPlatformEvent {
    pub kind: String,
    pub share: Option<SharedPayload>,
    pub notification_route: Option<NotificationRoute>,
    pub generation_action: Option<GenerationControlAction>,
    pub window_insets: Option<WindowInsetsSnapshot>,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SetEventChannelPayload {
    channel: Channel<serde_json::Value>,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ServiceIdPayload {
    service_id: String,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SetCredentialPayload {
    service_id: String,
    secret: String,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShareReadFilePayload {
    local_path: String,
    max_bytes: Option<i32>,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShareDeleteFilePayload {
    local_path: String,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FontRefPayload {
    font_id: String,
    version: String,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FontRemovePayload {
    font_id: String,
    version: Option<String>,
}

#[cfg(target_os = "android")]
#[derive(Deserialize)]
struct BoolValue {
    value: bool,
}

#[cfg(target_os = "android")]
#[derive(Deserialize)]
struct OptStringValue {
    #[serde(default)]
    value: Option<String>,
}

#[cfg(target_os = "android")]
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    PluginBuilder::new("androidPlatform")
        .setup(|app, api| {
            let handle =
                api.register_android_plugin("app.professorchat.client", "AndroidPlatformPlugin")?;
            let event_app = app.clone();
            let channel = Channel::new(move |body: InvokeResponseBody| {
                dispatch_android_event(&event_app, body);
                Ok(())
            });
            let _ = handle.run_mobile_plugin::<serde_json::Value>(
                "setEventChannel",
                SetEventChannelPayload {
                    channel: channel.clone(),
                },
            );
            app.manage(AndroidPlatformBridge {
                handle,
                _event_channel: channel,
            });
            Ok(())
        })
        .build()
}

#[cfg(target_os = "android")]
fn dispatch_android_event<R: Runtime>(app: &AppHandle<R>, body: InvokeResponseBody) {
    let InvokeResponseBody::Json(json) = body else {
        return;
    };
    let Ok(event) = serde_json::from_str::<AndroidPlatformEvent>(&json) else {
        return;
    };
    let _ = app.emit(EVENT_ANDROID_PLATFORM, &event);
    match event.kind.as_str() {
        "share" => {
            if let Some(share) = event.share {
                let _ = app.emit(EVENT_SHARE_RECEIVED, share);
            }
        }
        "notificationRoute" => {
            if let Some(route) = event.notification_route {
                let _ = app.emit(EVENT_NOTIFICATION_ROUTE, route);
            }
        }
        "generationAction" => {
            if let Some(action) = event.generation_action {
                app.state::<crate::generation_replay::GenerationReplay>()
                    .cancel_android(&action.task_id, &action.action);
                let _ = app.emit(EVENT_GENERATION_ACTION, action);
            }
        }
        "windowInsets" => {
            if let Some(insets) = event.window_insets {
                let _ = app.emit(EVENT_WINDOW_INSETS, insets);
            }
        }
        _ => {}
    }
}

#[cfg(target_os = "android")]
fn call_android<R: Runtime, P: Serialize, T: serde::de::DeserializeOwned>(
    app: &AppHandle<R>,
    command: &str,
    payload: P,
) -> Result<T, String> {
    let state = app.state::<AndroidPlatformBridge<R>>();
    state
        .handle
        .run_mobile_plugin(command, payload)
        .map_err(|err| err.to_string())
}

#[cfg(target_os = "android")]
pub(crate) async fn save_staged_document<R: Runtime>(
    app: &AppHandle<R>,
    ticket: &str,
    filename: &str,
    mime_type: &str,
) -> Result<bool, String> {
    #[derive(Deserialize)]
    struct SaveResult {
        saved: bool,
    }
    let handle = app.state::<AndroidPlatformBridge<R>>().handle.clone();
    let result: SaveResult = handle.run_mobile_plugin_async(
        "saveStagedDocument",
        serde_json::json!({ "ticket": ticket, "filename": filename, "mimeType": mime_type }),
    ).await.map_err(|error| error.to_string())?;
    Ok(result.saved)
}

#[cfg(not(target_os = "android"))]
fn unsupported<T>() -> Result<T, String> {
    Err("Android platform bridge is only available on Android".to_string())
}

/// Reads a decrypted API secret for `service_id` from AndroidKeyStore vault.
///
/// Restricted to Rust callers (`M1-C`, `M2-D`, etc.) and never exposed to JS IPC.
#[allow(dead_code)]
pub(crate) fn read_credential_secret<R: Runtime>(
    app: &AppHandle<R>,
    service_id: &str,
) -> Result<Option<String>, String> {
    let service_id = validate_service_id(service_id)?;
    #[cfg(target_os = "android")]
    {
        let resp: OptStringValue =
            call_android(app, "credentialGet", ServiceIdPayload { service_id })?;
        Ok(resp.value)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, service_id);
        unsupported()
    }
}

/// Stores or replaces a secret in the AndroidKeyStore-backed vault.
pub(crate) fn write_credential_secret<R: Runtime>(
    app: &AppHandle<R>,
    service_id: &str,
    secret: &str,
) -> Result<(), String> {
    let service_id = validate_service_id(service_id)?;
    if secret.is_empty() {
        return Err("Credential secret cannot be empty".to_string());
    }
    #[cfg(target_os = "android")]
    {
        let _: serde_json::Value = call_android(
            app,
            "credentialSet",
            SetCredentialPayload {
                service_id,
                secret: secret.to_string(),
            },
        )?;
        Ok(())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, service_id, secret);
        unsupported()
    }
}

/// Returns whether a credential exists for `service_id`.
pub(crate) fn has_credential_secret<R: Runtime>(
    app: &AppHandle<R>,
    service_id: &str,
) -> Result<bool, String> {
    let service_id = validate_service_id(service_id)?;
    #[cfg(target_os = "android")]
    {
        let resp: BoolValue = call_android(app, "credentialHas", ServiceIdPayload { service_id })?;
        Ok(resp.value)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, service_id);
        unsupported()
    }
}

/// Deletes any stored credential for `service_id`.
pub(crate) fn delete_credential_secret<R: Runtime>(
    app: &AppHandle<R>,
    service_id: &str,
) -> Result<bool, String> {
    let service_id = validate_service_id(service_id)?;
    #[cfg(target_os = "android")]
    {
        let resp: BoolValue =
            call_android(app, "credentialDelete", ServiceIdPayload { service_id })?;
        Ok(resp.value)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, service_id);
        unsupported()
    }
}

/// Registers an active generation task with Android's `dataSync` foreground service.
pub(crate) fn start_generation_foreground<R: Runtime>(
    app: &AppHandle<R>,
    request: GenerationTaskStart,
) -> Result<GenerationTaskInfo, String> {
    if request.task_id.trim().is_empty() || request.session_id.trim().is_empty() {
        return Err("taskId and sessionId are required".to_string());
    }
    #[cfg(target_os = "android")]
    {
        call_android(app, "generationStart", request)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, request);
        unsupported()
    }
}

/// Updates notification title, preview, or status for an active generation task.
pub(crate) fn update_generation_foreground<R: Runtime>(
    app: &AppHandle<R>,
    update: GenerationTaskUpdate,
) -> Result<GenerationTaskInfo, String> {
    if update.task_id.trim().is_empty() {
        return Err("taskId is required".to_string());
    }
    #[cfg(target_os = "android")]
    {
        call_android(app, "generationUpdate", update)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, update);
        unsupported()
    }
}

/// Marks a generation task finished/cancelled and updates or stops foreground notification.
pub(crate) fn finish_generation_foreground<R: Runtime>(
    app: &AppHandle<R>,
    finish: GenerationTaskFinish,
) -> Result<Option<GenerationTaskInfo>, String> {
    if finish.task_id.trim().is_empty() {
        return Err("taskId is required".to_string());
    }
    #[cfg(target_os = "android")]
    {
        call_android(app, "generationFinish", finish)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, finish);
        unsupported()
    }
}

/// Downloads, validates SHA-256 + magic bytes, and caches a font atomically on Android.
pub(crate) fn install_font_cached<R: Runtime>(
    app: &AppHandle<R>,
    request: FontInstallRequest,
) -> Result<InstalledFont, String> {
    let font_id = validate_safe_segment(&request.font_id, "fontId")?;
    let version = validate_safe_segment(&request.version, "version")?;
    let expected_sha256 = normalize_sha256(&request.expected_sha256)?;
    let validated = FontInstallRequest {
        font_id,
        version,
        expected_sha256,
        ..request
    };
    #[cfg(target_os = "android")]
    {
        call_android(app, "fontInstall", validated)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, validated);
        unsupported()
    }
}

#[tauri::command]
pub fn android_credential_has<R: Runtime>(
    app: AppHandle<R>,
    service_id: String,
) -> Result<bool, String> {
    has_credential_secret(&app, &service_id)
}

#[tauri::command]
pub fn android_credential_set<R: Runtime>(
    app: AppHandle<R>,
    service_id: String,
    secret: String,
) -> Result<(), String> {
    write_credential_secret(&app, &service_id, &secret)
}

#[tauri::command]
pub fn android_credential_delete<R: Runtime>(
    app: AppHandle<R>,
    service_id: String,
) -> Result<bool, String> {
    delete_credential_secret(&app, &service_id)
}

#[tauri::command]
pub fn android_credential_list_ids<R: Runtime>(app: AppHandle<R>) -> Result<Vec<String>, String> {
    #[cfg(target_os = "android")]
    {
        call_android(&app, "credentialListIds", serde_json::json!({}))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        unsupported()
    }
}

#[tauri::command]
pub fn android_generation_start<R: Runtime>(
    app: AppHandle<R>,
    request: GenerationTaskStart,
) -> Result<GenerationTaskInfo, String> {
    start_generation_foreground(&app, request)
}

#[tauri::command]
pub fn android_generation_update<R: Runtime>(
    app: AppHandle<R>,
    update: GenerationTaskUpdate,
) -> Result<GenerationTaskInfo, String> {
    update_generation_foreground(&app, update)
}

#[tauri::command]
pub fn android_generation_finish<R: Runtime>(
    app: AppHandle<R>,
    finish: GenerationTaskFinish,
) -> Result<Option<GenerationTaskInfo>, String> {
    finish_generation_foreground(&app, finish)
}

#[tauri::command]
pub fn android_generation_list_active<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<GenerationTaskInfo>, String> {
    #[cfg(target_os = "android")]
    {
        call_android(&app, "generationListActive", serde_json::json!({}))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        unsupported()
    }
}

#[tauri::command]
pub fn android_generation_consume_actions<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<GenerationControlAction>, String> {
    #[cfg(target_os = "android")]
    {
        call_android(&app, "generationConsumeActions", serde_json::json!({}))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        unsupported()
    }
}

#[tauri::command]
pub fn android_notification_take_route<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Option<NotificationRoute>, String> {
    #[cfg(target_os = "android")]
    {
        call_android(&app, "notificationRouteTake", serde_json::json!({}))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        unsupported()
    }
}

#[tauri::command]
pub fn android_notification_permission_status<R: Runtime>(
    app: AppHandle<R>,
) -> Result<NotificationPermissionStatus, String> {
    #[cfg(target_os = "android")]
    {
        call_android(&app, "notificationCheckPermission", serde_json::json!({}))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        unsupported()
    }
}

#[tauri::command]
pub fn android_notification_request_permission<R: Runtime>(
    app: AppHandle<R>,
) -> Result<NotificationPermissionStatus, String> {
    #[cfg(target_os = "android")]
    {
        call_android(&app, "notificationRequestPermission", serde_json::json!({}))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        unsupported()
    }
}

#[tauri::command]
pub fn android_share_consume_pending<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<SharedPayload>, String> {
    #[cfg(target_os = "android")]
    {
        call_android(&app, "shareConsumePending", serde_json::json!({}))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        unsupported()
    }
}

#[tauri::command]
pub fn android_share_read_file_base64<R: Runtime>(
    app: AppHandle<R>,
    local_path: String,
    max_bytes: Option<i32>,
) -> Result<SharedFileData, String> {
    #[cfg(target_os = "android")]
    {
        call_android(
            &app,
            "shareReadFileBase64",
            ShareReadFilePayload {
                local_path,
                max_bytes,
            },
        )
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, local_path, max_bytes);
        unsupported()
    }
}

#[tauri::command]
pub fn android_share_delete_file<R: Runtime>(
    app: AppHandle<R>,
    local_path: String,
) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        let resp: BoolValue = call_android(
            &app,
            "shareDeleteFile",
            ShareDeleteFilePayload { local_path },
        )?;
        Ok(resp.value)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, local_path);
        unsupported()
    }
}

#[tauri::command]
pub fn android_window_insets_get<R: Runtime>(
    app: AppHandle<R>,
) -> Result<WindowInsetsSnapshot, String> {
    #[cfg(target_os = "android")]
    {
        call_android(&app, "insetsGet", serde_json::json!({}))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        unsupported()
    }
}

#[tauri::command]
pub fn android_font_install<R: Runtime>(
    app: AppHandle<R>,
    request: FontInstallRequest,
) -> Result<InstalledFont, String> {
    install_font_cached(&app, request)
}

#[tauri::command]
pub fn android_font_list<R: Runtime>(app: AppHandle<R>) -> Result<Vec<InstalledFont>, String> {
    #[cfg(target_os = "android")]
    {
        call_android(&app, "fontList", serde_json::json!({}))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        unsupported()
    }
}

#[tauri::command]
pub fn android_font_remove<R: Runtime>(
    app: AppHandle<R>,
    font_id: String,
    version: Option<String>,
) -> Result<bool, String> {
    let font_id = validate_safe_segment(&font_id, "fontId")?;
    let version = match version {
        Some(v) if !v.trim().is_empty() => Some(validate_safe_segment(&v, "version")?),
        _ => None,
    };
    #[cfg(target_os = "android")]
    {
        let resp: BoolValue =
            call_android(&app, "fontRemove", FontRemovePayload { font_id, version })?;
        Ok(resp.value)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, font_id, version);
        unsupported()
    }
}

#[tauri::command]
pub fn android_font_read_base64<R: Runtime>(
    app: AppHandle<R>,
    font_id: String,
    version: String,
) -> Result<FontBinaryData, String> {
    let font_id = validate_safe_segment(&font_id, "fontId")?;
    let version = validate_safe_segment(&version, "version")?;
    #[cfg(target_os = "android")]
    {
        call_android(&app, "fontReadBase64", FontRefPayload { font_id, version })
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, font_id, version);
        unsupported()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_service_ids_strictly() {
        assert_eq!(validate_service_id(" openai ").unwrap(), "openai");
        assert_eq!(
            validate_service_id("image:svc_1-a.b").unwrap(),
            "image:svc_1-a.b"
        );
        assert!(validate_service_id("").is_err());
        assert!(validate_service_id("bad id").is_err());
        assert!(validate_service_id("bad/id").is_err());
        assert!(validate_service_id(&"x".repeat(129)).is_err());
    }

    #[test]
    fn validates_safe_segments_and_sha256() {
        assert_eq!(
            validate_safe_segment("noto-sans-sc", "fontId").unwrap(),
            "noto-sans-sc"
        );
        assert!(validate_safe_segment(".", "fontId").is_err());
        assert!(validate_safe_segment("..", "fontId").is_err());
        assert!(validate_safe_segment("a/b", "fontId").is_err());
        assert!(validate_safe_segment("a\\b", "fontId").is_err());

        let upper = "A".repeat(64);
        assert_eq!(normalize_sha256(&upper).unwrap(), "a".repeat(64));
        assert!(normalize_sha256("abc").is_err());
        assert!(normalize_sha256(&"g".repeat(64)).is_err());
    }

    #[test]
    fn camel_case_contract_roundtrips_cleanly() {
        let raw = r#"{
          "kind": "notificationRoute",
          "notificationRoute": {
            "routeId": "r1",
            "sessionId": "s1",
            "replyId": "m1",
            "taskId": "t1",
            "status": "completed",
            "receivedAtMs": 1700000000
          }
        }"#;
        let parsed: AndroidPlatformEvent = serde_json::from_str(raw).unwrap();
        assert_eq!(parsed.kind, "notificationRoute");
        let route = parsed.notification_route.unwrap();
        assert_eq!(route.session_id, "s1");
        assert_eq!(route.reply_id, "m1");
        assert_eq!(route.task_id.as_deref(), Some("t1"));
    }

    #[test]
    fn share_and_font_structs_preserve_expected_json_keys() {
        let req = FontInstallRequest {
            font_id: "serif-test".to_string(),
            version: "1.0.0".to_string(),
            family_name: "Serif Test".to_string(),
            url: "https://example.com/font.woff2".to_string(),
            expected_sha256: "0".repeat(64),
            max_bytes: Some(1024),
        };
        let value = serde_json::to_value(&req).unwrap();
        assert_eq!(value["fontId"], "serif-test");
        assert_eq!(value["familyName"], "Serif Test");
        assert_eq!(value["expectedSha256"], "0".repeat(64));
        assert_eq!(value["maxBytes"], 1024);
    }
}
