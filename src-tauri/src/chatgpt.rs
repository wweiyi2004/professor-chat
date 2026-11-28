//! Sign in with ChatGPT for a locally running public OAuth client.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header, jwk::JwkSet};
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_http::reqwest::{Client, Response, Url};
use tauri_plugin_opener::OpenerExt;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    sync::{Mutex, watch},
    time::timeout,
};

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpStream;

    #[tokio::test]
    async fn callback_ignores_unrelated_requests_and_requires_correct_state() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let url = Url::parse(&format!("http://{addr}/auth/callback")).unwrap();
        let task = tokio::spawn(async move { callback(listener, "expected", &url).await });
        for path in [
            "/favicon.ico",
            "/auth/callback?code=no&state=wrong",
            "/auth/callback?code=accepted&state=expected&client_id=issued",
        ] {
            let mut client = TcpStream::connect(addr).await.unwrap();
            client
                .write_all(format!("GET {path} HTTP/1.1\r\nHost: {addr}\r\n\r\n").as_bytes())
                .await
                .unwrap();
        }
        let result = timeout(Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(result, ("accepted".into(), Some("issued".into())));
        assert!(check_scope("openid profile").is_err());
        assert!(check_scope(SCOPE).is_ok());
        assert_eq!(slot(None).unwrap(),slot(Some("model-siwc-personal")).unwrap());
        assert_ne!(slot(Some("model-siwc-a")).unwrap(),slot(Some("model-siwc-b")).unwrap());
        assert!(slot(Some("another-key")).is_err());
    }
}

pub(crate) const API: &str = "https://api.openai.com/v1";
pub(crate) const VAULT_KEY: &str = "private:chatgpt-vault-v1";
const ISSUER: &str = "https://auth.openai.com";
const TOKEN: &str = "https://auth.openai.com/api/accounts/oauth/token";
const SCOPE: &str = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";

pub struct LoginState {
    login: Mutex<()>,
    vault: Mutex<()>,
    cancellations: watch::Sender<Option<String>>,
}

impl Default for LoginState {
    fn default() -> Self {
        Self {
            login: Mutex::new(()),
            vault: Mutex::new(()),
            cancellations: watch::channel(None).0,
        }
    }
}

pub(crate) fn is_profile(id: Option<&str>) -> bool {
    id.is_some_and(|s| {
        s.starts_with("model-siwc-")
            && s.len() > 11
            && s.len() <= 100
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    })
}

fn slot(id: Option<&str>) -> Result<String, String> {
    match id.unwrap_or("model-siwc-personal") {
        "model-siwc-personal" => Ok("session".into()),
        s if is_profile(Some(s)) => Ok(format!("session:{s}")),
        _ => Err("Invalid ChatGPT account profile".into()),
    }
}

#[derive(Serialize, Deserialize)]
struct Session {
    client_id: String,
    subject: String,
    access: String,
    refresh: String,
    id_token: String,
    expires: u64,
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: String,
    id_token: Option<String>,
    expires_in: u64,
    scope: Option<String>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "System randomness unavailable")?;
    Ok(bytes)
}

fn database<R: Runtime>(app: &AppHandle<R>) -> Result<Connection, String> {
    let root = crate::app_data::local_data(app)?.join("private-auth");
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let db = Connection::open(root.join("chatgpt-auth.sqlite3")).map_err(|e| e.to_string())?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS auth(k TEXT PRIMARY KEY,v BLOB NOT NULL)")
        .map_err(|e| e.to_string())?;
    Ok(db)
}

fn value(db: &Connection, key: &str) -> Result<Option<Vec<u8>>, String> {
    db.query_row("SELECT v FROM auth WHERE k=?1", [key], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())
}

fn host_id<R: Runtime>(app: &AppHandle<R>) -> Result<String, String> {
    let db = database(app)?;
    let id = format!("urn:uuid:{}", uuid::Uuid::new_v4());
    db.execute(
        "INSERT OR IGNORE INTO auth VALUES('host',?1)",
        [id.as_bytes()],
    )
    .map_err(|e| e.to_string())?;
    String::from_utf8(value(&db, "host")?.ok_or("Missing host ID")?).map_err(|e| e.to_string())
}

pub(crate) fn configured<R: Runtime>(
    app: &AppHandle<R>,
    profile: Option<&str>,
) -> Result<bool, String> {
    Ok(value(&database(app)?, &slot(profile)?)?.is_some())
}

