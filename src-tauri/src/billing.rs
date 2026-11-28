use crate::model_http::{ModelHttp, profile_credential_id, read_secret, write_secret};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::{AppHandle, Runtime, State};
use tauri_plugin_http::reqwest::{Client, Url};

pub(crate) fn control_slot(id: &str, runtime: &str) -> String {
    format!(
        "private:billing-{:x}",
        Sha256::digest(format!("{id}\0{runtime}").as_bytes())
    )
}
pub(crate) const OD: &str = "https://amr-link.open-design.ai/v1";
pub(crate) fn has_opendesign_authorization<R: Runtime>(
    app: &AppHandle<R>,
    slot: &str,
    runtime: &str,
) -> bool {
    read_secret(app, &control_slot(slot, runtime))
        .ok()
        .flatten()
        .is_some()
}
pub(crate) fn clone_opendesign_authorization<R: Runtime>(
    app: &AppHandle<R>,
    original: &str,
    destination: &str,
    runtime: &str,
) -> Result<(), String> {
    if let Some(control) = read_secret(app, &control_slot(original, runtime))? {
        write_secret(app, control_slot(destination, runtime), control)?;
    }
    Ok(())
}
const CC: &str = "https://api.commandcode.ai/provider/v1";
const AMR: &str = "https://amr-api.open-design.ai/api/v1";
#[tauri::command]
pub async fn billing_attach_opendesign<R: Runtime>(
    app: AppHandle<R>,
    service_id: String,
    base_url: String,
    control: String,
) -> Result<(), String> {
    if base_url != OD || control.trim().is_empty() {
        return Err("Invalid OpenDesign connection".into());
    }
    let slot = profile_credential_id(&Url::parse(OD).unwrap(), Some(&service_id))?;
    let runtime = read_secret(&app, &slot)?.ok_or("Missing OpenDesign runtime key")?;
    write_secret(&app, control_slot(&slot, &runtime), control)
}

async fn get(client: &Client, url: &str, key: &str) -> Result<Value, String> {
    let r = client
        .get(url)
        .bearer_auth(key)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    if !r.status().is_success() {
        return Err(format!("Billing HTTP {}", r.status().as_u16()));
    }
    serde_json::from_slice(&r.bytes().await.map_err(|e| e.without_url().to_string())?)
        .map_err(|_| "Invalid billing response".into())
}
#[tauri::command]
pub async fn provider_billing<R: Runtime>(
    app: AppHandle<R>,
    service: State<'_, ModelHttp>,
    base_url: String,
    service_id: String,
) -> Result<Vec<Value>, String> {
    if base_url != OD && base_url != CC {
        return Err("No billing endpoint for this provider".into());
    }
    let id = profile_credential_id(&Url::parse(&base_url).unwrap(), Some(&service_id))?;
    let runtime = read_secret(&app, &id)?.ok_or("Connect this account first")?;
    let mut rows = Vec::new();
    if base_url == CC {
        let raw = get(
            &service.client,
            "https://api.commandcode.ai/alpha/billing/credits",
            &runtime,
        )
        .await?;
        let data = raw.get("data").unwrap_or(&raw);
        let credits = data.get("credits").unwrap_or(data);
        for k in ["monthlyCredits", "purchasedCredits", "freeCredits"] {
            if credits[k].is_number() {
                rows.push(json!({"label":k,"remaining":credits[k],"unit":"USD"}))
            }
        }
        if let Some(wins) = credits
            .get("windowLimits")
            .or_else(|| data.get("windowLimits"))
            .and_then(Value::as_object)
        {
            for (name, w) in wins {
                if let (Some(cap), Some(used)) = (w["cap"].as_f64(), w["used"].as_f64()) {
                    rows.push(json!({"label":name,"remaining":(cap-used).max(0.0),"limit":cap,"reset":w.get("resetAt")}))
                }
            }
        }
    } else {
        let control = read_secret(&app, &control_slot(&id, &runtime))?
            .ok_or("Use OpenDesign account authorization for billing access")?;
        let bal = get(&service.client, &format!("{AMR}/wallet/balance"), &control).await?;
        if let Some(amount) = bal["balanceUsd"]
            .as_str()
            .filter(|s| s.parse::<f64>().is_ok())
        {
            rows.push(json!({"label":"Wallet","remaining":amount,"unit":"USD"}))
        }
        if let Ok(ws) = get(
            &service.client,
            &format!("{AMR}/workspaces/current"),
            &control,
        )
        .await
        {
            let workspace = [
                "/activeWorkspaceId",
                "/workspaceId",
                "/id",
                "/workspace/id",
                "/data/id",
                "/data/workspace/id",
                "/data/activeWorkspaceId",
            ]
            .iter()
            .find_map(|p| ws.pointer(p).and_then(Value::as_str));
            if let Some(w) = workspace.filter(|s| {
                !s.is_empty()
                    && s.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
            }) {
                let url = format!("{AMR}/workspaces/{w}/billing/coding-plan-usage");
                let r = service
                    .client
                    .get(url)
                    .bearer_auth(&control)
                    .header("x-vela-workspace-id", w)
                    .timeout(Duration::from_secs(15))
                    .send()
                    .await;
                if let Ok(r) = r
                    && r.status().is_success()
                    && let Ok(bytes) = r.bytes().await
                    && let Ok(v) = serde_json::from_slice::<Value>(&bytes)
                {
                    if let Some(windows) = v
                        .get("windows")
                        .or_else(|| v.pointer("/data/windows"))
                        .and_then(Value::as_array)
                    {
                        for win in windows {
                            if !win["remainingCredits"].is_null() {
                                rows.push(json!({"label":win["policyId"],"remaining":win["remainingCredits"],"limit":win["limitCredits"],"reset":win["resetsAt"]}))
                            }
                        }
                    }
                }
            }
        }
    }
    if rows.is_empty() {
        return Err("The service did not report a usable balance".into());
    }
    Ok(rows)
}
