# FINAL 双端终验与交付报告（0.1.3）

- **任务 ID**：`FINAL`
- **持有人**：`pc-m0a-8f4b21`
- **交付版本**：`0.1.3`（`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 统一版本；升级前基线 `0.1.2` 原样保留在 [output/m4-r/manifest.json](../../output/m4-r/manifest.json)）
- **交付清单**：[output/final/manifest.json](../../output/final/manifest.json)
- **验收原始输出**：[windows-e2e-result.json](../../output/final/windows-e2e-result.json)、[android-e2e-result.json](../../output/final/android-e2e-result.json)

---

## 1. 同源码双端最终安装包与体积摘要

| 平台 | 产物路径 | 包体字节（MiB） | 原生/安装体积 | SHA-256 | 签名状态 |
| --- | --- | ---: | ---: | --- | --- |
| Windows x64 NSIS | `output/final/Professor-Chat_0.1.3_x64-setup.exe` | 6,566,836 (6.263) | 安装目录 20,342,403 B (19.400 MiB；`professor-chat.exe` 20,262,912 B + `uninstall.exe` 79,491 B) | `33f18361bd70a0974e311f57f7bd0d954be79d7400f0b0a9a7dca8efea41ede7` | 未做代码签名 |
| Android `arm64-v8a` APK | `output/final/Professor-Chat_0.1.3_arm64-release-signed.apk` | 23,509,445 (22.420) | `lib/arm64-v8a/libapp_lib.so` 21,772,680 B | `597042d29f14ed49186c11fef3b3ae9415678f2067dee36de127d03e58d09529` | `apksigner verify` 通过（Debug 证书） |
| Android `x86_64` APK | `output/final/Professor-Chat_0.1.3_x86_64-release-signed.apk` | 22,989,250 (21.924) | `lib/x86_64/libapp_lib.so` 21,252,912 B | `6b17baf056e303ac8492cb570c6154d323c6343c4296dcac5928c3fc6937a700` | `apksigner verify` 通过（Debug 证书） |

- **前端 `dist/` 产物**：共 155 个文件、4,617,569 字节。内置 `.woff2` 字体共 21 个，其中拉丁等宽内置字体 `static/media/IBMPlexMono-Regular-Latin1.423ce9d9.woff2` 为 **17,544 字节**，其余 20 个为 KaTeX 数学字形文件。
- **Android 签名证书摘要**：`C=US, O=Android, CN=Android Debug`（SHA-256 `e08e8ae54c8ac1718bbbf2cd82e18fe7ab6362e42a3a0739941a5eda77222863`）。正式发布签名材料按 `AGENTS.md` 留由发布环境保管。

---

## 2. 验收期间发现并修复的真实缺陷

以下缺陷均在 `0.1.3` 终验过程中实测暴露、修复并通过全部静态检查与回归测试，随后基于同一份最终源码重新构建并签名全部三个 `0.1.3` 安装包：

1. **项目工作区作用域切换未优先跟随当前激活项目**
   - 文件：`src/components/project/ProjectWorkspaceModal.tsx`、`src/components/image/ImageStudioModal.tsx`、`src/components/tools/DocumentToolsModal.tsx`
   - 变更：将 `scopeProjectId` / `projectId` 统一改为 `activeProjectId ?? activeSession?.projectId ?? null`，修复在普通会话或跨项目状态下打开项目资料/图像生成/文档工具弹窗时作用域错位的问题。
2. **Android Tauri v2 IPC 二进制帧解码阻塞原生网络与存储（关键缺陷）**
   - 根因：Android WebView 上 Tauri v2 未走自定义协议（`canUseCustomProtocol = osName !== 'android'`），`window.ipc.postMessage` 将前端传入的 `Uint8Array` 序列化为 JSON 数组，Rust 侧收到 `InvokeBody::Json(Value::Array(...))` 而非 `InvokeBody::Raw(Vec<u8>)`，导致 `model_http_open`、`tool_http_open`、`chat_storage_write_file` 与 `chat_storage_put_asset` 在 Android 上报错 `Model request requires binary IPC`。
   - 文件：`src-tauri/src/model_http.rs`、`src-tauri/src/chat_storage.rs`
   - 变更：抽取共享帧解析 `extract_ipc_bytes` 与 `decode_frame_with_limit`，同时兼容 `InvokeBody::Raw` 和 Android `InvokeBody::Json(Value::Array)` 字节数组并保留头体大小校验；在 `chat_storage.rs` 中复用该解码器；新增 Rust 单元测试 `model_http::tests::decodes_raw_and_android_json_byte_array_frames`。

---

## 3. 最终源码基线静态检查、单元测试与模块回归

全部检查均在最终源码定版后重新执行并退出码 0：

| 检查项 | 执行命令 | 实测结果 |
| --- | --- | --- |
| TypeScript 类型检查 | `pnpm type` (`tsc -p tsconfig.json`) | 退出码 0，0 错误 |
| Oxlint 静态检查 | `pnpm lint` (`oxlint src rspack.config.ts`) | 退出码 0，`Found 0 warnings and 0 errors`（186 files, 100 rules） |
| Rust 单元测试 | `cargo test --manifest-path src-tauri/Cargo.toml` | 退出码 0，0 编译警告，`app_lib`: **7 passed; 0 failed**（含 `decodes_raw_and_android_json_byte_array_frames`） |
| 10 项 Node 模块回归 | `pnpm exec tsc -p output/final/regression/tsconfig.json` 后依次执行 `output/final/regression/dist/services/` 下 10 个 `check*.js` | 10/10 全部退出码 0：`checkSamples`、`checkWorkspace`、`checkCommands`、`checkMaterials`、`checkProject`（`assets=8, pdfPages=2, outline=1`）、`checkDocuments`、`checkMcp`、`checkReliability`、`checkRunner`、`checkTools` |

---

## 4. 环境与构建/复现命令

### 测试环境
- **宿主机 / Windows 验收环境**：`Microsoft Windows NT 10.0.26200.0`，Node `v24.14.1`，`rustc 1.96.0 (ac68faa20 2026-05-25)`，`cargo 1.96.0 (30a34c682 2026-05-25)`，Edge WebView2 `155.0.0.0`（`Chrome/155.0.0.0 Edg/155.0.0.0`）。
- **Android 验收环境**：Android SDK 模拟器 AVD `aifi-test`（只读快照冷启动 `-read-only -no-snapshot-load -no-snapshot-save`），Android `15`（SDK `35`），ABI `x86_64`，系统 WebView `124.0.6367.219`。
- **外部凭据环境变量**：`DEEPSEEK_API_KEY` 未设置（`False`）；无实体 `arm64-v8a` 手机连接。

### 构建与验证复现命令
```powershell
# 1. 类型、Lint、Rust 单测与 Node 回归
pnpm type
pnpm lint
cargo test --manifest-path src-tauri/Cargo.toml
pnpm exec tsc -p output/final/regression/tsconfig.json

