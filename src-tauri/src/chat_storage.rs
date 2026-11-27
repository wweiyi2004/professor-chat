//! Durable storage for the existing conversation tree and attachment originals.

use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{
    AppHandle, Emitter, Runtime, State,
    async_runtime::spawn_blocking,
    ipc::{Request, Response},
};

const LIVE: &str = "live";

#[derive(Default)]
pub struct ChatStorage(Arc<Mutex<HashMap<std::path::PathBuf, Connection>>>);

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum StorageAction {
    NeedsMigration,
    Summaries,
    Load {
        id: String,
    },
    SessionSnapshot {
        id: String,
    },
    LookupTurn {
        command_id: String,
    },
    SubmitTurn {
        command_id: String,
        session: Value,
        reply_id: String,
        batch: Option<String>,
    },
    Save {
        session: Value,
        batch: Option<String>,
    },
    MoveFiles {
        from: String,
        to: String,
    },
    Clear {
        bucket: String,
    },
    AddStaging {
        bucket: String,
        session: Value,
    },
    StagingTypes {
        bucket: String,
        types: std::collections::BTreeMap<String, String>,
    },
    Commit {
        bucket: String,
        migration: bool,
        replace_workspace: Option<bool>,
    },
    DetachProject {
        project_id: String,
    },
    Rename {
        id: String,
        title: String,
    },
    Delete {
        id: String,
    },
    WorkspaceKvGet {
        key: String,
    },
    WorkspaceKvSet {
        bucket: Option<String>,
        key: String,
        value: Option<String>,
    },
    ProjectAssetList {
        project_id: Option<String>,
    },
    ProjectAssetDelete {
        id: String,
    },
    ToolJournal {
        op: String,
        command_id: Option<String>,
        owner: Option<String>,
        expires_at: Option<i64>,
        now: Option<i64>,
        snapshot: Option<String>,
    },
    Diagnostics,
}

