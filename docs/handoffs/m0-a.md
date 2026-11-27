# M0-A Android 宿主对照

会话 `pc-m0a-8f4b21` 使用 [M0-C 同一前端清单](../../output/host-benchmark/ui-manifest.json)（150 个文件、4,149,828 字节，清单 SHA-256 `2819471d8d1c26c947f653e4f968f9ea89a2ae5c147187a0f7bcd35844a46ae7`；源码基线清单 SHA-256 `e4540a11ab9c06d118060e3e739422c1d4261bbeb5285c91d0f842fa82c7ad66`）与 `paper-review-v1` 数据构建并实测了 Tauri 2 和 MAUI 11 的 Android Release 原型。两个原型包版本均为 `0.1.2`、`minSdk = 24`、`targetSdk = 37`，分别产出单 ABI 的 `arm64-v8a` 与 `x86_64` 已签名 Release APK。原型源代码独立位于 [preview/host-android](../../preview/host-android)，产物与原始采样 JSON 位于 [output/host-android](../../output/host-android)。

- **Tauri 2.12.7**（`wry 0.57.3`、`rusqlite 0.38.0` / `libsqlite3-sys 0.36.0` 内置 SQLite）：将 [output/host-android/ui](../../output/host-android/ui) 的 150 份共用文件以 Brotli 压缩嵌入原生库 `libapp_lib.so`（嵌入后 1,710,137 字节），Rust 异步线程执行 SQLite 事务与单调时钟 50 ms 回放，经 Tauri Channel 推送给 WebView。
- **MAUI 11**（`Microsoft.Maui.Controls 11.0.10`、`Microsoft.Data.Sqlite 11.0.0` / `SQLitePCLRaw.bundle_e_sqlite3 3.0.5`）：以 `MauiAsset` 打包同目录 150 份前端文件至 `assets/benchmark/`（150 份均通过共用清单 SHA-256 一致性校验），使用 .NET 11 CoreCLR 运行时、ILLink 裁剪与 `HybridWebView` 桥接 C# 读写 SQLite 并通过 `EvaluateJavaScriptAsync` 推送帧。
- **Android HybridWebView 桥接适配说明**：实测发现 MAUI 11 `HybridWebView.InvokeDotNet` 在 Android 端通过 `fetch('/__hwvInvokeDotNet')` 的 `X-Maui-Request-Body` 请求头传参，遇到中文等非 ISO-8859-1 字符会触发 Chromium `TypeError`；此外 `HybridWebViewHandler.ConnectHandler` 会在 `WebViewInitialized` 之后覆盖 `WebViewClient`。因此 [MAUI bridge.js](../../preview/host-android/maui/bridge.js) 在调用 `InvokeDotNet` 前对 `\u007f-\uffff` 做 `\uXXXX` 转义，[MauiProgram.cs](../../preview/host-android/maui/MauiProgram.cs) 在 `HybridWebViewHandler.Mapper.PrependToMapping` 包装原有 `MauiHybridWebViewClient` 以在 `OnPageFinished` 自动注入桥接脚本（已同步重编 `x86_64` 与 `arm64-v8a` 两份 MAUI APK）。

## 工具链、Release 选项与测试环境