fn vault_key<R: Runtime>(app: &AppHandle<R>, create: bool) -> Result<aead::LessSafeKey, String> {
    let key = match crate::model_http::read_secret(app, VAULT_KEY)? {
        Some(s) => B64.decode(s).map_err(|_| "Invalid vault key")?,
        None if create => {
            let bytes = random::<32>()?;
            crate::model_http::write_secret(app, VAULT_KEY.into(), B64.encode(bytes))?;
            bytes.to_vec()
        }
        None => return Err("ChatGPT credential unavailable; reconnect the account".into()),
    };
    Ok(aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, &key).map_err(|_| "Invalid vault key")?,
    ))
}

fn load<R: Runtime>(app: &AppHandle<R>, key: &str) -> Result<Option<Session>, String> {
    let Some(mut data) = value(&database(app)?, key)? else {
        return Ok(None);
    };
    if data.len() < 12 {
        return Err("Invalid saved credential".into());
    }
    let (prefix, ciphertext) = data.split_at_mut(12);
    let nonce =
        aead::Nonce::try_assume_unique_for_key(prefix).map_err(|_| "Invalid vault nonce")?;
    let plain = vault_key(app, false)?
        .open_in_place(nonce, aead::Aad::empty(), ciphertext)
        .map_err(|_| "Credential decryption failed")?;
    serde_json::from_slice(plain)
        .map(Some)
        .map_err(|_| "Invalid credential record".into())
}

fn save<R: Runtime>(app: &AppHandle<R>, key: &str, session: &Session) -> Result<(), String> {
    let nonce = random::<12>()?;
    let mut encrypted = serde_json::to_vec(session).map_err(|e| e.to_string())?;
    vault_key(app, true)?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::empty(),
            &mut encrypted,
        )
        .map_err(|_| "Credential encryption failed")?;
    let blob = [nonce.as_slice(), encrypted.as_slice()].concat();
    database(app)?
        .execute(
            "INSERT OR REPLACE INTO auth VALUES(?1,?2)",
            params![key, blob],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn client<R: Runtime>(app: &AppHandle<R>) -> Client {
    app.state::<crate::model_http::ModelHttp>().client.clone()
}

async fn json<T: serde::de::DeserializeOwned>(
    response: Result<Response, tauri_plugin_http::reqwest::Error>,
) -> Result<T, String> {
    let res = response.map_err(|e| e.without_url().to_string())?;
    if !res.status().is_success() {
        return Err(format!(
            "ChatGPT HTTP {} · reconnect if authorization expired",
            res.status().as_u16()
        ));
    }
    serde_json::from_slice(&res.bytes().await.map_err(|e| e.without_url().to_string())?)
        .map_err(|_| "Invalid ChatGPT response".into())
}

async fn tokens(client: &Client, params: &[(&str, &str)]) -> Result<Tokens, String> {
    let body = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(params.iter().copied())
        .finish();
    json(
        client
            .post(TOKEN)
            .timeout(Duration::from_secs(30))
            .header("content-type", "application/x-www-form-urlencoded")
            .body(body)
            .send()
            .await,
    )
    .await
}

fn check_scope(scope: &str) -> Result<(), String> {
    if ["chatgpt.tokens.use.direct", "resource.invoke"]
        .iter()
        .all(|required| scope.split_whitespace().any(|s| s == *required))
    {
        Ok(())
    } else {
        Err("ChatGPT plan usage was not authorized for this account".into())
    }
}

async fn identity(
    client: &Client,
    jwt: &str,
    audience: &str,
    nonce: &str,
) -> Result<String, String> {
    let header = decode_header(jwt).map_err(|_| "Invalid OpenAI identity")?;
    if header.alg != Algorithm::RS256 {
        return Err("Invalid OpenAI identity algorithm".into());
    }
    let keys: JwkSet = json(
        client
            .get(format!("{ISSUER}/.well-known/jwks.json"))
            .timeout(Duration::from_secs(20))
            .send()
            .await,
    )
    .await?;
    let jwk = keys
        .find(header.kid.as_deref().ok_or("Missing identity key")?)
        .ok_or("Unknown identity key")?;
    let mut verify = Validation::new(Algorithm::RS256);
    verify.set_audience(&[audience]);
    verify.set_issuer(&[ISSUER]);
    verify.set_required_spec_claims(&["sub", "iss", "exp", "aud"]);
    verify.validate_nbf = true;
    let claims = decode::<Value>(
        jwt,
        &DecodingKey::from_jwk(jwk).map_err(|_| "Invalid identity key")?,
        &verify,
    )
    .map_err(|_| "OpenAI identity verification failed")?
    .claims;
    if claims["nonce"].as_str() != Some(nonce) {
        return Err("Invalid sign-in nonce".into());
    }
    claims["sub"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "Missing account identity".into())
}

async fn callback(
    listener: TcpListener,
    state: &str,
    redirect: &Url,
) -> Result<(String, Option<String>), String> {
    loop {
        let (mut stream, _) = listener.accept().await.map_err(|e| e.to_string())?;
        let mut reader = BufReader::new(&mut stream);
        let mut line = String::new();
        let mut limited = tokio::io::AsyncReadExt::take(&mut reader, 16384);
        if !matches!(
            timeout(Duration::from_secs(3), limited.read_line(&mut line)).await,
            Ok(Ok(1..))
        ) {
            continue;
        }
        let mut parts = line.split_whitespace();
        if parts.next() != Some("GET") {
            continue;
        }
        let target = parts.next().unwrap_or("");
        if !target.starts_with("/auth/callback?") {
            continue;
        }
        let Ok(url) = redirect.join(target) else {
            continue;
        };
        let param = |name: &str| {
            url.query_pairs()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.into_owned())
        };
        if param("state").as_deref() != Some(state) {
            continue;
        }
        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\n\r\nReturn to Professor Chat. You may close this tab.").await;
        if param("error").is_some() {
            return Err("ChatGPT sign-in cancelled or access denied".into());
        }
        return Ok((
            param("code").ok_or("Missing authorization code")?,
            param("client_id"),
        ));
    }
}