#[derive(Deserialize)]
struct FileFrame {
    workspace: Option<String>,
    bucket: String,
    id: String,
    mime: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssetFrame {
    workspace: Option<String>,
    bucket: String,
    id: String,
    project_id: String,
    session_id: Option<String>,
    meta: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionMeta<'a> {
    id: &'a str,
    title: &'a str,
    created_at: f64,
    updated_at: f64,
    #[serde(default)]
    project_id: Option<&'a str>,
}

fn connect(path: &Path) -> Result<Connection, String> {
    let directory = path.parent().ok_or("The storage path has no directory")?;
    std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let connection = Connection::open(path).map_err(sql_error)?;
    connection
        .busy_timeout(Duration::from_secs(5))
        .map_err(sql_error)?;
    connection.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
         CREATE TABLE IF NOT EXISTS chat_meta (key TEXT PRIMARY KEY);
         CREATE TABLE IF NOT EXISTS chat_staging_lease (bucket TEXT PRIMARY KEY, touched INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS chat_sessions (
           bucket TEXT NOT NULL, id TEXT NOT NULL, record TEXT NOT NULL, summary TEXT NOT NULL,
           PRIMARY KEY(bucket,id)
         );
         CREATE TABLE IF NOT EXISTS chat_files (
           bucket TEXT NOT NULL, id TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL,
           PRIMARY KEY(bucket,id)
         );
         CREATE TABLE IF NOT EXISTS chat_file_refs (
           bucket TEXT NOT NULL, session_id TEXT NOT NULL, file_id TEXT NOT NULL,
           PRIMARY KEY(bucket,session_id,file_id),
           FOREIGN KEY(bucket,session_id) REFERENCES chat_sessions(bucket,id)
             ON UPDATE CASCADE ON DELETE CASCADE
         );
         CREATE INDEX IF NOT EXISTS chat_file_ref_lookup ON chat_file_refs(bucket,file_id);
         CREATE TABLE IF NOT EXISTS workspace_kv (
           bucket TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
           PRIMARY KEY(bucket,key)
         );
         CREATE TABLE IF NOT EXISTS project_assets (
           bucket TEXT NOT NULL, id TEXT NOT NULL, project_id TEXT NOT NULL,
           session_id TEXT, meta TEXT NOT NULL, bytes BLOB NOT NULL,
           PRIMARY KEY(bucket,id)
         );
         CREATE TABLE IF NOT EXISTS tool_journal (
           bucket TEXT NOT NULL, command_id TEXT NOT NULL, owner TEXT,
           expires_at INTEGER NOT NULL, snapshot TEXT NOT NULL,
           PRIMARY KEY(bucket,command_id)
         );
         CREATE TABLE IF NOT EXISTS chat_session_revisions (
           session_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, sequence INTEGER NOT NULL UNIQUE
         );
         CREATE TABLE IF NOT EXISTS chat_send_commands (
           command_id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
           reply_id TEXT NOT NULL, revision INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS chat_generation_tasks (
           reply_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, status TEXT NOT NULL,
           interrupted INTEGER NOT NULL DEFAULT 0
         );
         CREATE INDEX IF NOT EXISTS chat_generation_by_session ON chat_generation_tasks(session_id);
         CREATE TRIGGER IF NOT EXISTS chat_session_insert_revision
           AFTER INSERT ON chat_sessions WHEN NEW.bucket='live'
         BEGIN
           INSERT INTO chat_session_revisions VALUES (
             NEW.id, 1, (SELECT COALESCE(MAX(sequence),0)+1 FROM chat_session_revisions))
           ON CONFLICT(session_id) DO UPDATE SET revision=revision+1, sequence=excluded.sequence;
         END;
         CREATE TRIGGER IF NOT EXISTS chat_session_update_revision
           AFTER UPDATE ON chat_sessions WHEN NEW.bucket='live'
         BEGIN
           INSERT INTO chat_session_revisions VALUES (
             NEW.id, 1, (SELECT COALESCE(MAX(sequence),0)+1 FROM chat_session_revisions))
           ON CONFLICT(session_id) DO UPDATE SET revision=revision+1, sequence=excluded.sequence;
         END;
         CREATE TRIGGER IF NOT EXISTS chat_session_delete_revision
           AFTER DELETE ON chat_sessions WHEN OLD.bucket='live'
         BEGIN
           INSERT INTO chat_session_revisions VALUES (
             OLD.id, 1, (SELECT COALESCE(MAX(sequence),0)+1 FROM chat_session_revisions))
           ON CONFLICT(session_id) DO UPDATE SET revision=revision+1, sequence=excluded.sequence;
           DELETE FROM chat_generation_tasks WHERE session_id=OLD.id;
         END;
         BEGIN IMMEDIATE;
         DELETE FROM chat_sessions WHERE bucket IN
           (SELECT bucket FROM chat_staging_lease WHERE touched < unixepoch()-86400);
         DELETE FROM chat_files WHERE bucket IN
           (SELECT bucket FROM chat_staging_lease WHERE touched < unixepoch()-86400);
         DELETE FROM workspace_kv WHERE bucket IN
           (SELECT bucket FROM chat_staging_lease WHERE touched < unixepoch()-86400);
         DELETE FROM project_assets WHERE bucket IN
           (SELECT bucket FROM chat_staging_lease WHERE touched < unixepoch()-86400);
         DELETE FROM tool_journal WHERE bucket IN
           (SELECT bucket FROM chat_staging_lease WHERE touched < unixepoch()-86400);
         DELETE FROM chat_staging_lease WHERE touched < unixepoch()-86400;
         COMMIT;",
    ).map_err(sql_error)?;
    Ok(connection)
}

fn sql_error(error: rusqlite::Error) -> String {
    error.to_string()
}

pub(crate) fn workspace_filename(workspace: Option<&str>) -> Result<String, String> {
    match workspace {
        Some(id) => {
            validate_bucket(id, "copy-")?;
            Ok(format!("{id}.sqlite3"))
        }
        None => Ok("chat-workspace.sqlite3".to_owned()),
    }
}

async fn with_store<R: Runtime, T: Send + 'static>(
    app: AppHandle<R>,
    storage: State<'_, ChatStorage>,
    workspace: Option<String>,
    operation: impl FnOnce(&mut Connection) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let path = crate::app_data::local_data(&app)?.join(workspace_filename(workspace.as_deref())?);
    let connection = storage.0.clone();
    spawn_blocking(move || {
        let mut databases = connection.lock().map_err(|_| "Chat storage lock failed")?;
        let database = match databases.entry(path) {
            std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::hash_map::Entry::Vacant(entry) => {
                let mut database = connect(entry.key())?;
                recover_interrupted(&mut database)?;
                entry.insert(database)
            }
        };
        operation(database)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn validate_bucket(bucket: &str, prefix: &str) -> Result<(), String> {
    let id = bucket
        .strip_prefix(prefix)
        .ok_or("Invalid chat storage operation")?;
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err("Invalid chat storage namespace".into());
    }
    Ok(())
}

fn summaries(connection: &Connection) -> Result<Value, String> {
    let mut sql = connection
        .prepare("SELECT summary FROM chat_sessions WHERE bucket = 'live'")
        .map_err(sql_error)?;
    let rows = sql
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(sql_error)?;
    let rows = rows
        .map(|row| {
            serde_json::from_str(&row.map_err(sql_error)?).map_err(|error| error.to_string())
        })
        .collect::<Result<Vec<Value>, String>>()?;
    Ok(Value::Array(rows))
}

fn load_session(connection: &Connection, bucket: &str, id: &str) -> Result<Option<Value>, String> {
    let row: Option<String> = connection
        .query_row(
            "SELECT record FROM chat_sessions WHERE bucket = ?1 AND id = ?2",
            params![bucket, id],
            |row| row.get(0),
        )
        .optional()
        .map_err(sql_error)?;
    row.map(|record| serde_json::from_str(&record).map_err(|error| error.to_string()))
        .transpose()
}

fn file_references(session: &Value) -> BTreeSet<&str> {
    session["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|message| message["role"] == "user")
        .flat_map(|message| message["files"].as_array().into_iter().flatten())
        .filter_map(|file| file["id"].as_str())
        .collect()
}

fn put_session(
    transaction: &Transaction<'_>,
    bucket: &str,
    session: &Value,
    fresh: bool,
) -> Result<(), String> {
    let meta = SessionMeta::deserialize(session).map_err(|error| error.to_string())?;
    let mut summary = json!({
        "id": meta.id, "title": meta.title,
        "createdAt": meta.created_at, "updatedAt": meta.updated_at,
    });
    if let Some(project_id) = meta.project_id {
        summary["projectId"] = Value::String(project_id.to_owned());
    }
    let statement = if fresh {
        "INSERT INTO chat_sessions(bucket,id,record,summary) VALUES (?1,?2,?3,?4)"
    } else {
        "INSERT INTO chat_sessions(bucket,id,record,summary) VALUES (?1,?2,?3,?4)
         ON CONFLICT(bucket,id) DO UPDATE SET record=excluded.record, summary=excluded.summary"
    };
    transaction
        .execute(
            statement,
            params![bucket, meta.id, session.to_string(), summary.to_string()],
        )
        .map_err(sql_error)?;
    transaction
        .execute(
            "DELETE FROM chat_file_refs WHERE bucket=?1 AND session_id=?2",
            params![bucket, meta.id],
        )
        .map_err(sql_error)?;
    let mut attach = transaction
        .prepare("INSERT INTO chat_file_refs(bucket, session_id, file_id) VALUES (?1, ?2, ?3)")
        .map_err(sql_error)?;
    for id in file_references(session) {
        attach
            .execute(params![bucket, meta.id, id])
            .map_err(sql_error)?;
    }
    if bucket == LIVE {
        update_generation_tasks(transaction, meta.id, session)?;
    }
    Ok(())
}

fn update_generation_tasks(
    transaction: &Transaction<'_>,
    id: &str,
    session: &Value,
) -> Result<(), String> {
    let record = session.to_string();
    transaction
        .execute(
            "DELETE FROM chat_generation_tasks WHERE session_id=?1 AND NOT EXISTS (
          SELECT 1 FROM json_each(?2,'$.messages')
          WHERE value->>'role'='assistant' AND value->>'id'=reply_id)",
            params![id, record],
        )
        .map_err(sql_error)?;
    transaction.execute(
        "INSERT INTO chat_generation_tasks(reply_id,session_id,status,interrupted)
         SELECT value->>'id', ?1, value->>'status',
                COALESCE(value->>'$.error.kind'='interrupted',0)
         FROM json_each(?2,'$.messages')
         WHERE value->>'role'='assistant' AND value->>'id' IS NOT NULL
           AND (value->>'status' IN ('pending','streaming')
             OR EXISTS(SELECT 1 FROM chat_generation_tasks WHERE reply_id=value->>'id'))
         ON CONFLICT(reply_id) DO UPDATE SET status=excluded.status, interrupted=excluded.interrupted",
        params![id, record],
    ).map_err(sql_error)?;
    Ok(())
}

fn recover_interrupted(connection: &mut Connection) -> Result<(), String> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(sql_error)?;
    recover_interrupted_in(&transaction)?;
    transaction.commit().map_err(sql_error)
}

fn recover_interrupted_in(transaction: &Transaction<'_>) -> Result<(), String> {
    let sessions = {
        let mut query = transaction
            .prepare(
                "SELECT record FROM chat_sessions WHERE bucket='live' AND EXISTS (
              SELECT 1 FROM json_each(record,'$.messages')
              WHERE value->>'role'='assistant' AND value->>'status' IN ('pending','streaming'))",
            )
            .map_err(sql_error)?;
        query
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(sql_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(sql_error)?
    };
    for raw in sessions {
        let mut session = parse_snapshot(&raw)?;
        let updated_at = session["updatedAt"].clone();
        for message in session["messages"].as_array_mut().into_iter().flatten() {
            if message["role"] == "assistant"
                && matches!(message["status"].as_str(), Some("pending" | "streaming"))
            {
                message["status"] = json!("error");
                message["error"] = json!({"kind": "interrupted", "message": ""});
                let refused = message["stopReason"] == "refusal";
                if let Some(blocks) = message["blocks"].as_array_mut() {
                    if refused {
                        blocks
                            .retain(|block| block["type"] != "text" && block["type"] != "thinking");
                    }
                    for block in blocks {
                        if block["type"] == "thinking"
                            && block.get("startedAt").is_some()
                            && block.get("endedAt").is_none()
                        {
                            block["endedAt"] = updated_at.clone();
                        }
                    }
                }
            }
        }
        put_session(transaction, LIVE, &session, false)?;
    }
    Ok(())
}

fn copy_files(transaction: &Transaction<'_>, from: &str, to: &str) -> Result<(), String> {
    transaction
        .execute(
            "INSERT OR REPLACE INTO chat_files(bucket,id,mime,bytes)
         SELECT ?2,id,mime,bytes FROM chat_files WHERE bucket = ?1",
            params![from, to],
        )
        .map_err(sql_error)?;
    transaction
        .execute("DELETE FROM chat_files WHERE bucket = ?1", [from])
        .map_err(sql_error)?;
    transaction
        .execute("DELETE FROM chat_staging_lease WHERE bucket = ?1", [from])
        .map_err(sql_error)?;
    if to != LIVE {
        touch(transaction, to)?;
    }
    Ok(())
}

fn touch(connection: &Connection, bucket: &str) -> Result<(), String> {
    connection
        .execute(
            "INSERT OR REPLACE INTO chat_staging_lease(bucket,touched) VALUES (?1,unixepoch())",
            [bucket],
        )
        .map_err(sql_error)?;
    Ok(())
}

fn clear_workspace_extras(transaction: &Transaction<'_>, bucket: &str) -> Result<(), String> {
    transaction
        .execute("DELETE FROM workspace_kv WHERE bucket = ?1", [bucket])
        .map_err(sql_error)?;
    transaction
        .execute("DELETE FROM project_assets WHERE bucket = ?1", [bucket])
        .map_err(sql_error)?;
    transaction
        .execute("DELETE FROM tool_journal WHERE bucket = ?1", [bucket])
        .map_err(sql_error)?;
    Ok(())
}

fn clear(transaction: &Transaction<'_>, bucket: &str) -> Result<(), String> {
    transaction
        .execute("DELETE FROM chat_sessions WHERE bucket = ?1", [bucket])
        .map_err(sql_error)?;
    transaction
        .execute("DELETE FROM chat_files WHERE bucket = ?1", [bucket])
        .map_err(sql_error)?;
    clear_workspace_extras(transaction, bucket)?;
    transaction
        .execute("DELETE FROM chat_staging_lease WHERE bucket = ?1", [bucket])
        .map_err(sql_error)?;
    Ok(())
}

fn migrated(connection: &Connection) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM chat_meta WHERE key = 'indexeddb-v1')",
            [],
            |row| row.get(0),
        )
        .map_err(sql_error)
}