- **Tauri 工具链与选项**：`rustc 1.96.0 (ac68faa20 2026-05-25)`、`@tauri-apps/cli 2.12.6`、Android NDK `28.2.13676358`、Corretto JDK `21.0.10`、Gradle `9.6.1`、AGP `9.3.1`、Kotlin `2.2.10`。Cargo `--release`（`opt-level = 3`、`strip = debuginfo`）、Gradle `release`（`optimization { enable = true }` / R8）、`extractNativeLibs = false`；使用 `zipalign` 与 `apksigner`（`build-tools 36.1.0`）以本机调试密钥签名供侧载安装。
- **MAUI 工具链与选项**：隔离安装 `.NET SDK 11.0.100` 与 `maui-android 11.0.0/11.0.100` 工作负载至 [output/host-android/sdk](../../output/host-android/sdk)。`dotnet publish -c Release -f net11.0-android -r <android-x64|android-arm64>` 启用 ILLink 裁剪与 CoreCLR 运行时、`AndroidPackageFormat = apk`、`extractNativeLibs = true`，生成已签名 `*-Signed.apk`。
- **测试设备与环境**：本机未连接实体 Android 真机（`adb devices` 初始为空），采用同一 Android Emulator（`aifi-test` AVD，以 `-read-only -no-snapshot-save -no-window -no-audio -gpu swiftshader_indirect` 启动）。设备属性为 `Google sdk_gphone64_x86_64`、Android `15`（SDK `35`，指纹 `google/sdk_gphone64_x86_64/emu64xa:15/AE3A.240806.043/12960925:userdebug/dev-keys`）、ABI `x86_64,arm64-v8a`、4 核 CPU、RAM `2,531,948 kB`、屏幕 `1080×2340`（`440 dpi`、`60.0 Hz`）、供电 `AC powered: true / 100%`、系统 WebView `com.google.android.webview` `124.0.6367.219`（共享依赖 `com.google.android.trichromelibrary` `124.0.6367.219`；注：本机系统镜像 `android-35;google_apis;x86_64` rev 9 新建 AVD 时自带的 `TrichromeLibrary.apk.gz` 存在 gzip 校验损坏，已改用同一主机上 `TrichromeLibrary` 正常的 `aifi-test` 只读模式执行测量，真机最终验收仍归 `FINAL`）。
- **安装命令**：`adb install -r professor-chat-benchmark-tauri-0.1.2-x86_64.apk`、`adb install -r professor-chat-benchmark-maui-0.1.2-x86_64.apk`。

## 复现命令

```powershell
# 1. 构建 Tauri Android x86_64 与 aarch64 APK 并签名
Push-Location preview/host-android/tauri
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:NDK_HOME = "$env:ANDROID_HOME\ndk\28.2.13676358"
$env:CARGO_TARGET_DIR = (Resolve-Path '../../../output/host-android/tauri-target').Path
pnpm tauri android build --target x86_64 --apk
pnpm tauri android build --target aarch64 --apk
Pop-Location

# 2. 发布 MAUI 11 Android android-x64 与 android-arm64 APK
$sdk = (Resolve-Path 'output/host-android/sdk').Path
$env:DOTNET_ROOT = $sdk
$env:DOTNET_MULTILEVEL_LOOKUP = '0'
& "$sdk\dotnet.exe" publish preview/host-android/maui/ProfessorChatBenchmarkMaui.csproj -c Release -f net11.0-android -r android-x64 -o output/host-android/maui-x64 "-p:AndroidSdkDirectory=$env:LOCALAPPDATA\Android\Sdk" '-p:JavaSdkDirectory=C:\Program Files\Amazon Corretto\jdk21.0.10_7'
& "$sdk\dotnet.exe" publish preview/host-android/maui/ProfessorChatBenchmarkMaui.csproj -c Release -f net11.0-android -r android-arm64 -o output/host-android/maui-arm64 "-p:AndroidSdkDirectory=$env:LOCALAPPDATA\Android\Sdk" '-p:JavaSdkDirectory=C:\Program Files\Amazon Corretto\jdk21.0.10_7'

# 3. 体积剖析与模拟器 10+5 实测及汇总
powershell -NoProfile -File preview/host-android/apk-report.ps1 -ApkPath output/host-android/professor-chat-benchmark-tauri-0.1.2-arm64-v8a.apk -HostName Tauri -Abi arm64-v8a
powershell -NoProfile -File preview/host-android/apk-report.ps1 -ApkPath output/host-android/professor-chat-benchmark-maui-0.1.2-arm64-v8a.apk -HostName MAUI -Abi arm64-v8a
node preview/host-android/measure.mjs MAUI 10 5 emulator-5554
node preview/host-android/measure.mjs Tauri 10 5 emulator-5554
node preview/host-android/summarize.mjs
```

## 包体与安装占用对照

两个宿主均使用系统 Android WebView（额外运行时下载字节均为 `0`）。下表记录已签名 APK 下载体积、内部构成（APK ZIP 内压缩后字节与未压缩字节）及 `x86_64` 模拟器侧载安装后的可读磁盘占用（`/data/app/...` 下 `oat/` 对非 root shell 权限受限，未计入可读 `du -sk`；MAUI 因 `extractNativeLibs=true` 额外解压 10 份 `.so` 到 `lib/x86_64/`）。