#[tauri::command]
pub async fn chatgpt_login<R: Runtime>(
    app: AppHandle<R>,
    service_id: Option<String>,
    request_id: Option<String>,
) -> Result<(), String> {
    let key = slot(service_id.as_deref())?;
    let state = app.state::<LoginState>();
    let _login = state.login.try_lock().map_err(|_| "A ChatGPT sign-in is already open")?;
    if let Some(id) = request_id {
        let mut cancellations = state.cancellations.subscribe();
        tokio::select! {
            biased;
            _ = cancellations.wait_for(|value| value.as_ref() == Some(&id)) => Err("ChatGPT sign-in cancelled".into()),
            result = complete_login(&app, &key, &state) => result,
        }
    } else {
        complete_login(&app, &key, &state).await
    }
}

#[tauri::command]
pub fn chatgpt_cancel_login(state: tauri::State<'_, LoginState>, request_id: String) {
    state.cancellations.send_replace(Some(request_id));
}

async fn complete_login<R: Runtime>(app: &AppHandle<R>, key: &str, state: &LoginState) -> Result<(), String> {
    let previous = {
        let _guard = state.vault.lock().await;
        load(app, key)?
    };
    let host = host_id(app)?;
    let verifier = B64.encode(random::<32>()?);
    let nonce = B64.encode(random::<32>()?);
    let csrf = B64.encode(random::<32>()?);
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| e.to_string())?;
    let redirect = Url::parse(&format!(
        "http://{}/auth/callback",
        listener.local_addr().map_err(|e| e.to_string())?
    ))
    .map_err(|e| e.to_string())?;
    let mut url = Url::parse(&format!("{ISSUER}/api/accounts/authorize")).unwrap();
    {
        let mut query = url.query_pairs_mut();
        query.extend_pairs([
            (
                "client_id",
                previous
                    .as_ref()
                    .map_or("dynamic_agent_client", |p| p.client_id.as_str()),
            ),
            ("ext_agent_host_id", host.as_str()),
            ("response_type", "code"),
            ("scope", SCOPE),
            ("resource", API),
            ("redirect_uri", redirect.as_str()),
            ("state", &csrf),
            ("nonce", &nonce),
            ("code_challenge_method", "S256"),
            (
                "code_challenge",
                &B64.encode(Sha256::digest(verifier.as_bytes())),
            ),
        ]);
        if previous.is_none() {
            query.append_pair("agent_name_hint", "Professor Chat");
        }
    }
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|e| e.to_string())?;
    let (code, returned) = timeout(
        Duration::from_secs(180),
        callback(listener, &csrf, &redirect),
    )
    .await
    .map_err(|_| "ChatGPT sign-in timed out")??;
    let client_id = match previous.as_ref() {
        Some(p) if returned.as_ref().is_none_or(|id| id == &p.client_id) => p.client_id.clone(),
        Some(_) => return Err("ChatGPT registration changed".into()),
        None => returned
            .filter(|s| !s.is_empty() && s != "dynamic_agent_client")
            .ok_or("Missing issued client ID")?,
    };
    let api = client(app);
    let result = tokens(
        &api,
        &[
            ("grant_type", "authorization_code"),
            ("client_id", &client_id),
            ("code", &code),
            ("code_verifier", &verifier),
            ("redirect_uri", redirect.as_str()),
            ("resource", API),
        ],
    )
    .await?;
    check_scope(result.scope.as_deref().unwrap_or(""))?;
    let id_token = result.id_token.ok_or("Missing OpenAI identity")?;
    let subject = identity(&api, &id_token, &client_id, &nonce).await?;
    if previous.is_some_and(|p| p.subject != subject) {
        return Err("ChatGPT account changed during sign-in".into());
    }
    let _guard = state.vault.lock().await;
    save(
        app,
        key,
        &Session {
            client_id,
            subject,
            access: result.access_token,
            refresh: result.refresh_token,
            id_token,
            expires: now().saturating_add(result.expires_in),
        },
    )
}