fn dispatch(connection: &mut Connection, action: StorageAction) -> Result<Value, String> {
    match action {
        StorageAction::NeedsMigration => return Ok(json!(!migrated(connection)?)),
        StorageAction::Summaries => return summaries(connection),
        StorageAction::Load { id } => {
            return Ok(load_session(connection, LIVE, &id)?.unwrap_or(Value::Null));
        }
        StorageAction::SessionSnapshot { id } => {
            let (raw, revision): (Option<String>, i64) = connection.query_row(
                "SELECT (SELECT record FROM chat_sessions WHERE bucket='live' AND id=?1),
                        COALESCE((SELECT revision FROM chat_session_revisions WHERE session_id=?1),0)",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            ).map_err(sql_error)?;
            let session = raw.as_deref().map(parse_snapshot).transpose()?;
            return Ok(json!({"session": session, "revision": revision}));
        }
        StorageAction::LookupTurn { command_id } => return lookup_turn(connection, &command_id),
        _ => {}
    }
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(sql_error)?;
    let result = match action {
        StorageAction::Save { session, batch } => {
            if let Some(batch) = batch {
                validate_bucket(&batch, "batch-")?;
                copy_files(&transaction, &batch, LIVE)?;
            }
            put_session(&transaction, LIVE, &session, false)?;
            Value::Null
        }
        StorageAction::SubmitTurn {
            command_id,
            session,
            reply_id,
            batch,
        } => submit_turn(
            &transaction,
            &command_id,
            &session,
            &reply_id,
            batch.as_deref(),
        )?,
        StorageAction::MoveFiles { from, to } => {
            validate_bucket(&from, "batch-")?;
            if to != LIVE {
                validate_bucket(&to, "stage-")?;
            }
            copy_files(&transaction, &from, &to)?;
            Value::Null
        }
        StorageAction::Clear { bucket } => {
            if !bucket.starts_with("batch-") {
                validate_bucket(&bucket, "stage-")?;
            } else {
                validate_bucket(&bucket, "batch-")?;
            }
            clear(&transaction, &bucket)?;
            Value::Null
        }
        StorageAction::AddStaging { bucket, session } => {
            validate_bucket(&bucket, "stage-")?;
            put_session(&transaction, &bucket, &session, true)?;
            touch(&transaction, &bucket)?;
            Value::Null
        }
        StorageAction::StagingTypes { bucket, types } => {
            validate_bucket(&bucket, "stage-")?;
            touch(&transaction, &bucket)?;
            let ids = {
                let mut query = transaction
                    .prepare("SELECT id FROM chat_sessions WHERE bucket = ?1")
                    .map_err(sql_error)?;
                let rows = query
                    .query_map([&bucket], |row| row.get::<_, String>(0))
                    .map_err(sql_error)?;
                rows.collect::<Result<Vec<_>, _>>().map_err(sql_error)?
            };
            for id in ids {
                let mut session = load_session(&transaction, &bucket, &id)?
                    .ok_or("Missing staged conversation")?;
                if let Some(messages) = session["messages"].as_array_mut() {
                    for message in messages
                        .iter_mut()
                        .filter(|message| message["role"] == "user")
                    {
                        if let Some(files) = message["files"].as_array_mut() {
                            for file in files {
                                let mime = file["id"]
                                    .as_str()
                                    .and_then(|id| types.get(id))
                                    .cloned()
                                    .unwrap_or_default();
                                file["mimeType"] = Value::String(mime);
                            }
                        }
                    }
                }
                put_session(&transaction, &bucket, &session, false)?;
            }
            Value::Null
        }
        StorageAction::Commit {
            bucket,
            migration,
            replace_workspace,
        } => {
            validate_bucket(&bucket, "stage-")?;
            if migration && migrated(&transaction)? {
                clear(&transaction, &bucket)?;
            } else {
                let restore_all = replace_workspace.unwrap_or(false);
                if restore_all {
                    let occupied: bool = transaction
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM chat_sessions WHERE bucket='live'
                            UNION ALL SELECT 1 FROM chat_files WHERE bucket='live'
                            UNION ALL SELECT 1 FROM workspace_kv WHERE bucket='live'
                            UNION ALL SELECT 1 FROM project_assets WHERE bucket='live'
                            UNION ALL SELECT 1 FROM tool_journal WHERE bucket='live')",
                            [],
                            |row| row.get(0),
                        )
                        .map_err(sql_error)?;
                    if occupied {
                        return Err("Restore requires a new workspace".into());
                    }
                } else {
                    transaction
                        .execute("DELETE FROM chat_sessions WHERE bucket='live'", [])
                        .map_err(sql_error)?;
                    transaction
                        .execute("DELETE FROM chat_files WHERE bucket='live'", [])
                        .map_err(sql_error)?;
                }
                transaction
                    .execute(
                        "UPDATE chat_sessions SET bucket='live' WHERE bucket=?1",
                        [&bucket],
                    )
                    .map_err(sql_error)?;
                transaction
                    .execute(
                        "UPDATE chat_files SET bucket='live' WHERE bucket=?1",
                        [&bucket],
                    )
                    .map_err(sql_error)?;
                recover_interrupted_in(&transaction)?;
                if restore_all {
                    transaction
                        .execute(
                            "UPDATE workspace_kv SET bucket='live' WHERE bucket=?1",
                            [&bucket],
                        )
                        .map_err(sql_error)?;
                    transaction
                        .execute(
                            "UPDATE project_assets SET bucket='live' WHERE bucket=?1",
                            [&bucket],
                        )
                        .map_err(sql_error)?;
                    transaction
                        .execute(
                            "UPDATE tool_journal SET bucket='live' WHERE bucket=?1",
                            [&bucket],
                        )
                        .map_err(sql_error)?;
                } else {
                    clear_workspace_extras(&transaction, &bucket)?;
                }
                transaction
                    .execute("DELETE FROM chat_staging_lease WHERE bucket=?1", [&bucket])
                    .map_err(sql_error)?;
                if migration {
                    transaction
                        .execute("INSERT INTO chat_meta(key) VALUES ('indexeddb-v1')", [])
                        .map_err(sql_error)?;
                }
            }
            summaries(&transaction)?
        }
        StorageAction::DetachProject { project_id } => {
            transaction.execute(
                "UPDATE chat_sessions SET record=json_remove(record,'$.projectId'), summary=json_remove(summary,'$.projectId')
                 WHERE bucket='live' AND json_extract(record,'$.projectId')=?1",
                [project_id],
            ).map_err(sql_error)?;
            Value::Null
        }
        StorageAction::Rename { id, title } => {
            if let Some(mut session) = load_session(&transaction, LIVE, &id)? {
                session["title"] = Value::String(title);
                put_session(&transaction, LIVE, &session, false)?;
            }
            Value::Null
        }
        StorageAction::Delete { id } => {
            transaction.execute(
                "DELETE FROM chat_files WHERE bucket = 'live'
                   AND id IN (SELECT file_id FROM chat_file_refs WHERE bucket = 'live' AND session_id = ?1)
                   AND NOT EXISTS (SELECT 1 FROM chat_file_refs
                     WHERE bucket = 'live' AND file_id = chat_files.id AND session_id <> ?1)",
                [&id],
            ).map_err(sql_error)?;
            transaction
                .execute(
                    "DELETE FROM chat_sessions WHERE bucket = 'live' AND id = ?1",
                    [&id],
                )
                .map_err(sql_error)?;
            Value::Null
        }
        StorageAction::WorkspaceKvGet { key } => {
            let value: Option<String> = transaction
                .query_row(
                    "SELECT value FROM workspace_kv WHERE bucket = 'live' AND key = ?1",
                    [&key],
                    |row| row.get(0),
                )
                .optional()
                .map_err(sql_error)?;
            match value {
                Some(raw) => {
                    let mut value = serde_json::from_str(&raw).unwrap_or(Value::String(raw));
                    if key == crate::memory_files::WORKSPACE_KEY && value.is_object() {
                        let previous = value.clone();
                        crate::memory_files::normalize_paths(&mut value);
                        if value != previous {
                            transaction.execute(
                                "UPDATE workspace_kv SET value=?1 WHERE bucket='live' AND key=?2",
                                params![value.to_string(), key],
                            ).map_err(sql_error)?;
                        }
                    }
                    value
                }
                None => Value::Null,
            }
        }
        StorageAction::WorkspaceKvSet { bucket, key, value } => {
            let target = match bucket.as_deref() {
                None | Some(LIVE) => LIVE,
                Some(stage) => {
                    validate_bucket(stage, "stage-")?;
                    touch(&transaction, stage)?;
                    stage
                }
            };
            if key.is_empty() || key.len() > 160 {
                return Err("Invalid workspace key".into());
            }
            match value {
                Some(mut val) => {
                    if key == crate::memory_files::WORKSPACE_KEY {
                        let mut snapshot = parse_snapshot(&val)?;
                        crate::memory_files::normalize_paths(&mut snapshot);
                        val = snapshot.to_string();
                    }
                    transaction
                        .execute(
                            "INSERT OR REPLACE INTO workspace_kv(bucket,key,value) VALUES (?1,?2,?3)",
                            params![target, key, val],
                        )
                        .map_err(sql_error)?;
                }
                None => {
                    transaction
                        .execute(
                            "DELETE FROM workspace_kv WHERE bucket = ?1 AND key = ?2",
                            params![target, key],
                        )
                        .map_err(sql_error)?;
                }
            }
            Value::Null
        }
        StorageAction::ProjectAssetList { project_id } => {
            let mut stmt = match project_id.as_deref() {
                Some(_) => transaction
                    .prepare(
                        "SELECT meta FROM project_assets WHERE bucket='live' AND project_id=?1",
                    )
                    .map_err(sql_error)?,
                None => transaction
                    .prepare("SELECT meta FROM project_assets WHERE bucket='live'")
                    .map_err(sql_error)?,
            };
            let rows = match project_id.as_deref() {
                Some(pid) => stmt
                    .query_map([pid], |row| row.get::<_, String>(0))
                    .map_err(sql_error)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(sql_error)?,
                None => stmt
                    .query_map([], |row| row.get::<_, String>(0))
                    .map_err(sql_error)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(sql_error)?,
            };
            let items = rows
                .into_iter()
                .map(|raw| serde_json::from_str(&raw).map_err(|e| e.to_string()))
                .collect::<Result<Vec<Value>, String>>()?;
            Value::Array(items)
        }
        StorageAction::ProjectAssetDelete { id } => {
            transaction
                .execute(
                    "DELETE FROM project_assets WHERE bucket = 'live' AND id = ?1",
                    [&id],
                )
                .map_err(sql_error)?;
            Value::Null
        }
        StorageAction::ToolJournal {
            op,
            command_id,
            owner,
            expires_at,
            now,
            snapshot,
        } => dispatch_tool_journal(
            &transaction,
            &op,
            command_id.as_deref(),
            owner.as_deref(),
            expires_at,
            now,
            snapshot.as_deref(),
        )?,
        StorageAction::Diagnostics => collect_diagnostics(&transaction)?,
        StorageAction::NeedsMigration
        | StorageAction::Summaries
        | StorageAction::Load { .. }
        | StorageAction::SessionSnapshot { .. }
        | StorageAction::LookupTurn { .. } => {
            unreachable!()
        }
    };
    transaction.commit().map_err(sql_error)?;
    Ok(result)
}