| 指标（字节，除非另注） | Tauri (`arm64-v8a`) | MAUI (`arm64-v8a`) | Tauri (`x86_64`) | MAUI (`x86_64`) |
| --- | ---: | ---: | ---: | ---: |
| 下载 APK 字节（MB，1e6） | 14,092,542 (14.09 MB) | 21,071,324 (21.07 MB) | 13,609,211 (13.61 MB) | 21,484,990 (21.48 MB) |
| 额外运行时下载字节 | 0 | 0 | 0 | 0 |
| 安装后可读磁盘占用 (`du -sk`) | —（无 arm64 真机） | —（无 arm64 真机） | 13,316 KB | 38,084 KB |
| 共用前端（150 文件，原始 4,149,828 B） | 1,710,137（Brotli 嵌于 `.so`） | 1,796,584（APK DEFLATE） | 1,710,137（Brotli 嵌于 `.so`） | 1,796,584（APK DEFLATE） |
| 原生 `.so`（含运行时／SQLite，扣除上述嵌入 UI） | 10,706,559（未压缩存储） | 10,527,423（压缩；未压 16,712,272） | 10,221,295（未压缩存储） | 10,940,755（压缩；未压 17,424,336） |
| DEX (`classes*.dex`) | 696,117（未压 1,474,552） | 6,516,279（未压 17,600,560） | 696,117（未压 1,474,552） | 6,516,279（未压 17,600,560） |
| 资源 (`resources.arsc` + `res/`) | 798,725 | 1,851,282 | 798,725 | 1,851,282 |
| 其余元数据/配置 (`META-INF/`、`assets/` 非 UI 等) | 84,562 | 160,088 | 84,557 | 160,089 |

- **Tauri `arm64-v8a` APK SHA-256**：`b9de81a7f04f27b5daa3d2305ec69745089a7ef09c4c9830f755e4827b4e3838`（[APK](../../output/host-android/professor-chat-benchmark-tauri-0.1.2-arm64-v8a.apk) · [清单](../../output/host-android/tauri-arm64-apk-report.json)）
- **Tauri `x86_64` APK SHA-256**：`6e81473ece88ff94bb44bd45c2034f9476417595a32e1a060e330e45092400f1`（[APK](../../output/host-android/professor-chat-benchmark-tauri-0.1.2-x86_64.apk) · [清单](../../output/host-android/tauri-x86_64-apk-report.json)）
- **MAUI `arm64-v8a` APK SHA-256**：`bcce7198bf548a24151f5889402e56b22c75bf84964b193e114756b598e82745`（[APK](../../output/host-android/professor-chat-benchmark-maui-0.1.2-arm64-v8a.apk) · [清单](../../output/host-android/maui-arm64-apk-report.json)）
- **MAUI `x86_64` APK SHA-256**：`80b66192eda1161c3a2bf0425bde9dd20ef06d639dcaaf9e976fc02b732648a2`（[APK](../../output/host-android/professor-chat-benchmark-maui-0.1.2-x86_64.apk) · [清单](../../output/host-android/maui-x86_64-apk-report.json)）
- **注记（供 M0-C 更新表格）**：MAUI 修复中文桥接与自动注入并重编后，`x86_64` 安装包为 `21,484,990` 字节（比 Tauri 多 `7.88 MB`，即 `7,875,779` 字节），`arm64-v8a` 为 `21,071,324` 字节（比 Tauri 多 `6.98 MB`，即 `6,978,782` 字节）。

## 测量口径与 Android Release 结果

每次冷启动前执行 `adb shell am force-stop <pkg>` 终止应用及其关联的隔离 WebView 渲染进程 `sandboxed_process0`，保留已安装应用与数据，清理 `logcat` 后以 `am start -W -n <activity> --ez benchmark_devtools true` 启动；通过设备侧 `Process.getStartElapsedRealtime()` 与 `SystemClock.elapsedRealtime()` 换算进程启动时间基准 `procStartEpochMs`，联合 WebView `performance.timeOrigin`、`first-contentful-paint` 及 `100 ms` 轮询 `Input.insertText('x')` 计算启动至导航、首绘和输入可用时间。另于末尾执行 3 次不带 `benchmark_devtools` 的冷启动核对 `ActivityTaskManager: Displayed`。

