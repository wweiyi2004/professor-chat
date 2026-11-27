# M0-W Windows 宿主对照

会话 `pc-9e0f1ee6b2b4` 使用 [M0-C 同一前端清单](../../output/host-benchmark/ui-manifest.json)与 `paper-review-v1` 数据。两个原型的版本为 `0.1.2`，架构为 x64，窗口为 960 × 740。原型源代码独立位于 [preview/host-windows](../../preview/host-windows)。

- Tauri 2.12.7 在 Rust Release 二进制中嵌入共用资源，通过命令读写 SQLite，按单调时间在原生线程中定时回放，通过 Tauri Channel 向页面推送。
- MAUI Controls 11.0.10 通过 HybridWebView 加载同一目录的资源，发布时携带 .NET 和 Windows App SDK 运行时。通过 HybridWebView 调用 C# 读写 SQLite，使用单调计时器调度回放并向页面推送。
- 两端采用共用合同规定的 SQLite 表、插入顺序、事务和查询。Tauri 使用 rusqlite 的内置 SQLite，MAUI 使用 Microsoft.Data.Sqlite 的 e_sqlite3。

## 复现

在主工作区运行以下命令，前置条件是 [M0-C 共用前端](M0-C.md)、Rust MSVC x64、.NET 11.0.100 和对应的 `maui-windows` 工作负载。NSIS 脚本使用本机 Tauri 工具缓存中的 `makensis.exe`。Windows 通过系统 Evergreen WebView2 运行两个原型。[.NET 11 SDK](https://dotnet.microsoft.com/en-us/download/dotnet/11.0) · [WebView2 分发选项](https://developer.microsoft.com/en-us/microsoft-edge/webview2/#download-section)

```powershell
$env:CARGO_TARGET_DIR = Join-Path (Get-Location) 'output/host-windows/tauri-target-clean'
cargo build --locked -j 4 --release --target x86_64-pc-windows-msvc --features custom-protocol --manifest-path preview/host-windows/tauri/Cargo.toml
$sdk = 'output/host-windows/sdk/dotnet.exe'
& $sdk publish preview/host-windows/maui/ProfessorChatBenchmarkMaui.csproj -c Release --artifacts-path output/host-windows/maui-artifacts -o output/host-windows/maui-publish -p:RestoreSources=https://api.nuget.org/v3/index.json -p:DisableImplicitLibraryPacksFolder=true
powershell -NoProfile -File preview/host-windows/package.ps1
node preview/host-windows/measure.mjs Tauri
node preview/host-windows/measure.mjs MAUI
```

测试环境为 Lenovo 83DG、i7-14700HX、34,124,718,080 字节 RAM、Windows 11 家庭中文版 10.0.26200，屏幕 2560 × 1600、165 Hz，电源方案为平衡、接通电源。共享 Evergreen WebView2 为 155.0.4283.45，其版本目录中文件共 910,478,761 字节。当前机器的额外 WebView2 下载为 0。缺少 WebView2 的设备可使用同一 Microsoft 分发入口。本次下载并验证签名的在线引导程序为 1,826,528 字节，后续运行时流量由目标设备的安装情况决定。

## 测量口径

两个安装包都采用 NSIS 3.13 和 LZMA 压缩，单用户侧载。安装占用是安装目录普通文件长度之和。Tauri 的 Release EXE 为 12,158,976 字节，含原生代码和嵌入资源。两端共享前端的原始长度为 4,149,828 字节。对 MAUI 发布目录按 PE 的 CLR 标志拆分，原生 PE 135,878,064 字节、托管 PE 168,557,192 字节、其余元数据和资源 4,632,053 字节，另计共用前端。MAUI 中的 150 个前端文件均与共用清单的 SHA-256 一致。SQLite 版本分别为 Tauri 3.51.1、MAUI 3.53.4。

脚本用专属 WebView 数据目录记录首次启动，此后保留该目录并结束应用测试进程树再重启。计时从本地启动请求到 FCP 或聚焦后实际写入探针字符，自动化最多间隔约 100 ms 发现导航和可编辑元素。内存以约 500 ms 间隔加上查询耗时，采样应用及所属 WebView2 进程私有工作集。滚动与首段正文按 [共用测量口径](M0-C.md)记录。首次启动使用新 WebView 配置目录，Windows 系统缓存来自现有测试机。

Tauri 和 MAUI 的单次原生冒烟均通过，验证了 49 行中文历史的 SQLite 往返、正常回放的 18 个公式和表格、主分支到第 12 轮另一回答的切换、服务错误与断流后的正文及第 6 页引用。MAUI 的桥接调用使用 UTF-8 JSON 的 Base64 表示传入参数，在原生端还原为 UTF-8 后解析。

## Windows Release 结果

每个宿主从安装目录运行 1 次首次启动、10 次冷启动、5 次正常回放、1 次服务错误和 1 次断流。下表的 MB 采用 1,000,000 字节。耗时均为毫秒。

| 指标 | Tauri | MAUI |
| --- | ---: | ---: |
| 下载包字节 | 4,314,902 | 82,477,299 |
| 安装文件字节 | 12,160,062 | 313,217,137 |
| 首次首绘 / 输入 | 667.7 / 591.8 | 1137.7 / 1078.8 |
| 冷启动至首绘中位数 / P90 | 510.6 / 526.8 | 885.6 / 981.8 |
| 冷启动至输入中位数 / P90 | 472.8 / 495.1 | 892.7 / 921.8 |
| 首段正文可见中位数（范围） | 5.2（2.4–5.8） | 6.4（3.6–8.5） |
| 滚动帧耗时中位数 / P95 的中位数 | 6.1 / 6.2 | 6.1 / 6.2 |
| SQLite 往返中位数（范围） | 12.2（10.9–13.3） | 15.0（13.7–71.2） |
| 空闲私有工作集中位数 / 回放峰值 MB | 115.9 / 253.0 | 190.5 / 334.5 |

- Tauri 安装包 SHA-256 为 `7f211fb0146db5c90f159c0ec1592d3f0d82acaa79ae31120b876918e8818dd5`。[安装包](../../output/host-windows/ProfessorChatBenchmark-Tauri-0.1.2-x64.exe) · [原始测量](../../output/host-windows/Tauri-measurements.json)
- MAUI 安装包 SHA-256 为 `5312d478b595f07625c33deb35cc2766079533563464f8dada551dabca00eeab`。[安装包](../../output/host-windows/ProfessorChatBenchmark-MAUI-0.1.2-x64.exe) · [原始测量](../../output/host-windows/MAUI-measurements.json)

两份安装包实测 SHA-256 与打包记录一致，安装后的主 EXE 或程序集与 Release 产物一致。脚本验证了回放和分支行为，桥接 JavaScript 通过 Oxlint，Rust 通过格式检查。M0-C 可用本表与 Android 数据合并。Windows 上 Tauri 下载少 78.16 MB，冷首绘中位数快 375.0 ms，冷首绘样本区间分别为 498.4–528.5 ms 和 867.2–995.1 ms。以本批样本看，两种宿主的滚动帧耗时接近。