fn lookup_turn(connection: &Connection, command_id: &str) -> Result<Value, String> {
    let existing = connection
        .query_row(
            "SELECT session_id,reply_id,revision FROM chat_send_commands WHERE command_id=?1",
            [command_id],
            |row| {
                Ok(json!({
                    "sessionId": row.get::<_, String>(0)?,
                    "replyId": row.get::<_, String>(1)?,
                    "revision": row.get::<_, i64>(2)?,
                    "created": false,
                }))
            },
        )
        .optional()
        .map_err(sql_error)?;
    Ok(existing.unwrap_or(Value::Null))
}

fn submit_turn(
    transaction: &Transaction<'_>,
    command_id: &str,
    session: &Value,
    reply_id: &str,
    batch: Option<&str>,
) -> Result<Value, String> {
    if command_id.trim().is_empty() || command_id.len() > 128 {
        return Err("Invalid send command ID".into());
    }
    let existing = lookup_turn(transaction, command_id)?;
    if let Some(batch) = batch {
        validate_bucket(batch, "batch-")?;
        if !existing.is_null() {
            clear(transaction, batch)?;
        } else {
            copy_files(transaction, batch, LIVE)?;
        }
    }
    if !existing.is_null() {
        return Ok(existing);
    }
    let session_id = session["id"].as_str().ok_or("Missing session ID")?;
    let messages = session["messages"]
        .as_array()
        .ok_or("Missing send command messages")?;
    let reply = messages
        .iter()
        .find(|message| message["role"] == "assistant" && message["id"] == reply_id)
        .ok_or("Missing reply for send command")?;
    if reply["status"] != "pending"
        || !messages
            .iter()
            .any(|message| message["role"] == "user" && message["id"] == reply["parentId"])
    {
        return Err("Send command requires a pending reply to a user message".into());
    }
    if let Some(original) = load_session(transaction, LIVE, session_id)? {
        let incoming_ids: BTreeSet<_> = messages
            .iter()
            .filter_map(|message| message["id"].as_str())
            .collect();
        if original["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|message| {
                message["id"]
                    .as_str()
                    .is_some_and(|id| !incoming_ids.contains(id))
                    || (message["role"] == "assistant"
                        && matches!(message["status"].as_str(), Some("pending" | "streaming")))
            })
        {
            return Err("Session changed before the send command was accepted".into());
        }
    }
    put_session(transaction, LIVE, session, false)?;
    let revision: i64 = transaction
        .query_row(
            "SELECT revision FROM chat_session_revisions WHERE session_id=?1",
            [session_id],
            |row| row.get(0),
        )
        .map_err(sql_error)?;
    transaction.execute(
        "INSERT INTO chat_send_commands(command_id,session_id,reply_id,revision) VALUES (?1,?2,?3,?4)",
        params![command_id, session_id, reply_id, revision],
    ).map_err(sql_error)?;
    Ok(json!({"sessionId": session_id, "replyId": reply_id, "revision": revision, "created": true}))
}