流畅度与 SQLite 在第 10 次冷启动后连续执行 5 次 `normal`、1 次 `failed` 和 1 次 `interrupted`，均通过 18 个 KaTeX 公式、18 个表格、第 12 轮分支（12 ↔ 24 条用户消息）及异常保留正文与第 6 页引用的断言。内存通过 `adb shell dumpsys meminfo <pid>` 采样应用主进程 + 本次启动新创建的 WebView 隔离渲染进程 `sandboxed_process0` PSS 总和（跨进程共享的 `com.google.android.webview:webview_service` 约 `9.8–10.1 MB` 单独列明、不重复计入专有占用）；活跃峰值来自各次重放结束快照及一次独立 `normal` 重放期间约 `1 s` 实际采样周期（设定 `500 ms` 间隔加 `dumpsys` 执行耗时）的全程采样。分位数使用最近秩法。

| 指标 | Tauri (`x86_64`) | MAUI (`x86_64`) | 差异（MAUI − Tauri） |
| --- | ---: | ---: | ---: |
| 首次安装启动：首绘 / 输入 (ms) | 3328.5 / 3407.9 | 2981.7 / 3038.4 | -346.8 / -369.5 |
| 冷启动至导航 中位数 / P90 (ms) | 1393.4 / 1751.0 | 1138.2 / 1240.0 | -255.2 / -511.0 |
| 冷启动至首绘 中位数 / P90 (ms) | 2659.3 / 2878.9 | 2846.7 / 2946.6 | +187.4 / +67.7 |
| 冷启动至首绘 范围 (ms) | 2151.8–2909.9 | 2741.6–3314.0 | — |
| 冷启动至输入 中位数 / P90 (ms) | 2345.7 / 2741.1 | 2541.4 / 2916.2 | +195.7 / +175.1 |
| 冷启动至输入 范围 (ms) | 2222.2–2995.3 | 2405.4–3391.7 | — |
| 原生 Activity Displayed 中位数 / 无 DevTools 对照 (ms) | 1594 / [2082, 4214, 2460] | 1825 / [1756, 1934, 1859] | +231 |
| SQLite 往返 中位数 / P90 / 范围 (ms) | 41.0 / 87.8 (32.6–87.8) | 88.2 / 263.9 (78.6–263.9) | +47.2 / +176.1 |
| 首段正文可见 中位数 / 范围 (ms) | 46.3 (38.6–58.7) | 48.7 (20.4–70.7) | +2.4 |
| 滚动帧数 中位数 / 范围 | 156 (141–164) | 181 (159–189) | — |
| 滚动帧耗时 中位数 / P95 中位数 (ms) | 16.7 / 33.4 | 16.7 / 50.0 | 0.0 / +16.6 |
| 空闲 PSS 中位数（专有进程 / 含共享 webview_service） | 123,951 KB / 133,826 KB | 172,203 KB / 182,031 KB | +48,252 KB (+38.9%) |
| 回放峰值 PSS（专有进程 / 含共享 webview_service） | 188,187 KB / 198,048 KB | 244,029 KB / 253,806 KB | +55,842 KB (+29.7%) |

- 原始采样与汇总 JSON：[Tauri-measurements.json](../../output/host-android/Tauri-measurements.json) · [MAUI-measurements.json](../../output/host-android/MAUI-measurements.json) · [summary.json](../../output/host-android/summary.json)

## 局部检查与交接说明

- `pnpm exec oxlint preview/host-android/measure.mjs preview/host-android/summarize.mjs preview/host-android/maui/bridge.js preview/host-android/tauri/src-tauri/bridge.js` 通过（0 警告 0 错误）；`node preview/host-android/summarize.mjs` 通过。
- 总结供 M0-C 决策：在 Android 上，Tauri 2 下载体积比 MAUI 11 小 `6.98 MB`（`arm64-v8a`，33.1%）／`7.88 MB`（`x86_64`，36.7%，按 1e6 字节计），可读安装占用少 `24,768 KB`（`13,316 KB` vs `38,084 KB`，因 MAUI 解压 `.so`），冷启动首绘与输入中位数快 `187–196 ms`，SQLite 往返快一倍以上（`41.0 ms` vs `88.2 ms`），空闲与峰值 PSS 内存分别少 `48,252 KB`（`47.1 MiB`）与 `55,842 KB`（`54.5 MiB`）；且无需额外处理 MAUI Android `InvokeDotNet` 请求头非 ASCII 编码限制。
