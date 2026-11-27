# M4-R 同版本双端候选包

持有人 `pc-m1p-7c3a91`。版本 **0.1.2**，与 `package.json`、`src-tauri/Cargo.toml` 和 Tauri 配置一致。副本和摘要在 [output/m4-r](../../output/m4-r/manifest.json)。

## 构建命令

在主工作区 `E:\wweiyi\Project\Software\professor_chat`：

```text
pnpm type
pnpm lint
pnpm run build:windows
```

Android 需要本机 SDK。默认 `GRADLE_USER_HOME`（`E:\dev\gradle`）下载 Gradle 9.6.1 时 10 秒超时。成功的一次把 Gradle 用户目录指到已经有发行包缓存的目录：

```text
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:GRADLE_USER_HOME = "C:\Users\wweiyi\.gradle"
pnpm run build:android
```

`build:windows` 是 `tauri build --bundles nsis`。`build:android` 是 `tauri android build --target aarch64 --apk`。两者都先执行 `pnpm run build:ui`。

## 环境

- Windows 10.0.26200，Node v24.14.1
- rustc/cargo 1.96.0，目标含 `x86_64-pc-windows-msvc` 和 `aarch64-linux-android`
- OpenJDK Corretto 21.0.10
- Android SDK `C:\Users\wweiyi\AppData\Local\Android\Sdk`，NDK 28.2.13676358
- 构建前 `pnpm type` 和 `pnpm lint` 通过

## 产物

| 平台 | 文件 | 字节 | SHA-256 |
| --- | --- | --- | --- |
| Windows x64 NSIS | `output/m4-r/Professor-Chat_0.1.2_x64-setup.exe` | 5,572,723 | `22c5d3887972c926ae9e587d6e51323262ec862c77a89dd801ad872d80860220` |
| Android arm64-v8a | `output/m4-r/Professor-Chat_0.1.2_arm64-release-unsigned.apk` | 23,092,606 | `f1d49668327f452da65e64429eaa35b7cefb47bb5c442a0230d356dbb689e513` |

Windows 原始安装包在 `src-tauri/target/release/bundle/nsis/Professor Chat_0.1.2_x64-setup.exe`。Android 命令打印的 APK 在 `src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk`。包内原生库只有 `lib/arm64-v8a/libapp_lib.so`。两份副本的摘要与原始产物一致。

Rust 编译有两条未使用 Windows 关闭回调的警告，没有失败。Android 包没有使用发布签名。

## 给 FINAL

两端候选包都是 0.1.2。Windows 用上面的 NSIS 安装。Android 需要先签名或用调试安装方式侧载这份未签名 APK，再按主计划第 7 节记录真机结果。共享 SQLite 和凭据迁移如果仍未接到现有 IndexedDB 入口，验收时标明对应用例未接入。
