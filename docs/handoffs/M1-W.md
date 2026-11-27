# M1-W Windows 平台接入

会话 `pc-9e0f1ee6b2b4`。以 [M0-C 选型](M0-C.md) 的 Tauri 2 / Rust 为基础。[Windows Rust 模块](../../src-tauri/src/windows_platform.rs)与 [Windows 前端调用](../../src/services/windowsPlatform.ts)使用现有产品依赖。

## 平台能力

- **系统凭据。** `windows_credential_has`、`windows_credential_set`、`windows_credential_delete` 按服务配置 ID 使用 Windows Credential Manager。原生网络代码调用模块内的 `read_credential_secret(&service_id)`。前端读取的是配置状态。
- **窗口。** 最小化沿用 Windows 和 Tauri 的现有行为，窗口生命周期回调只处理正常关闭。`attach_shutdown(&window, shutdown)` 拦截关闭并等待核心的取消和提交。并发关闭只触发一次操作，提交成功后退出。提交失败保留窗口并发送 `professor-chat://windows-shutdown-error`，前端可用 `onWindowsShutdownError` 显示消息。
- **文件。** 产品保留 `dragDropEnabled: false`。Windows Explorer 文件拖放由 WebView2 提供标准 `DataTransfer.files`，现有共享输入框和附件校验继续处理。打开本地文件可沿用共享的 `input[type=file]`。导出端调用 `saveWindowsFile(name, blob)` 打开系统 Save As。用户取消时返回 `false`。内容通过二进制 IPC 传输，选定后在目标目录写入临时文件并同步，再替换目标。
- **字体。** `installWindowsFont` 使用同 Android 一致的 `FontInstallRequest`，原生下载通过 HTTPS 且校验大小、格式和目录里的 SHA-256。支持 TTF、OTF、WOFF 和 WOFF2。字节与版本元数据原子保存于应用私有目录。界面通过 `listWindowsFonts`、`removeWindowsFont(id, version)` 和 `loadWindowsFont(font)` 管理字体。将加载的 `FontFace` 添加到 `document.fonts` 后即可使用，移除时调用 `document.fonts.delete(face)` 并清除对应选择。

## 产品接线

`src-tauri/src/lib.rs` 目前由 M1-A 登记写入。接手者在现有入口增加 `#[cfg(target_os = "windows")] mod windows_platform;`。Windows 的 `tauri::generate_handler!` 增加以下命令，Android 分支继续使用本平台已有命令表。

```rust
windows_platform::windows_credential_has,
windows_platform::windows_credential_set,
windows_platform::windows_credential_delete,
windows_platform::windows_save_file,
windows_platform::windows_font_install,
windows_platform::windows_font_list,
windows_platform::windows_font_remove,
windows_platform::windows_font_read,
```

共享核心初始化完毕后在 `.setup` 中取 `main` 窗口并附加关闭回调。回调返回 `Result<(), String>`，调用顺序为停收、保存已收块和修订号、提交事务。进程异常退出走 M1-C 的恢复逻辑。原生模型网络以稳定的服务 ID 从凭据管理器读取密钥。导出 ZIP、Markdown 和图像的入口可以共用 `saveWindowsFile`。

调用依据见 [Windows Save As](https://learn.microsoft.com/en-us/windows/win32/api/commdlg/nf-commdlg-getsavefilenamew) 和 [CNG SHA-256 句柄](https://learn.microsoft.com/en-us/windows/win32/seccng/cng-algorithm-pseudo-handles)。

## 局部检查

- 全项目 `pnpm type` 和 `pnpm lint` 通过。
- 在 `output/m1-w-check/host/src-tauri` 的独立宿主注册全部八个命令和关闭回调，使用产品原锁文件离线编译。七项 Rust 测试通过，含真实 Windows Credential Manager 的写入、状态、原生读取和删除，以及原生 SHA-256、缓存路径和 Unicode 保存帧检查。测试凭据已删除。[编译日志](../../output/m1-w-check/cargo-check.log) · [测试日志](../../output/m1-w-check/cargo-test.log)
- 产品内的 Save As 交互和 Explorer 拖放待候选包验收。

## 2026-11-21 产品接线

Windows 命令已注册到正式宿主，历史 ZIP 使用系统 Save As。正常关窗等待当前会话的流取消和 SQLite 保存确认，失败时保留窗口。使用本机模拟服务产生流式正文，再发送真实 Windows 关窗消息。进程退出后读 SQLite 核对了部分正文和停止状态。[原始测试结果](../../output/m1-native-http-check/result.json)
