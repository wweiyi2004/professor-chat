# M1-A Android 平台接入交接

会话 `pc-m0a-8f4b21`。本阶段在已选定的 Tauri 2 / Rust 宿主上完成 Android 原生平台能力封装（系统凭据、前台服务 `dataSync` 与通知回跳/停止、Activity 重建恢复、系统分享接入、软键盘布局适配与字体系缓存管理），并提供 Rust 内部接口、`#[tauri::command]` 与 TypeScript 包装层供共享核心与界面层接入。

## 已实现

### 1. 清单、备份排除与原生 Kotlin 模块（`src-tauri/gen/android/app/src/main`）

- [AndroidManifest.xml](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/AndroidManifest.xml)
  - 声明权限 `FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_DATA_SYNC`、`POST_NOTIFICATIONS`。
  - 通过 `android:fullBackupContent="@xml/backup_rules"` 与 `android:dataExtractionRules="@xml/data_extraction_rules"`（见 [backup_rules.xml](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/res/xml/backup_rules.xml)、[data_extraction_rules.xml](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/res/xml/data_extraction_rules.xml)）将密文凭据库 `professor_chat_credentials.xml` 与临时分享目录 `shared_imports` 排除出 Android 自动备份与设备迁移。
  - `.MainActivity` 配置 `android:windowSoftInputMode="adjustResize"`，保留 `launchMode="singleTask"`，并增加 `ACTION_SEND` 与 `ACTION_SEND_MULTIPLE`（文本、图片、PDF 及常见文档 `*/*`）分享入口。
  - 注册 `<service android:name=".GenerationForegroundService" android:exported="false" android:foregroundServiceType="dataSync" />`。
- [strings.xml](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/res/values/strings.xml) 与 [strings.xml](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/res/values-zh/strings.xml)：定义进行中通知渠道、完成通知渠道及通知「停止生成 / Stop」操作文案。
- Kotlin 模块（`src-tauri/gen/android/app/src/main/java/app/professorchat/client/`）：
  - [PlatformTypes.kt](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/java/app/professorchat/client/PlatformTypes.kt)：定义带 `@InvokeArg` 保留规则的 DTO（`GenerationTaskInfo`、`GenerationControlAction`、`NotificationRoute`、`SharedPayload`、`SharedFileItem`、`SharedFileData`、`WindowInsetsSnapshot`、`InstalledFont`、`FontBinaryData`、`NotificationPermissionStatus`、`PlatformEventEnvelope`）与 `PlatformValidation` 参数校验。
  - [CredentialVault.kt](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/java/app/professorchat/client/CredentialVault.kt)：基于 `AndroidKeyStore` AES-256-GCM 密钥（系统随机 IV）加密存储按 `serviceId` 隔离的凭据，写入 `MODE_PRIVATE` SharedPreferences（`professor_chat_credentials`）。
  - [GenerationForegroundService.kt](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/java/app/professorchat/client/GenerationForegroundService.kt)：维护 `FOREGROUND_SERVICE_TYPE_DATA_SYNC` 前台服务；进行中通知提供 `PendingIntent` 返回目标 `(sessionId, replyId)` 及直接触发停止的「Stop / 停止生成」动作（`ACTION_STOP_FROM_NOTIFICATION`）；处理 Android `onTimeout(startId)` / `onTimeout(startId, fgsType)` 与 `onTaskRemoved`，记录控制事件并弹出可回到目标会话的中断通知；后台完成或异常结束时发出带 `sessionId` + `replyId` 路由的完成通知。
  - [AndroidPlatformState.kt](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/java/app/professorchat/client/AndroidPlatformState.kt)：进程级单例保存活跃生成任务、`PendingIntent` 会话路由、控制动作队列（`stop` / `timeout` / `task_removed`）、分享草稿队列（带 `CompletableFuture` 等待正在复制的 `content://` 附件）、前台可见计数与 `WindowInsetsSnapshot`，并通过 Tauri `Channel` 实时推送事件。
  - [ShareIntake.kt](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/java/app/professorchat/client/ShareIntake.kt)：解析冷/热启动的 `ACTION_SEND` / `ACTION_SEND_MULTIPLE`，提取主题、正文、URL 与去重后的 `content://` 附件并复制到私有 `filesDir/shared_imports/`（单文件上限 128 MiB、单次最多 20 个文件、计算 SHA-256）；读取和清理接口强制限制在规范路径 `shared_imports` 内部，防止路径穿越。
  - [FontCacheManager.kt](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/java/app/professorchat/client/FontCacheManager.kt)：支持 HTTPS（及本地回环 HTTP 测试地址）流式下载字体到 `.staging`，校验大小上限、字体魔数头（TTF/OTF/TTC/WOFF/WOFF2）与期望 SHA-256 后原子落盘到 `filesDir/fonts/<fontId>/<version>/`；下载中断或校验失败时清理临时文件并保留原有可用版本。
  - [AndroidPlatformPlugin.kt](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/java/app/professorchat/client/AndroidPlatformPlugin.kt)：`@TauriPlugin` 暴露原生指令给 Rust，声明 `POST_NOTIFICATIONS` 动态权限别名 `postNotifications`，并将下载与文件 I/O 调度到后台 `ioExecutor` 线程执行。
  - [MainActivity.kt](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/src/main/java/app/professorchat/client/MainActivity.kt)：启用 `enableEdgeToEdge()`；仅在 `savedInstanceState == null` 的冷启动和 `onNewIntent` 时捕获外部 Intent（避免系统重建 Activity 时重复消费）；通过 `ViewCompat.setOnApplyWindowInsetsListener` 对 `android.R.id.content` 应用 `systemBars or displayCutout or ime` 内边距并上报 `WindowInsetsSnapshot`。

