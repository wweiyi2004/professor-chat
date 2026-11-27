#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, ipc::Channel};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryRow {
    id: String,
    parent_id: Option<String>,
    role: String,
    body: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeedInput {
    fixture_id: String,
    rows: Vec<HistoryRow>,
}

fn save_and_query(database: &Path, input: SeedInput) -> rusqlite::Result<Vec<HistoryRow>> {
    let mut connection = Connection::open(database)?;
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS history (
            fixture_id TEXT NOT NULL,
            position INTEGER NOT NULL,
            id TEXT NOT NULL,
            parent_id TEXT,
            role TEXT NOT NULL,
            body TEXT NOT NULL,
            PRIMARY KEY(fixture_id, position)
        )",
    )?;
    let transaction = connection.transaction()?;
    transaction.execute(
        "DELETE FROM history WHERE fixture_id = ?1",
        [&input.fixture_id],
    )?;
    {
        let mut insert = transaction.prepare(
            "INSERT INTO history(fixture_id, position, id, parent_id, role, body)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        )?;
        for (position, row) in (0_i64..).zip(&input.rows) {
            insert.execute(params![
                input.fixture_id,
                position,
                row.id,
                row.parent_id,
                row.role,
                row.body
            ])?;
        }
    }
    transaction.commit()?;
    let mut query = connection.prepare(
        "SELECT id, parent_id, role, body FROM history WHERE fixture_id = ?1 ORDER BY position",
    )?;
    query
        .query_map([&input.fixture_id], |row| {
            Ok(HistoryRow {
                id: row.get(0)?,
                parent_id: row.get(1)?,
                role: row.get(2)?,
                body: row.get(3)?,
            })
        })?
        .collect()
}

#[tauri::command]
async fn seed_and_read(app: AppHandle, input: SeedInput) -> Result<Vec<HistoryRow>, String> {
    let directory = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        save_and_query(&directory.join("benchmark.sqlite3"), input)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReplayInput {
    interval_ms: u64,
    frames: Vec<String>,
}

#[derive(Serialize)]
struct ReplayFrame {
    seq: usize,
    wire: String,
}

#[tauri::command]
fn start_replay(input: ReplayInput, on_frame: Channel<ReplayFrame>) -> Result<(), String> {
    if input.interval_ms != 50 || input.frames.len() > 77 {
        return Err("Invalid benchmark replay".into());
    }
    std::thread::spawn(move || {
        let interval = Duration::from_millis(input.interval_ms);
        let mut deadline = Instant::now();
        for (seq, wire) in input.frames.into_iter().enumerate() {
            deadline += interval;
            std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
            if on_frame.send(ReplayFrame { seq, wire }).is_err() {
                break;
            }
        }
    });
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Professor Chat Benchmark Tauri")
                .inner_size(960.0, 740.0)
                .initialization_script(include_str!("../bridge.js"))
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![seed_and_read, start_replay])
        .run(tauri::generate_context!())
        .expect("could not start Professor Chat benchmark");
}