pub(crate) async fn access_token<R: Runtime>(
    app: &AppHandle<R>,
    profile: Option<&str>,
) -> Result<String, String> {
    let key = slot(profile)?;
    let state = app.state::<LoginState>();
    let _guard = state.vault.lock().await;
    let mut current = load(app, &key)?.ok_or("Connect your ChatGPT account in Settings")?;
    if current.expires <= now() + 60 {
        let next = tokens(
            &client(app),
            &[
                ("grant_type", "refresh_token"),
                ("client_id", &current.client_id),
                ("refresh_token", &current.refresh),
                ("resource", API),
            ],
        )
        .await?;
        if let Some(scope) = next.scope {
            check_scope(&scope)?;
        }
        current.access = next.access_token;
        current.refresh = next.refresh_token;
        current.expires = now().saturating_add(next.expires_in);
        save(app, &key, &current)?;
    }
    Ok(current.access)
}

#[derive(Serialize)]
pub struct Model {
    slug: String,
    label: String,
    input_modalities: Value,
    supported_reasoning_levels: Value,
    web_search_tool_type: Value,
}
#[tauri::command]
pub async fn chatgpt_models<R: Runtime>(
    app: AppHandle<R>,
    service_id: Option<String>,
) -> Result<Vec<Model>, String> {
    let token = access_token(&app, service_id.as_deref()).await?;
    let data: Value = json(
        client(&app)
            .get(format!("{API}/models"))
            .bearer_auth(token)
            .timeout(Duration::from_secs(30))
            .send()
            .await,
    )
    .await?;
    let models = data["models"]
        .as_array()
        .ok_or("ChatGPT model catalog unavailable")?
        .iter()
        .filter(|m| m["visibility"] == "list")
        .filter_map(|m| {
            let slug = m["slug"].as_str()?;
            Some(Model {
                slug: slug.to_owned(),
                input_modalities: m["input_modalities"].clone(),
                supported_reasoning_levels: m["supported_reasoning_levels"].clone(),
                web_search_tool_type: m["web_search_tool_type"].clone(),
                label: m["display_name"].as_str().unwrap_or(slug).to_owned(),
            })
        })
        .collect();
    Ok(models)
}

#[tauri::command]
pub async fn chatgpt_logout<R: Runtime>(
    app: AppHandle<R>,
    service_id: Option<String>,
) -> Result<(), String> {
    let key = slot(service_id.as_deref())?;
    let state = app.state::<LoginState>();
    let _login = state
        .login
        .try_lock()
        .map_err(|_| "Finish the current sign-in first")?;
    let _guard = state.vault.lock().await;
    if let Some(s) = load(&app, &key)? {
        let body = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs([
                ("token", s.refresh.as_str()),
                ("token_type_hint", "refresh_token"),
                ("client_id", s.client_id.as_str()),
            ])
            .finish();
        let response = client(&app)
            .post(format!("{ISSUER}/api/accounts/oauth/revoke"))
            .timeout(Duration::from_secs(15))
            .header("content-type", "application/x-www-form-urlencoded")
            .body(body)
            .send()
            .await
            .map_err(|e| e.without_url().to_string())?;
        if !response.status().is_success() && response.status().as_u16() != 401 {
            return Err(format!(
                "ChatGPT revocation returned HTTP {}",
                response.status().as_u16()
            ));
        }
    }
    database(&app)?
        .execute("DELETE FROM auth WHERE k=?1", [&key])
        .map_err(|e| e.to_string())?;
    Ok(())
}