### 2. Rust 插件与 Tauri IPC（[android_platform.rs](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/src/android_platform.rs)、[lib.rs](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/src/lib.rs)）

- `android_platform::init()` 注册移动插件 `"androidPlatform"`（`app.professorchat.client.AndroidPlatformPlugin`）并建立持续生效的 `Channel` 转发事件：
  - `professor-chat://android-event`、`professor-chat://share-received`、`professor-chat://notification-route`、`professor-chat://generation-action`、`professor-chat://window-insets`。
- 凭据隔离：明文读取 `pub(crate) fn read_credential_secret` **仅向 Rust 内部模块开放**，不注册任何向前端返回明文的 `#[tauri::command]`。
- 向前端暴露的应用级命令（受现有 `capabilities/default.json` `"core:default"` 许可，非 Android 目标保留一致符号并返回明确错误）：
  - 凭据元数据与写入：`android_credential_has`、`android_credential_set`、`android_credential_delete`、`android_credential_list_ids`
  - 前台服务与恢复：`android_generation_start`、`android_generation_update`、`android_generation_finish`、`android_generation_list_active`、`android_generation_consume_actions`
  - 通知与路由：`android_notification_take_route`、`android_notification_permission_status`、`android_notification_request_permission`
  - 系统分享：`android_share_consume_pending`、`android_share_read_file_base64`、`android_share_delete_file`
  - 视口与字体：`android_window_insets_get`、`android_font_install`、`android_font_list`、`android_font_remove`、`android_font_read_base64`

### 3. TypeScript 包装层（[src/services/platform](file:///e:/wweiyi/Project/Software/professor_chat/src/services/platform/index.ts)）