fn current_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn parse_snapshot(raw: &str) -> Result<Value, String> {
    if raw.trim().is_empty() {
        Ok(Value::Null)
    } else {
        serde_json::from_str(raw).map_err(|error| error.to_string())
    }
}

fn dispatch_tool_journal(
    transaction: &Transaction<'_>,
    op: &str,
    command_id: Option<&str>,
    owner: Option<&str>,
    expires_at: Option<i64>,
    now: Option<i64>,
    snapshot: Option<&str>,
) -> Result<Value, String> {
    let now_ms = now.unwrap_or_else(current_millis);
    match op {
        "list" => {
            let mut stmt = transaction
                .prepare("SELECT command_id, owner, expires_at, snapshot FROM tool_journal WHERE bucket='live'")
                .map_err(sql_error)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                })
                .map_err(sql_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(sql_error)?;
            let items = rows
                .into_iter()
                .map(|(cid, row_owner, exp, snap)| {
                    Ok(json!({
                        "commandId": cid,
                        "owner": row_owner,
                        "expiresAt": exp,
                        "snapshot": parse_snapshot(&snap)?,
                    }))
                })
                .collect::<Result<Vec<Value>, String>>()?;
            Ok(Value::Array(items))
        }
        "get" => {
            let cid = command_id.ok_or("Missing tool task commandId")?;
            let row: Option<String> = transaction
                .query_row(
                    "SELECT snapshot FROM tool_journal WHERE bucket='live' AND command_id=?1",
                    [cid],
                    |row| row.get(0),
                )
                .optional()
                .map_err(sql_error)?;
            match row {
                Some(raw) => parse_snapshot(&raw),
                None => Ok(Value::Null),
            }
        }
        "claim" => {
            let cid = command_id.ok_or("Missing tool task commandId")?;
            let claimant = owner.ok_or("Missing tool task owner")?;
            let exp = expires_at.ok_or("Missing tool task expiresAt")?;
            let existing: Option<(Option<String>, i64, String)> = transaction
                .query_row(
                    "SELECT owner, expires_at, snapshot FROM tool_journal WHERE bucket='live' AND command_id=?1",
                    [cid],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()
                .map_err(sql_error)?;
            if let Some((Some(current_owner), current_exp, raw_snap)) = existing {
                if current_owner != claimant && current_exp > now_ms {
                    return Ok(json!({
                        "acquired": false,
                        "snapshot": parse_snapshot(&raw_snap)?,
                    }));
                }
                transaction
                    .execute(
                        "UPDATE tool_journal SET owner=?2, expires_at=?3 WHERE bucket='live' AND command_id=?1",
                        params![cid, claimant, exp],
                    )
                    .map_err(sql_error)?;
                return Ok(json!({
                    "acquired": true,
                    "snapshot": parse_snapshot(&raw_snap)?,
                }));
            }
            transaction
                .execute(
                    "INSERT INTO tool_journal(bucket,command_id,owner,expires_at,snapshot)
                     VALUES ('live',?1,?2,?3,'')
                     ON CONFLICT(bucket,command_id) DO UPDATE SET owner=?2, expires_at=?3",
                    params![cid, claimant, exp],
                )
                .map_err(sql_error)?;
            let raw_snap: String = transaction
                .query_row(
                    "SELECT snapshot FROM tool_journal WHERE bucket='live' AND command_id=?1",
                    [cid],
                    |row| row.get(0),
                )
                .map_err(sql_error)?;
            Ok(json!({
                "acquired": true,
                "snapshot": parse_snapshot(&raw_snap)?,
            }))
        }
        "renew" => {
            let cid = command_id.ok_or("Missing tool task commandId")?;
            let claimant = owner.ok_or("Missing tool task owner")?;
            let exp = expires_at.ok_or("Missing tool task expiresAt")?;
            let changed = transaction
                .execute(
                    "UPDATE tool_journal SET expires_at=?3 WHERE bucket='live' AND command_id=?1 AND owner=?2",
                    params![cid, claimant, exp],
                )
                .map_err(sql_error)?;
            if changed == 0 {
                return Err("Tool task lease is no longer owned by this runner".into());
            }
            Ok(Value::Null)
        }
        "write" => {
            let cid = command_id.ok_or("Missing tool task commandId")?;
            let claimant = owner.ok_or("Missing tool task owner")?;
            let snap = snapshot.ok_or("Missing tool task snapshot")?;
            let changed = transaction
                .execute(
                    "UPDATE tool_journal SET snapshot=?3 WHERE bucket='live' AND command_id=?1 AND owner=?2 AND expires_at>?4",
                    params![cid, claimant, snap, now_ms],
                )
                .map_err(sql_error)?;
            if changed == 0 {
                return Err("Tool task lease is no longer owned by this runner".into());
            }
            Ok(Value::Null)
        }
        "release" => {
            let cid = command_id.ok_or("Missing tool task commandId")?;
            let claimant = owner.ok_or("Missing tool task owner")?;
            transaction
                .execute(
                    "UPDATE tool_journal SET owner=NULL, expires_at=0 WHERE bucket='live' AND command_id=?1 AND owner=?2",
                    params![cid, claimant],
                )
                .map_err(sql_error)?;
            Ok(Value::Null)
        }
        "stage" => {
            let cid = command_id.ok_or("Missing tool task commandId")?;
            let stage_bucket = owner.ok_or("Missing staging bucket")?;
            validate_bucket(stage_bucket, "stage-")?;
            let snap = snapshot.ok_or("Missing tool task snapshot")?;
            touch(transaction, stage_bucket)?;
            transaction
                .execute(
                    "INSERT OR REPLACE INTO tool_journal(bucket,command_id,owner,expires_at,snapshot)
                     VALUES (?1,?2,NULL,0,?3)",
                    params![stage_bucket, cid, snap],
                )
                .map_err(sql_error)?;
            Ok(Value::Null)
        }
        _ => Err("Unsupported tool journal operation".into()),
    }
}

