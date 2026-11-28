//! Only Ed25519-authenticated release assets can replace the bundled WebView UI.
use crate::updates_assets::{Bundle, MAX_ZIP, unpack};
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::signature::{ED25519, UnparsedPublicKey};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock},
    time::Duration,
};
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_http::reqwest::{Client, Url, redirect::Policy};

const NATIVE: &str = env!("CARGO_PKG_VERSION");
const API: u32 = 1;
const PUBLIC_KEY: &[u8; 32] = include_bytes!("update-public-key.bin");
const REPO: &str = "wweiyi2004/professor-chat";
const GITHUB: &str = "https://github.com";
const MANIFEST: &str = "professor-chat-update.json";
const MAX_MANIFEST: usize = 64 * 1024;
const BOOT_TIMEOUT: Duration = Duration::from_secs(45);
pub(crate) fn invalid(text: &str) -> String {
    format!("UPDATE_INVALID: {text}")
}
fn storage(e: impl std::fmt::Display) -> String {
    format!("UPDATE_STORAGE: {e}")
}
fn offline(e: impl std::fmt::Display) -> String {
    format!("UPDATE_OFFLINE: {e}")
}
fn stale() -> String {
    "UPDATE_STALE: The offered update is no longer available. Check again.".into()
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
struct Version([u32; 3]);
impl Version {
    fn parse(raw: &str) -> Result<Self, String> {
        let mut result = [0; 3];
        let mut parts = raw.split('.');
        for n in &mut result {
            let p = parts
                .next()
                .ok_or_else(|| invalid("Expected three version numbers"))?;
            if p.is_empty()
                || (p.len() > 1 && p.starts_with('0'))
                || !p.bytes().all(|c| c.is_ascii_digit())
            {
                return Err(invalid("Invalid version"));
            }
            *n = p.parse().map_err(|_| invalid("Version is out of range"))?;
        }
        if parts.next().is_some() {
            return Err(invalid("Invalid version suffix"));
        }
        Ok(Self(result))
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    signed: String,
    signature: String,
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Artifact {
    name: String,
    sha256: String,
    bytes: u64,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Release {
    schema: u32,
    version: String,
    min_host_version: String,
    native_api: u32,
    notes: String,
    ui: Artifact,
    installers: BTreeMap<String, Artifact>,
}

fn verify(envelope: &[u8], key: &[u8]) -> Result<Release, String> {
    if envelope.len() > MAX_MANIFEST {
        return Err(invalid("Manifest exceeds size limit"));
    }
    let env: Envelope =
        serde_json::from_slice(envelope).map_err(|_| invalid("Invalid signature envelope"))?;
    let signed = STANDARD
        .decode(&env.signed)
        .map_err(|_| invalid("Invalid signed data encoding"))?;
    let sig = STANDARD
        .decode(env.signature)
        .map_err(|_| invalid("Invalid signature encoding"))?;
    UnparsedPublicKey::new(&ED25519, key)
        .verify(&signed, &sig)
        .map_err(|_| invalid("Release signature verification failed"))?;
    let release: Release =
        serde_json::from_slice(&signed).map_err(|_| invalid("Invalid signed manifest"))?;
    if Version::parse(&release.min_host_version)? > Version::parse(&release.version)? {
        return Err(invalid("Minimum host version exceeds release version"));
    }
    if release.schema != 1
        || release.native_api == 0
        || release.notes.len() > 16 * 1024
        || release.ui.name != "professor-chat-ui.zip"
        || release.installers.len() != 3
    {
        return Err(invalid("Unsupported manifest fields"));
    }
    for (id, suffix) in [
        ("windows-x64", ".exe"),
        ("android-arm64-v8a", ".apk"),
        ("android-x86_64", ".apk"),
    ] {
        let a = release
            .installers
            .get(id)
            .ok_or_else(|| invalid("Missing required installer"))?;
        if !a.name.ends_with(suffix) {
            return Err(invalid("Invalid installer name"));
        }
        validate_artifact(a, 512 * 1024 * 1024)?;
    }
    validate_artifact(&release.ui, MAX_ZIP as u64)?;
    Ok(release)
}
fn validate_artifact(a: &Artifact, max: u64) -> Result<(), String> {
    if a.bytes == 0
        || a.bytes > max
        || a.name.is_empty()
        || a.name.starts_with('.')
        || a.name.len() > 180
        || !a
            .name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        || a.sha256.len() != 64
        || !a
            .sha256
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    {
        return Err(invalid("Invalid artifact name, digest or size"));
    }
    Ok(())
}
fn platform() -> &'static str {
    #[cfg(target_os = "android")]
    {
        if cfg!(target_arch = "aarch64") {
            "android-arm64-v8a"
        } else {
            "android-x86_64"
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        "windows-x64"
    }
}
fn compatible(r: &Release, native: &str) -> Result<bool, String> {
    Ok(r.native_api == API && Version::parse(&r.min_host_version)? <= Version::parse(native)?)
}
fn verified_bundle(
    envelope: &[u8],
    zip: &[u8],
    version: &str,
    key: &[u8],
    native: &str,
) -> Result<Arc<Bundle>, String> {
    let r = verify(envelope, key)?;
    if r.version != version
        || Version::parse(version)? <= Version::parse(native)?
        || !compatible(&r, native)?
    {
        return Err("UPDATE_INCOMPATIBLE: Install a compatible native version.".into());
    }
    if zip.len() as u64 != r.ui.bytes || format!("{:x}", Sha256::digest(zip)) != r.ui.sha256 {
        return Err(invalid("UI archive digest or size mismatch"));
    }
    Ok(Arc::new(Bundle::new(version.to_owned(), unpack(zip)?)))
}

#[derive(Default)]
struct Channel {
    origin: Option<Url>,
}
impl Channel {
    fn configure(&mut self) -> Result<(), String> {
        #[cfg(target_os = "windows")]
        if let Some(v) = std::env::var_os("PROFESSOR_CHAT_QA_UPDATE_ORIGIN") {
            // An ordinary installation never honors an alternate channel.
            if crate::app_data::qa_directory()?.is_some() {
                let url = Url::parse(&v.to_string_lossy())
                    .map_err(|_| invalid("Invalid isolated QA origin"))?;
                if url.scheme() != "http"
                    || url.host_str() != Some("127.0.0.1")
                    || url.port().is_none()
                    || url.path() != "/"
                    || url.username() != ""
                    || url.password().is_some()
                    || url.query().is_some()
                    || url.fragment().is_some()
                {
                    return Err(invalid("Invalid isolated QA origin"));
                }
                self.origin = Some(url)
            }
        }
        Ok(())
    }
    fn path(&self, suffix: &str) -> String {
        let origin = self
            .origin
            .as_ref()
            .map(|u| u.as_str().trim_end_matches('/'))
            .unwrap_or(GITHUB);
        format!("{origin}/{REPO}/releases/{suffix}")
    }
    fn client(&self) -> Result<Client, String> {
        let qa = self.origin.as_ref().map(|url| url.origin());
        Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(90))
            .redirect(Policy::custom(move |p| {
                let u = p.url();
                let allowed = if let Some(origin) = &qa {
                    u.origin() == *origin
                } else {
                    u.scheme() == "https"
                        && u.port_or_known_default() == Some(443)
                        && u.host_str().is_some_and(|h| {
                            h == "github.com" || h.ends_with(".githubusercontent.com")
                        })
                };
                if allowed
                    && u.username().is_empty()
                    && u.password().is_none()
                    && p.previous().len() < 6
                {
                    p.follow()
                } else {
                    p.error("Untrusted release redirect")
                }
            }))
            .user_agent("Professor-Chat-Updater/1")
            .build()
            .map_err(|e| offline(e.without_url()))
    }
}
async fn download(client: &Client, url: String, limit: usize) -> Result<Vec<u8>, String> {
    let mut res = client
        .get(url)
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .map_err(|e| offline(e.without_url()))?;
    if !res.status().is_success() {
        return Err(offline(format!(
            "Release service returned HTTP {}",
            res.status().as_u16()
        )));
    }
    if res.content_length().is_some_and(|len| len > limit as u64) {
        return Err(invalid("Download exceeds its advertised size"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| offline(e.without_url()))? {
        if chunk.len() > limit.saturating_sub(bytes.len()) {
            return Err(invalid("Download exceeds its size limit"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[derive(Default, Debug, Clone)]
struct Pointers {
    active: Option<String>,
    previous: Option<String>,
    highest: Option<String>,
    pending: bool,
}
fn open_db(dir: &Path) -> Result<Connection, String> {
    let db = Connection::open(dir.join("state.sqlite3")).map_err(storage)?;
    db.busy_timeout(Duration::from_secs(3)).map_err(storage)?;
    db.execute_batch("PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS bundles (version TEXT PRIMARY KEY, manifest BLOB NOT NULL, archive BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS activation (id INTEGER PRIMARY KEY CHECK(id=1), active TEXT, previous TEXT, highest TEXT, pending INTEGER NOT NULL);
      INSERT OR IGNORE INTO activation(id,pending) VALUES(1,0);").map_err(storage)?;
    Ok(db)
}
fn pointers(db: &Connection) -> Result<Pointers, String> {
    db.query_row(
        "SELECT active,previous,highest,pending FROM activation WHERE id=1",
        [],
        |r| {
            Ok(Pointers {
                active: r.get(0)?,
                previous: r.get(1)?,
                highest: r.get(2)?,
                pending: r.get(3)?,
            })
        },
    )
    .map_err(storage)
}
fn read_bundle(
    db: &Connection,
    ver: &str,
    key: &[u8],
    native: &str,
) -> Result<Arc<Bundle>, String> {
    // Validate blob lengths in SQL before allocating data from a damaged cache.
    let pair: Option<(Vec<u8>, Vec<u8>)> = db
        .query_row(
            "SELECT manifest, archive FROM bundles
      WHERE version=?1 AND length(manifest)<=?2 AND length(archive)<=?3",
            params![ver, MAX_MANIFEST as i64, MAX_ZIP as i64],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(storage)?;
    let (signed, bytes) = pair.ok_or_else(|| invalid("Missing cached release"))?;
    verified_bundle(&signed, &bytes, ver, key, native)
}
fn commit_pointers(db: &Connection, p: &Pointers) -> Result<(), String> {
    db.execute(
        "UPDATE activation SET active=?1, previous=?2, highest=?3, pending=?4 WHERE id=1",
        params![p.active, p.previous, p.highest, p.pending],
    )
    .map_err(storage)?;
    db.execute(
        "DELETE FROM bundles WHERE version!=COALESCE(?1,'') AND version!=COALESCE(?2,'')",
        params![p.active, p.previous],
    )
    .map_err(storage)?;
    Ok(())
}
struct Cache {
    dir: PathBuf,
    _writer: Option<Connection>,
}
impl Cache {
    fn new(dir: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&dir).map_err(storage)?;
        // Do not mistake a second living application process for a crashed UI.
        let lease = Connection::open(dir.join("writer.sqlite3")).map_err(storage)?;
        lease.busy_timeout(Duration::ZERO).map_err(storage)?;
        let writer = match lease.execute_batch("BEGIN EXCLUSIVE") {
            Ok(()) => Some(lease),
            Err(rusqlite::Error::SqliteFailure(e, _))
                if matches!(
                    e.code,
                    rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
                ) =>
            {
                None
            }
            Err(e) => return Err(storage(e)),
        };
        Ok(Self {
            dir,
            _writer: writer,
        })
    }
    fn writable(&self) -> Result<(), String> {
        if self._writer.is_some() {
            Ok(())
        } else {
            Err(storage("Another running instance owns updates"))
        }
    }
    fn load(&self, key: &[u8], native: &str) -> Result<Option<Arc<Bundle>>, String> {
        let mut db = open_db(&self.dir)?;
        let tx = db.transaction().map_err(storage)?;
        let mut p = pointers(&tx)?;
        let native_version = Version::parse(native)?;
        let from = |v: &Option<String>| {
            v.as_deref()
                .filter(|v| Version::parse(v).is_ok_and(|v| v > native_version))
                .and_then(|v| read_bundle(&tx, v, key, native).ok())
        };
        if self._writer.is_none() {
            return Ok(if p.pending { None } else { from(&p.active) });
        }
        let mut bundle = if p.pending { None } else { from(&p.active) };
        if bundle.is_none() {
            bundle = from(&p.previous);
            p.previous = None;
        }
        p.active = bundle.as_ref().map(|b| b.version.clone());
        if p.previous
            .as_ref()
            .is_some_and(|v| Version::parse(v).map_or(true, |v| v <= native_version))
        {
            p.previous = None;
        }
        p.pending = bundle.is_some();
        commit_pointers(&tx, &p)?;
        tx.commit().map_err(storage)?;
        Ok(bundle)
    }
    fn install(
        &self,
        version: &str,
        envelope: &[u8],
        bytes: &[u8],
        native: &str,
    ) -> Result<(), String> {
        self.writable()?;
        let mut db = open_db(&self.dir)?;
        let tx = db.transaction().map_err(storage)?;
        let mut p = pointers(&tx)?;
        if p.pending || !newer(version, &p, native)? {
            return Err(stale());
        }
        tx.execute(
            "INSERT INTO bundles(version,manifest,archive) VALUES(?1,?2,?3)",
            params![version, envelope, bytes],
        )
        .map_err(storage)?;
        p.previous = p.active.replace(version.to_owned());
        p.highest = Some(version.to_owned());
        p.pending = true;
        commit_pointers(&tx, &p)?;
        tx.commit().map_err(storage)
    }
    fn rollback(&self, key: &[u8], native: &str) -> Result<Option<Arc<Bundle>>, String> {
        self.writable()?;
        let mut db = open_db(&self.dir)?;
        let tx = db.transaction().map_err(storage)?;
        let mut p = pointers(&tx)?;
        let bundle = p
            .previous
            .as_deref()
            .and_then(|v| read_bundle(&tx, v, key, native).ok());
        p.previous = None;
        p.active = bundle.as_ref().map(|b| b.version.clone());
        p.pending = bundle.is_some();
        commit_pointers(&tx, &p)?;
        tx.commit().map_err(storage)?;
        Ok(bundle)
    }
}
fn newer(version: &str, p: &Pointers, native: &str) -> Result<bool, String> {
    let v = Version::parse(version)?;
    Ok(v > Version::parse(native)?
        && p.highest
            .as_deref()
            .map(Version::parse)
            .transpose()?
            .is_none_or(|highest| v > highest))
}

#[derive(Default)]
pub(crate) struct Updates {
    current: RwLock<Option<Arc<Bundle>>>,
    cache: Mutex<Option<Cache>>,
    channel: Mutex<Channel>,
    awaiting: Mutex<Option<String>>,
    offer: Mutex<Option<Vec<u8>>>,
    operation: tokio::sync::Mutex<()>,
}
impl Updates {
    pub(crate) fn bundle(&self) -> Option<Arc<Bundle>> {
        self.current
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
    fn cache<T>(&self, f: impl FnOnce(&Cache) -> Result<T, String>) -> Result<T, String> {
        let cache = self.cache.lock().map_err(storage)?;
        f(cache
            .as_ref()
            .ok_or_else(|| storage("Update storage unavailable"))?)
    }
    fn install_runtime(&self, b: Option<Arc<Bundle>>) {
        *self.awaiting.lock().unwrap_or_else(|e| e.into_inner()) =
            b.as_ref().map(|bundle| bundle.boot_id.clone());
        *self.current.write().unwrap_or_else(|e| e.into_inner()) = b;
    }
    fn initialize<R: Runtime>(&self, app: &AppHandle<R>) -> Result<(), String> {
        let dir = crate::app_data::local_data(app)?.join("ui-updates");
        let cache = Cache::new(dir)?;
        let active = cache.load(PUBLIC_KEY, NATIVE)?;
        self.channel.lock().map_err(storage)?.configure()?;
        *self.cache.lock().map_err(storage)? = Some(cache);
        self.install_runtime(active);
        Ok(())
    }
    fn network(&self, suffix: &str) -> Result<(Client, String), String> {
        let chan = self.channel.lock().map_err(storage)?;
        Ok((chan.client()?, chan.path(suffix)))
    }
    fn view_version(&self) -> String {
        self.bundle()
            .map(|b| b.version.clone())
            .unwrap_or_else(|| NATIVE.to_owned())
    }
}

// The timer is native, so a blank page, failed JavaScript import or broken IPC
// cannot prevent the embedded recovery path from running.
fn arm<R: Runtime>(app: &AppHandle<R>, updates: &Arc<Updates>) {
    let Some(bundle) = updates.bundle() else {
        return;
    };
    if updates.cache(|cache| cache.writable()).is_err() {
        return;
    }
    let id = bundle.boot_id.clone();
    let handle = app.clone();
    let state = Arc::clone(updates);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(BOOT_TIMEOUT).await;
        let _guard = state.operation.lock().await;
        if state
            .awaiting
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            != Some(&id)
        {
            return;
        }
        let next = state.cache(|cache| {
            cache.writable()?;
            let p = pointers(&open_db(&cache.dir)?)?;
            if !p.pending {
                return Ok(None);
            }
            Ok(Some(cache.rollback(PUBLIC_KEY, NATIVE)?))
        });
        let bundle = match next {
            Ok(None) => return,
            Ok(Some(bundle)) => bundle,
            Err(error) => {
                eprintln!("Cannot restore previous UI: {error}; falling back to embedded assets");
                None
            }
        };
        state.install_runtime(bundle);
        if let Some(win) = handle.get_webview_window("main") {
            let _ = win.reload();
        }
        arm(&handle, &state);
    });
}
pub(crate) fn initialize<R: Runtime>(app: &AppHandle<R>, updates: &Arc<Updates>) {
    if let Err(e) = updates.initialize(app) {
        eprintln!("UI update storage unavailable; using bundled UI: {e}");
    }
    arm(app, updates);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    native_version: &'static str,
    ui_version: String,
    platform: &'static str,
    can_rollback: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Offer {
    kind: &'static str,
    version: String,
    native_version: &'static str,
    ui_version: String,
    release_url: String,
    installer_url: Option<String>,
    notes: String,
}
#[tauri::command]
pub(crate) fn update_status(state: State<'_, Arc<Updates>>) -> Status {
    Status {
        native_version: NATIVE,
        ui_version: state.view_version(),
        platform: platform(),
        can_rollback: state.bundle().is_some() && state.cache(|c| c.writable()).is_ok(),
    }
}
#[tauri::command]
pub(crate) async fn update_check(state: State<'_, Arc<Updates>>) -> Result<Offer, String> {
    let _guard = state.operation.lock().await;
    *state.offer.lock().map_err(storage)? = None;
    let (client, url) = state.network(&format!("latest/download/{MANIFEST}"))?;
    let bytes = download(&client, url, MAX_MANIFEST).await?;
    let r = verify(&bytes, PUBLIC_KEY)?;
    let ui = state.view_version();
    let kind = state.cache(|c| {
        let p = pointers(&open_db(&c.dir)?)?;
        Ok(if !newer(&r.version, &p, NATIVE)? {
            "current"
        } else if compatible(&r, NATIVE)? {
            "hot"
        } else {
            "installer"
        })
    })?;
    let installer = r
        .installers
        .get(platform())
        .ok_or_else(|| invalid("Missing compatible installer"))?;
    let release_url = format!("{GITHUB}/{REPO}/releases/tag/v{}", r.version);
    let installer_url = (kind != "current").then(|| {
        format!(
            "{GITHUB}/{REPO}/releases/download/v{}/{}",
            r.version, installer.name
        )
    });
    if kind == "hot" {
        *state.offer.lock().map_err(storage)? = Some(bytes);
    }
    Ok(Offer {
        kind,
        version: r.version,
        native_version: NATIVE,
        ui_version: ui,
        release_url,
        installer_url,
        notes: r.notes,
    })
}
#[tauri::command]
pub(crate) async fn update_apply<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, Arc<Updates>>,
    expected_version: String,
) -> Result<Status, String> {
    let _guard = state.operation.lock().await;
    let env = state
        .offer
        .lock()
        .map_err(storage)?
        .clone()
        .ok_or_else(stale)?;
    let r = verify(&env, PUBLIC_KEY)?;
    if r.version != expected_version || !compatible(&r, NATIVE)? {
        return Err(stale());
    }
    state.cache(|cache| {
        cache.writable()?;
        let p = pointers(&open_db(&cache.dir)?)?;
        if p.pending || !newer(&r.version, &p, NATIVE)? {
            return Err(stale());
        }
        Ok(())
    })?;
    let (client, url) = state.network(&format!("download/v{}/{}", r.version, r.ui.name))?;
    let bytes = download(&client, url, r.ui.bytes as usize).await?;
    let s = Arc::clone(&state);
    let bundle = tokio::task::spawn_blocking(move || {
        let b = verified_bundle(&env, &bytes, &r.version, PUBLIC_KEY, NATIVE)?;
        s.cache(|c| c.install(&r.version, &env, &bytes, NATIVE))?;
        Ok::<_, String>(b)
    })
    .await
    .map_err(storage)??;
    state.install_runtime(Some(bundle));
    *state.offer.lock().map_err(storage)? = None;
    arm(&app, &state);
    Ok(Status {
        native_version: NATIVE,
        ui_version: state.view_version(),
        platform: platform(),
        can_rollback: true,
    })
}
#[tauri::command]
pub(crate) fn update_ready(
    state: State<'_, Arc<Updates>>,
    boot_id: Option<String>,
) -> Result<(), String> {
    if let Some(b) = state.bundle()
        && boot_id.as_deref() == Some(&b.boot_id)
    {
        state.cache(|cache| {
            if cache._writer.is_some() {
                open_db(&cache.dir)?
                    .execute(
                        "UPDATE activation SET pending=0 WHERE id=1 AND active=?1 AND pending=1",
                        params![b.version],
                    )
                    .map_err(storage)?;
            }
            Ok(())
        })?;
        let mut pending = state.awaiting.lock().map_err(storage)?;
        if pending.as_ref() == Some(&b.boot_id) {
            *pending = None;
        }
    }
    Ok(())
}
#[tauri::command]
pub(crate) async fn update_rollback<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, Arc<Updates>>,
) -> Result<Status, String> {
    let _guard = state.operation.lock().await;
    if state.bundle().is_none() {
        return Err(stale());
    }
    let s = Arc::clone(&state);
    let bundle =
        tokio::task::spawn_blocking(move || s.cache(|cache| cache.rollback(PUBLIC_KEY, NATIVE)))
            .await
            .map_err(storage)??;
    state.install_runtime(bundle);
    *state.offer.lock().map_err(storage)? = None;
    arm(&app, &state);
    Ok(Status {
        native_version: NATIVE,
        ui_version: state.view_version(),
        platform: platform(),
        can_rollback: state.bundle().is_some(),
    })
}

#[cfg(test)]
#[path = "update_tests.rs"]
mod tests;