# 2. 同源码双端 0.1.3 构建与签名
pnpm run build:windows
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:GRADLE_USER_HOME = "C:\Users\wweiyi\.gradle"
pnpm run build:android
pnpm tauri android build --target x86_64 --apk
# 在 src-tauri/gen/android 执行离线 Gradle 打包双 ABI APK，再用 zipalign + apksigner 签名并校验

# 3. 双端自动化端到端验收（本地 Mock HTTP/SSE/MCP/Image 服务 + 真实宿主与 OS 能力）
node output/final/verify_windows_e2e.mjs
node output/final/verify_android_e2e.mjs
```

---

## 5. 主计划 §7 逐项验收结果

> **说明**：所有对话流式、余额、图像、外搜与 MCP 服务端点均通过本地 `output/final/mock_suite.mjs` 提供确定性协议响应；OS 凭据存储（Windows Credential Manager / Android Keystore）、SQLite WAL、Win32 文件保存对话框、Android 前台服务与系统通知、WebView 渲染和进程生命周期均在**真实安装后的 `0.1.3` Release 包**内执行。

| §7 验收项 | Windows (`0.1.3` NSIS 实装) | Android (`0.1.3` x86_64 模拟器实装) | 状态与实测数据 |
| --- | --- | --- | --- |
| **1. 安装与首次启动（离线可用、字体与外观）** | 通过。`0.1.2` 预置升级至 `0.1.3` 后冷启动可输入；SQLite WAL 引擎启用（`storageEngine: sqlite-wal`）；内置 21 个 `.woff2` 字体加载（`fontsLoaded: 21`，含 `IBMPlexMono-Regular-Latin1` 17,544 B）；绿色主题、中英数混排与公式正常（`mixedMsgOk: true`）。 | 通过。冷安装冷启动 `am start -W` 返回 `LaunchState: COLD`, `TotalTime: 1121ms`, `WaitTime: 1129ms`（含 UIA 轮询到可输入 `coldInputtableMs: 8960ms`）。 | **本地通过**；在线下载思源宋体真网校验列入 §6 待补项。 |
| **2. 服务与系统凭据（测试连接、余额、明文迁移）** | 通过。从 `0.1.2` 明文密钥自动迁入 Windows Credential Manager 后 `plainLeftover: null`、`hasCred: true`；原生请求查询余额 `42.50`（`hasBalance4250: true`）；图像服务 `canEdit=false` 时正确隐藏编辑按钮（`hasEditBtn: false`, `generated: true`）。 | 通过。设置页保存 Key 至 Android Keystore、通过 `/models` 验证并查询余额 `42.50`（`balOk: true`）；`am force-stop` 强杀冷启后 Keystore 凭据仍可用（`keystoreSurvivedKill: true`）。 | **本地 Mock + 真实系统凭据库通过**；真实 DeepSeek API 实测列入 §6。 |
| **3. 论文主流程与项目隔离** | 通过。创建 Project Alpha，解析 `survey.pdf`（`pdfParsed: true`, `hasPage2Cite: true`），新建记忆，拖入文件到输入框，`Shift+Enter` 换行不误发、`Enter` 发送，展示公式、来源摘要、内联原文阅读（`inlineReadOk: true`），跨模型重答（`rerunOk: true`）并回切分支 `1 / 2`；Project Beta 中完全隔离（`betaHasAlphaPdf: false`, `betaHasAlphaMem: false`）。 | 通过基础单会话/抽屉/工具入口；项目隔离主流程以共享内核回归（`checkProject`）+ Windows 实装覆盖。 | **通过**。 |
| **4. 预设与指令** | 通过。消息存为预设、复制编辑、填入草稿且保留原草稿（`draftKept: true`）；新建项目会话继承项目默认指令（`inheritedProjectInstr: true`），切换模型后指令持续保留（`retainedAfterModelSwitch: true`）。 | 通过。快捷提问填入草稿不自动发送（`presetDraftOk: true`）。 | **通过**。 |
| **5. 生图、改图与素材复用** | 通过。`canEdit=false` 仅生图隐藏改图入口；开启参考图编辑后执行改图与原图双图对照（`compareImgsCount: 2`）；按原参数再生成计数递增（`imageGenCallsAfterRerun: 1`, `imageEditCallsAfterRerun: 2`）；经 Win32 保存为本地 PNG（`savedPngBytes: 75`）并支持跨会话附带。 | 通过。侧栏进入 Image Studio 完成文生图请求（`POST /images/generations`）并展示 `model=img-pro-1` 记录（`androidImageOk: true`）。 | **通过**。 |
| **6. 三协议与结束原因** | 通过。Messages 协议覆盖 `MAX_TOKENS` 截断与续写（`hitCap`, `continuedOk`）、`REFUSAL`、`AUTH_FAIL`、`STREAM_ERROR`、`TRUNCATED` 断流保留、`SLOW_STREAM` 手动停止保留已收正文；切换 `Chat Completions` 与 `Responses` 均成功收流（`chatCompletionsOk`, `responsesOk`）。 | 通过。同一 11 项检查全绿：`maxTok`, `maxTokCont`, `truncOk`, `refusalOk`, `authFailOk`, `streamErrOk`, `androidChatCompletionsOk`, `androidResponsesOk` 均为 `true`（且与 18 条 `checkSamples` 固定样例一致）。 | **通过**。 |
| **7. 搜索、MCP 与文档工具** | 通过。MCP 发现与调用（`discovered: true`）、CSV 编辑工具在 503 下自动单步重试 2 次并完成（`retriedTwice: true`, `editedDone: true`）、格式转换完成（`convertedDone: true`），重启后 `tool_journal` 幂等不重复写入（`mcpRestartIdempotent: true`）。 | 通过。工具配置保存并连接 MCP 服务发现 `MockDocMCP`（`androidMcpOk: true`）。 | **通过**。 |
| **8. 窗口、锁屏与生命周期恢复** | 通过。最小化继续收流；`WM_CLOSE` 正常退出时取消请求并保留已收片段（`hasPartialChunk: true`, `stoppedNotice: true`）；`taskkill /F` 强杀重启后从未完成事务恢复（`recoveredAfterCrash: true`）；SQLite 实库计数值：`chat_sessions=6, chat_files=2, workspace_kv=1, project_assets=8, tool_journal=2`。 | **大部分通过（含 1 项通知栏 UIA 限制）**：`KEYCODE_SLEEP` 锁屏期间 `GenerationForegroundService` 运行（`fgsActive: true`），发出完成通知（`hasCompleteNotif: true`）且回切后完整保留 `Chunk-16`（`lockscreenChunksAllPresent: true`）；开启 `always_finish_activities=1` 重建 Activity 不重复入块（`chunk16Matches: 1`）；`am force-stop` 强杀冷启恢复已落盘片段（`recoveredPartialAfterKill: true`）。但在 API 35 折叠通知栏中，自动化脚本未定位并点中通知栏 `Stop` 按钮（`notifStopTapped: false`, `fgsStoppedAfterAction: false`，已保留已收正文 `partialKeptAfterStop: true`）。 | **Windows 通过；Android 锁屏/重建/强杀通过，通知栏 Stop 按钮点击需实体机手动展开复核**。 |
| **9. 平台交互（侧栏、大纲、搜索、分享、键盘）** | 通过。侧栏折叠展开（`collapsedWorked: true`）、全文检索 `BLEU`（`searchFoundBleu: true`）、大纲跳转（`hasJump: true`）、选中消息分享预览（`selectionShareVisible: true`）、Win32 原生另存为导出 `branch.md` (503 B) / PNG (75 B) / ZIP / JSON；文件拖放通过模拟 `DataTransfer` 注入验证。 | **大部分通过（含 1 项图片分享 UIA 未命中）**：抽屉打开与物理返回键不退出应用（`drawerVisible: true`, `stayedInApp: true`）；Gboard 软键盘弹起后发送按钮位于键盘上方（`imeShown: true`, `sendButtonCenterY: 1347`, `sendAboveIme: true`）；外部 `ACTION_SEND` 文本/URL 填入可编辑草稿不自动发送（`sharedTextInDraft: true`）。外部 `ACTION_SEND` MediaStore 图片 URI 已投递（`usedContentUri: true`），但 UIA 轮询未检测到草稿区附件标识（`sharedFileInDraft: false`）。 | **Windows 通过；Android 抽屉/返回/IME/文本分享通过，媒体 URI 分享附件回显待实体机复核**。 |
| **10. 迁移、备份与诊断** | 通过。`0.1.2` 迁移至 `0.1.3` 保留旧分支和附件（`migratedFromIndexedDb: true`, `body: true`, `attachment: true`）；导出 v2 归档 `workspace-v2.zip`（40,859 B，零凭据明文）与非涉密诊断 `diagnostics.json`（930 B，`diagHost: windows`）；含明文 `apiKey` 的归档与损坏归档均被拒绝（`secretRejected: true`, `damagedRejected: true`）；基线 ZIP 导入、v2 预览校验与独立副本恢复通过（`baselineImported: true`, `previewSeen: true`, `hasProjectAlphaAfterRestore: true`）。 | 由共享备份核心回归 `checkWorkspace` 与升级迁移单测覆盖。 | **通过**。 |

---

## 6. 已知限制与待补实测项（PENDING_RESOURCE）

以下项目因当前工作站缺少硬件或真实外部凭据，未做实机/公网实测，特此明示：

1. **缺少 `arm64-v8a` 实体 Android 手机**：
   - `output/final/Professor-Chat_0.1.3_arm64-release-signed.apk` 已完成同一源码下的 Rust `aarch64-linux-android` 编译、Gradle 打包、`zipalign`、`apksigner` 签名与签名校验，但未在真机安装运行；运行时 Android E2E 在同源码编译的 `x86_64` API 35 模拟器 `aifi-test` 上执行。
   - 需在 `arm64-v8a` 真机手动补验：
     - 厂商锁屏/省电策略下 `dataSync` 前台服务持续生成与展开通知栏后点击 **Stop** 按钮停止服务（自动化脚本记录 `notifStopTapped: false`, `fgsStoppedAfterAction: false`）；
     - 从系统相册/文件管理器分享图片或 PDF 到 Professor Chat（`ACTION_SEND` `content://` URI），确认草稿区附件芯片可见（自动化脚本记录 `sharedFileInDraft: false`）；
     - 物理手指输入法切换与长对话滚动性能。
2. **缺少真实 `DEEPSEEK_API_KEY` 与在线字体真网复核**：
   - 环境变量 `DEEPSEEK_API_KEY` 未配置，未对真实 `https://api.deepseek.com` 发起在线模型、余额与实时搜索调用；已通过本地 `mock_suite.mjs` 与 18 组固定协议样例验证三种协议请求/解析逻辑。
   - 思源宋体等按需下载字体的真实公网下载、断网中断回退与删除释放空间需在联网环境手动抽检（当前已通过离线启动、21 个内置 `.woff2` 字体与外观设置切换验证）。
3. **Windows 物理资源管理器拖放**：
   - 自动化脚本通过 WebView2 `DataTransfer` 事件验证了前端拖放导入链路；用户从 Windows Explorer 物理拖入文件需实操抽检。
4. **发布签名**：
   - 当前 Windows NSIS 未做 Authenticode 代码签名；Android APK 使用 Android Debug keystore 签名，正式上架或分发前需替换为发布密钥库重新签名。