fn collect_diagnostics(transaction: &Transaction<'_>) -> Result<Value, String> {
    let count = |table: &str| -> Result<i64, String> {
        let sql = format!("SELECT COUNT(*) FROM {table} WHERE bucket='live'");
        transaction
            .query_row(&sql, [], |row| row.get(0))
            .map_err(sql_error)
    };
    Ok(json!({
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "appVersion": env!("CARGO_PKG_VERSION"),
        "storageEngine": "sqlite-wal",
        "migratedFromIndexedDb": migrated(transaction)?,
        "counts": {
            "sessions": count("chat_sessions")?,
            "chatFiles": count("chat_files")?,
            "projectAssets": count("project_assets")?,
            "workspaceKvKeys": count("workspace_kv")?,
            "toolJournalEntries": count("tool_journal")?,
        }
    }))
}

fn decode_binary_frame<H: serde::de::DeserializeOwned>(
    request: &Request<'_>,
    label: &str,
) -> Result<(H, Vec<u8>), String> {
    crate::model_http::decode_frame_with_limit(request.body(), label, 131_072, 128 * 1024 * 1024)
}

#[tauri::command]
pub async fn chat_storage_query<R: Runtime>(
    app: AppHandle<R>,
    storage: State<'_, ChatStorage>,
    action: StorageAction,
    workspace: Option<String>,
) -> Result<Value, String> {
    if workspace.is_none()
        && matches!(
            action,
            StorageAction::Commit {
                replace_workspace: Some(true),
                ..
            }
        )
    {
        return Err("Restore requires a separate workspace".into());
    }
    let memory_action = match &action {
        StorageAction::WorkspaceKvSet { key, bucket, .. } => {
            key == crate::memory_files::WORKSPACE_KEY
                && matches!(bucket.as_deref(), None | Some(LIVE))
        }
        StorageAction::WorkspaceKvGet { key } => key == crate::memory_files::WORKSPACE_KEY,
        StorageAction::Commit {
            replace_workspace: Some(true),
            ..
        } => true,
        _ => false,
    };
    let memory_directory = if memory_action {
        workspace_filename(workspace.as_deref())?;
        let dir = crate::app_data::local_data(&app)?;
        Some(
            dir.join("workspace-originals")
                .join(workspace.as_deref().unwrap_or(LIVE)),
        )
    } else {
        None
    };
    let emitter = app.clone();
    let event_workspace = workspace.clone();
    with_store(app, storage, workspace, move |connection| {
        let sequence = if matches!(
            action,
            StorageAction::Save { .. } | StorageAction::SubmitTurn { .. }
            | StorageAction::Commit { .. } | StorageAction::Rename { .. }
            | StorageAction::DetachProject { .. } | StorageAction::Delete { .. }
        ) {
            Some(connection.query_row(
                "SELECT COALESCE(MAX(sequence),0) FROM chat_session_revisions",
                [],
                |row| row.get::<_, i64>(0),
            ).map_err(sql_error)?)
        } else {
            None
        };
        let result = dispatch(connection, action)?;
        if let Some(directory) = memory_directory {
            let sync = || -> Result<(), String> {
                let raw: Option<String> = connection.query_row(
                    "SELECT value FROM workspace_kv WHERE bucket='live' AND key=?1",
                    [crate::memory_files::WORKSPACE_KEY],
                    |row| row.get(0),
                ).optional().map_err(sql_error)?;
                let snapshot = raw.as_deref().map(parse_snapshot).transpose()?.unwrap_or(Value::Null);
                crate::memory_files::sync_memory_originals(&directory, &snapshot)
            };
            if let Err(error) = sync() {
                // The SQLite snapshot was committed. Its next read or write retries the originals.
                eprintln!("Could not synchronize confirmed memory originals: {error}");
            }
        }
        let publish = || -> Result<(), String> {
            let Some(sequence) = sequence else { return Ok(()) };
            let mut query = connection.prepare(
                "SELECT session_id,revision FROM chat_session_revisions WHERE sequence>?1 ORDER BY sequence",
            ).map_err(sql_error)?;
            let revisions = query.query_map([sequence], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            }).map_err(sql_error)?;
            for changed in revisions {
                let (session_id, revision) = changed.map_err(sql_error)?;
                let _ = emitter.emit("chat-session-revised", json!({
                    "workspace": event_workspace, "sessionId": session_id, "revision": revision,
                }));
            }
            Ok(())
        };
        // A lost notification is recoverable from the snapshot and must not turn a committed write into an error.
        let _ = publish();
        Ok(result)
    })
    .await
}