- [types.ts](file:///e:/wweiyi/Project/Software/professor_chat/src/services/platform/types.ts)、[android.ts](file:///e:/wweiyi/Project/Software/professor_chat/src/services/platform/android.ts)、[index.ts](file:///e:/wweiyi/Project/Software/professor_chat/src/services/platform/index.ts) 提供类型化异步封装、宿主流环境判断 `isAndroidHost()`、分享草稿拼装 `buildShareDraft()`、通过 `ArrayBuffer` 直接注册的 `loadCachedFontFace()` 以及各事件监听订阅。

## 检查与真机/模拟器实测结果

最终代码编辑后已执行并全部通过以下检查：

1. 前端与类型检查：
   - `pnpm lint`（`oxlint src rspack.config.ts`）：`Found 0 warnings and 0 errors`（146 个文件）。
   - `pnpm type`（`tsc -p tsconfig.json`）：通过（0 错误）。
2. Rust 编译与单元测试：
   - `cargo test --manifest-path src-tauri/Cargo.toml`：4 个单元测试全部通过（`validates_service_ids_strictly`、`validates_safe_segments_and_sha256`、`camel_case_contract_roundtrips_cleanly`、`share_and_font_structs_preserve_expected_json_keys`）。
3. Android `x86_64` Debug 构建与 API 35 模拟器端到端实测（`aifi-test` emulator + WebView CDP + UIAutomator + `dumpsys`）：
   - `:app:assembleX86_64Debug` 成功并安装 `app.professorchat.client.debug`。
   - **Keystore 凭据与隔离**：`android_credential_has`/`set`/`list_ids`/`delete` 正常；从 WebView 调用 `android_credential_get` 被拒绝；检查私有目录 `shared_prefs/professor_chat_credentials.xml` 仅含 `cred:verify-svc-1` 密文，无明文私钥。
   - **字体缓存生命周期**：下载校验通过并读回一致 SHA-256；伪造 SHA-256 与合法 SHA-256 但非字体 HTML 头均被拒绝，且原有 `1.0.0` 字体完整保留；`remove` 清理成功。
   - **软键盘与边到边布局**：真实触摸唤起 Gboard IME 后 `dumpsys input_method` 显示 `mInputShown=true`，`android_window_insets_get` 返回 `imeVisible: true`、`imeBottom: 833`、`top: 136`，WebView 视口收缩为 `innerHeight: 499`，聊天输入框底部 `406.55` 与发送按钮底部 `457.55` 均未被遮挡。
   - **前台服务、Activity 重建、通知点击与通知停止**：开启任务后 `dumpsys activity services` 确认 `GenerationForegroundService` 以 `isForeground=true` 运行且通知含 `"Stop"` 按钮；在开启 `always_finish_activities=1` 强行销毁并重建 `MainActivity` 后，`android_generation_list_active` 仍严格保持 1 条任务（`taskId: gen-task-1`，无重复）；后台完成触发 `"Response Ready Test"` 通知，模拟点击路由后 `takeNotificationRoute` 精确返回 `(sessionId, replyId)` 并消费；通过 Android 系统通知栏展开并真实点击 `"Stop"` 按钮，`android_generation_consume_actions` 收到 `{ action: "stop", reason: "notification_action" }`。
   - **系统分享接入**：热启动文本/URL 分享与跨进程路径穿越读取被拒绝；强杀进程后通过 Android 系统 `Files` 应用与系统分享面板向 `Professor Chat` 冷启动分享文件，`pc_share_sample.txt` 成功复制到 `files/shared_imports/`，读回内容完整且清理成功。
4. Android `arm64-v8a` Release 构建与 R8 验证：
   - `cargo build --manifest-path src-tauri/Cargo.toml --release --target aarch64-linux-android` 编译成功；`:app:assembleArm64Release`（`optimization.enable = true` / R8）构建成功；检查 [mapping.txt](file:///e:/wweiyi/Project/Software/professor_chat/src-tauri/gen/android/app/build/outputs/mapping/arm64Release/mapping.txt) 确认 `AndroidPlatformPlugin` 与所有 `@InvokeArg` DTO 类、构造函数及属性名未被混淆或裁剪。

## 下游接入

- **M1-W / 共享装配（`src-tauri/src/lib.rs`）**：`finish M1-A` 已释放 `src-tauri/src/lib.rs` 写入锁。`M1-W` 或集成者可在同一 `.invoke_handler(tauri::generate_handler![...])` 中追加 `windows_platform::*` 命令；后续若需统一跨端 TS 门面，可在 `src/services/platform/index.ts` 基于 `isAndroidHost()` / Windows 判断汇总。
- **M1-C / M2-D（Rust 共享核心 / 会话与生图）**：
  - 发起模型/图像请求时直接调用 `android_platform::read_credential_secret(&app, service_id)` 读取解密后的 API 凭据；流式生命周期调用 `start_generation_foreground` / `update_generation_foreground` / `finish_generation_foreground`。
  - 启动及监听 `professor-chat://generation-action` 时调用 `consumeGenerationActions()` 响应通知栏「停止生成」与系统 `onTimeout` 中断；结合 SQLite 已落盘内容保持单条回复恢复。
- **M1-U / 外观、分享与回复跳转**：
  - 启动时调用 `takeNotificationRoute()` 并订阅 `onNotificationRoute` 导航到目标会话/回复。
  - 启动时调用 `consumePendingShares()` 并订阅 `onShareReceived`，使用 `buildShareDraft()` 将文本、URL 与通过 `readSharedFileBase64()` 读取的分享文件填入手写可编辑草稿框（保留正在进行的草稿/生成流，消费后用 `deleteSharedFile()` 清理）。
  - 外观管理下载远程/自定义字体时调用 `installFont()`（强制 HTTPS 与 SHA-256 校验）、`listInstalledFonts()`、`loadCachedFontFace()` 与 `removeInstalledFont()`，并可调用 `requestNotificationPermission()` 在首次后台生成前引导授权 `POST_NOTIFICATIONS`。
