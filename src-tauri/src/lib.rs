#[cfg(target_os = "android")]
mod android_file_save;
mod android_platform;
mod app_data;
mod billing;
mod chat_storage;
mod chatgpt;
mod generation_replay;
mod memory_files;
mod model_http;
mod updates;
mod updates_assets;
#[cfg(target_os = "windows")]
mod window_tasks;
#[cfg(target_os = "windows")]
mod windows_platform;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Prepare the verified offline asset pointer before the system WebView
    // can request its first HTML document, on either supported platform.
    let updates = std::sync::Arc::new(updates::Updates::default());
    let mut context = tauri::generate_context!();
    updates_assets::wrap(&mut context, updates.clone());
    let windows: Vec<_> = context
        .config()
        .app
        .windows
        .iter()
        .filter(|w| w.create)
        .cloned()
        .collect();
    for window in &mut context.config_mut().app.windows {
        window.create = false;
    }
    let builder = tauri::Builder::default()
        .manage(updates.clone())
        .manage(model_http::ModelHttp::new().expect("could not initialize model HTTP client"))
        .manage(chat_storage::ChatStorage::default())
        .manage(chatgpt::LoginState::default())
        .manage(generation_replay::GenerationReplay::default())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init());

    #[cfg(target_os = "android")]
    let builder = builder.plugin(android_platform::init());

    #[cfg(target_os = "windows")]
    let builder = builder.manage(windows_platform::WindowsChatShutdown::default());

    builder
        .setup(move |app| {
            updates::initialize(app.handle(), &updates);
            for config in &windows {
                let window = tauri::WebviewWindowBuilder::from_config(app.handle(), config)?
                    .on_web_resource_request(|_, response| {
                        response.headers_mut().insert(
                            tauri::http::header::CACHE_CONTROL,
                            tauri::http::HeaderValue::from_static("no-store"),
                        );
                    })
                    .build()?;
                #[cfg(target_os = "windows")]
                if window.label() == "main" {
                    let handle = app.handle().clone();
                    windows_platform::attach_shutdown(&window, move || {
                        let handle = handle.clone();
                        async move { windows_platform::wait_for_chat_shutdown(&handle).await }
                    });
                }
                #[cfg(not(target_os = "windows"))]
                let _ = window;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            updates::update_status,
            updates::update_check,
            updates::update_apply,
            updates::update_ready,
            updates::update_rollback,
            chat_storage::chat_storage_query,
            chat_storage::chat_storage_write_file,
            chat_storage::chat_storage_read_file,
            chat_storage::chat_storage_put_asset,
            chat_storage::chat_storage_read_asset,
            generation_replay::generation_replay_open,
            generation_replay::generation_replay_list,
            generation_replay::generation_replay_attach,
            generation_replay::generation_replay_read,
            generation_replay::generation_replay_cancel,
            generation_replay::generation_replay_acknowledge,
            model_http::model_credential_status,
            model_http::model_credential_import,
            model_http::model_credential_verify,
            model_http::model_profile_store_key,
            model_http::model_profile_forget,
            model_http::model_profile_probe,
            model_http::model_profile_copy_key,
            model_http::model_profile_identities,
            model_http::model_profile_matching_ids,
            model_http::opencode_editor,
            billing::billing_attach_opendesign,
            billing::provider_billing,
            chatgpt::chatgpt_login,
            chatgpt::chatgpt_cancel_login,
            chatgpt::chatgpt_models,
            chatgpt::chatgpt_logout,
            model_http::model_credential_copy_legacy,
            model_http::model_http_open,
            model_http::model_http_send,
            model_http::model_http_read,
            model_http::model_http_close,
            model_http::tool_http_open,
            model_http::tool_http_run,
            model_http::tool_http_close,
            android_platform::android_credential_has,
            android_platform::android_credential_set,
            android_platform::android_credential_delete,
            android_platform::android_credential_list_ids,
            android_platform::android_generation_start,
            android_platform::android_generation_update,
            android_platform::android_generation_finish,
            android_platform::android_generation_list_active,
            android_platform::android_generation_consume_actions,
            android_platform::android_notification_take_route,
            android_platform::android_notification_permission_status,
            android_platform::android_notification_request_permission,
            android_platform::android_share_consume_pending,
            android_platform::android_share_read_file_base64,
            android_platform::android_share_delete_file,
            android_platform::android_window_insets_get,
            android_platform::android_font_install,
            android_platform::android_font_list,
            android_platform::android_font_remove,
            android_platform::android_font_read_base64,
            #[cfg(target_os = "android")]
            android_file_save::android_save_begin,
            #[cfg(target_os = "android")]
            android_file_save::android_save_append,
            #[cfg(target_os = "android")]
            android_file_save::android_save_finish,
            #[cfg(target_os = "android")]
            android_file_save::android_save_cancel,
            #[cfg(target_os = "windows")]
            window_tasks::windows_task_list,
            #[cfg(target_os = "windows")]
            window_tasks::windows_task_apply,
            #[cfg(target_os = "windows")]
            windows_platform::windows_credential_has,
            #[cfg(target_os = "windows")]
            windows_platform::windows_credential_set,
            #[cfg(target_os = "windows")]
            windows_platform::windows_credential_delete,
            #[cfg(target_os = "windows")]
            windows_platform::windows_save_file,
            #[cfg(target_os = "windows")]
            windows_platform::windows_font_install,
            #[cfg(target_os = "windows")]
            windows_platform::windows_font_list,
            #[cfg(target_os = "windows")]
            windows_platform::windows_font_remove,
            #[cfg(target_os = "windows")]
            windows_platform::windows_font_read,
            #[cfg(target_os = "windows")]
            windows_platform::windows_chat_ready,
            #[cfg(target_os = "windows")]
            windows_platform::windows_chat_shutdown_done,
        ])
        .run(context)
        .expect("could not start Professor Chat");
}