#[tauri::command]
pub async fn chat_storage_write_file<R: Runtime>(
    app: AppHandle<R>,
    storage: State<'_, ChatStorage>,
    request: Request<'_>,
) -> Result<(), String> {
    let (file, bytes): (FileFrame, Vec<u8>) = decode_binary_frame(&request, "chat file storage")?;
    if file.bucket.starts_with("stage-") {
        validate_bucket(&file.bucket, "stage-")?;
    } else {
        validate_bucket(&file.bucket, "batch-")?;
    }
    if file.id.is_empty() || file.mime.len() > 1000 {
        return Err("Invalid chat attachment metadata".into());
    }
    with_store(app, storage, file.workspace, move |connection| {
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql_error)?;
        touch(&transaction, &file.bucket)?;
        transaction
            .execute(
                "INSERT OR REPLACE INTO chat_files(bucket,id,mime,bytes) VALUES (?1,?2,?3,?4)",
                params![file.bucket, file.id, file.mime, bytes],
            )
            .map_err(sql_error)?;
        transaction.commit().map_err(sql_error)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn chat_storage_read_file<R: Runtime>(
    app: AppHandle<R>,
    storage: State<'_, ChatStorage>,
    id: String,
    workspace: Option<String>,
) -> Result<Response, String> {
    with_store(app, storage, workspace, move |connection| {
        let row: Option<(String, Vec<u8>)> = connection
            .query_row(
                "SELECT mime, bytes FROM chat_files WHERE bucket='live' AND id=?1",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(sql_error)?;
        let frame = row.map_or_else(Vec::new, |(mime, bytes)| {
            let mut frame = Vec::with_capacity(4 + mime.len() + bytes.len());
            frame.extend_from_slice(&(mime.len() as u32).to_le_bytes());
            frame.extend_from_slice(mime.as_bytes());
            frame.extend_from_slice(&bytes);
            frame
        });
        Ok(Response::new(frame))
    })
    .await
}

#[tauri::command]
pub async fn chat_storage_put_asset<R: Runtime>(
    app: AppHandle<R>,
    storage: State<'_, ChatStorage>,
    request: Request<'_>,
) -> Result<(), String> {
    let (asset, bytes): (AssetFrame, Vec<u8>) = decode_binary_frame(&request, "project asset")?;
    if asset.bucket != LIVE {
        validate_bucket(&asset.bucket, "stage-")?;
    }
    if asset.id.is_empty() || asset.id.len() > 160 || asset.project_id.is_empty() {
        return Err("Invalid project asset metadata".into());
    }
    with_store(app, storage, asset.workspace, move |connection| {
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql_error)?;
        if asset.bucket != LIVE {
            touch(&transaction, &asset.bucket)?;
        }
        transaction
            .execute(
                "INSERT OR REPLACE INTO project_assets(bucket,id,project_id,session_id,meta,bytes)
                 VALUES (?1,?2,?3,?4,?5,?6)",
                params![
                    asset.bucket,
                    asset.id,
                    asset.project_id,
                    asset.session_id,
                    asset.meta,
                    bytes
                ],
            )
            .map_err(sql_error)?;
        transaction.commit().map_err(sql_error)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn chat_storage_read_asset<R: Runtime>(
    app: AppHandle<R>,
    storage: State<'_, ChatStorage>,
    id: String,
    workspace: Option<String>,
    framed: Option<bool>,
) -> Result<Response, String> {
    with_store(app, storage, workspace, move |connection| {
        let bytes: Option<Vec<u8>> = connection
            .query_row(
                "SELECT bytes FROM project_assets WHERE bucket='live' AND id=?1",
                [&id],
                |row| row.get(0),
            )
            .optional()
            .map_err(sql_error)?;
        let body = match (bytes, framed) {
            (Some(mut data), Some(true)) => {
                data.push(1);
                data
            }
            (bytes, _) => bytes.unwrap_or_default(),
        };
        Ok(Response::new(body))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn send_turn_commits_once_and_recovers_the_last_checkpoint() {
        let dir = std::env::temp_dir().join(format!(
            "professor-chat-send-{}-{}",
            std::process::id(),
            current_millis()
        ));
        let path = dir.join("work.sqlite3");
        let mut connection = connect(&path).unwrap();
        let session = json!({
            "id": "session-a", "title": "", "createdAt": 1, "updatedAt": 2,
            "messages": [
                {"role":"user","id":"question-a","files":[{"id":"image-a"}]},
                {"role":"assistant","id":"reply-a","parentId":"question-a","status":"pending","blocks":[]}
            ]
        });
        let submit = |reply_id: &str| StorageAction::SubmitTurn {
            command_id: "send-a".to_owned(),
            session: session.clone(),
            reply_id: reply_id.to_owned(),
            batch: Some("batch-a".to_owned()),
        };
        connection
            .execute(
                "INSERT INTO chat_files VALUES ('batch-a','image-a','image/png',x'010203')",
                [],
            )
            .unwrap();
        assert!(dispatch(&mut connection, submit("missing")).is_err());
        assert!(lookup_turn(&connection, "send-a").unwrap().is_null());
        assert!(
            load_session(&connection, LIVE, "session-a")
                .unwrap()
                .is_none()
        );
        let first = dispatch(&mut connection, submit("reply-a")).unwrap();
        assert_eq!(
            first,
            json!({"sessionId":"session-a","replyId":"reply-a","created":true,"revision":1})
        );
        assert_eq!(
            dispatch(&mut connection, submit("missing")).unwrap(),
            json!({"sessionId":"session-a","replyId":"reply-a","created":false,"revision":1})
        );
        let count: i64 = connection.query_row(
            "SELECT COUNT(*) FROM chat_files WHERE bucket='live' AND id='image-a' AND bytes=x'010203'",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(count, 1);
        let status =
            |connection: &Connection| {
                connection.query_row(
            "SELECT status,interrupted FROM chat_generation_tasks WHERE reply_id='reply-a'",
            [], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)?)),
        ).unwrap()
            };
        assert_eq!(status(&connection), ("pending".to_owned(), 0));
        let mut checkpoint = session.clone();
        checkpoint["messages"][1]["status"] = json!("streaming");
        checkpoint["messages"][1]["blocks"] = json!([{"type":"text","text":"checkpoint"}]);
        dispatch(
            &mut connection,
            StorageAction::Save {
                session: checkpoint,
                batch: None,
            },
        )
        .unwrap();
        let snapshot = |connection: &mut Connection| {
            dispatch(
                connection,
                StorageAction::SessionSnapshot {
                    id: "session-a".to_owned(),
                },
            )
            .unwrap()
        };
        assert_eq!(snapshot(&mut connection)["revision"], 2);
        assert_eq!(status(&connection), ("streaming".to_owned(), 0));
        drop(connection);
        let mut connection = connect(&path).unwrap();
        recover_interrupted(&mut connection).unwrap();
        let restored = snapshot(&mut connection);
        assert_eq!(restored["revision"], 3);
        assert_eq!(
            restored["session"]["messages"][1]["blocks"][0]["text"],
            "checkpoint"
        );
        assert_eq!(
            restored["session"]["messages"][1]["error"]["kind"],
            "interrupted"
        );
        assert_eq!(status(&connection), ("error".to_owned(), 1));
        assert_eq!(
            dispatch(&mut connection, submit("reply-a")).unwrap()["created"],
            false
        );
        drop(connection);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn restored_copy_and_deleted_project_preserve_conversations() {
        let dir = std::env::temp_dir().join(format!(
            "professor-chat-copy-{}-{}",
            std::process::id(),
            current_millis()
        ));
        assert!(workspace_filename(Some("../live")).is_err());
        let original_path = dir.join(workspace_filename(None).unwrap());
        let copy_path = dir.join(workspace_filename(Some("copy-test")).unwrap());
        let mut original = connect(&original_path).unwrap();
        let mut copy = connect(&copy_path).unwrap();
        let session = json!({
            "id": "shared-id", "title": "original", "projectId": "P",
            "createdAt": 1, "updatedAt": 2, "messages": []
        });
        dispatch(
            &mut original,
            StorageAction::Save {
                session: session.clone(),
                batch: None,
            },
        )
        .unwrap();
        let mut imported = session;
        imported["title"] = json!("copy");
        let stage = "stage-test".to_owned();
        dispatch(
            &mut copy,
            StorageAction::AddStaging {
                bucket: stage.clone(),
                session: imported,
            },
        )
        .unwrap();
        let commit = || StorageAction::Commit {
            bucket: stage.clone(),
            migration: false,
            replace_workspace: Some(true),
        };
        assert!(dispatch(&mut original, commit()).is_err());
        dispatch(&mut copy, commit()).unwrap();
        drop(copy);
        let mut copy = connect(&copy_path).unwrap();
        dispatch(
            &mut copy,
            StorageAction::DetachProject {
                project_id: "P".to_owned(),
            },
        )
        .unwrap();
        let restored = load_session(&copy, LIVE, "shared-id").unwrap().unwrap();
        assert_eq!(restored["title"], "copy");
        assert!(restored.get("projectId").is_none());
        assert!(summaries(&copy).unwrap()[0].get("projectId").is_none());
        let original_session = load_session(&original, LIVE, "shared-id").unwrap().unwrap();
        assert_eq!(original_session["title"], "original");
        assert_eq!(original_session["projectId"], "P");
        drop((copy, original));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
