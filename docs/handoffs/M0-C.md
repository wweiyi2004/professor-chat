# M0 宿主对照共用输入

主工作区 `E:\wweiyi\Project\Software\professor_chat` 在 2026-11-20 无 Git 元数据。[源码基线清单](../../output/host-benchmark/baseline-manifest.json)记录了 234 个文件的相对路径、字节数和 SHA-256，覆盖 `src/`、Tauri Rust 与 Android 工程、图标、构建配置和依赖锁文件。清单 SHA-256 为 `e4540a11ab9c06d118060e3e739422c1d4261bbeb5285c91d0f842fa82c7ad66`。

## M0-W、M0-A 共用前端和样例

运行 `node preview/host-benchmark/build.mjs` 构建 Release UI。四个原型均从同一次产物复制 [output/host-benchmark/ui](../../output/host-benchmark/ui) 的全部文件并保留目录层次。从本地加载 `index.html`。把各宿主的桥接胶水放在宿主专属入口，保留共用文件的字节。构建输出的 [UI 文件清单](../../output/host-benchmark/ui-manifest.json)记录每份资源的摘要，汇总时记录其自身的 SHA-256。此构建使用项目现有 React、Rspack、Markdown 和 KaTeX，输出独立于产品 `dist/`。

[固定样例](../../preview/host-benchmark/fixture.ts)为 `paper-review-v1`，含 24 轮主分支和第 12 轮的另一个回答，共 49 行。正常回放 77 帧，包含思考、正文、论文第 6 页引用、用量、18 组公式及表格和正常结束。服务错误和断流样例各 4 帧，均保留正文与引用。数据全在本地。

## 两种宿主的接线

页面挂载后会设置 `window.professorChatBenchmark` 并触发 `professor-chat-benchmark-ready`。宿主胶水若先运行，监听该事件。若后运行，检测对象并直接调用 `attach`。接口定义和页面逻辑见 [main.tsx](../../preview/host-benchmark/main.tsx)。

- `attach({ seedAndRead, startReplay })` 注入两个返回 Promise 的原生调用。Tauri 和 MAUI 可用各自的消息机制包装。页面本地入口限定为这两个调用。
- `seedAndRead({ fixtureId, rows })` 在应用私有目录中打开 SQLite 文件。表约定为 `history(fixture_id TEXT NOT NULL, position INTEGER NOT NULL, id TEXT NOT NULL, parent_id TEXT, role TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(fixture_id, position))`。数据库首次使用时建表。每次回放，在一个事务内清掉当前 `fixture_id` 的已有行并按输入顺序插入样例，从 0 开始记录 `position`。提交后按 `position` 升序查询同一 `fixture_id`，返回查询行组成的数组，字段为 `id`、`parentId`、`role`、`body`，首行父节点保持 JSON `null`。
- `startReplay({ runId, intervalMs, frames })` 由原生调度计时。使用单调时间，启动后经过第一个 50 ms 发送第 0 帧，随后按 50 ms 间隔保持顺序。每帧调用 `window.professorChatBenchmark.emit(runId, seq, wire)`，其中 `seq` 是从 0 开始的下标，`wire` 是 `frames[seq]` 的原始字符串。调用可在回放启动后立即 resolve。保留原字符串可由页面检测跳帧、重排和传输变化。
- 页面通过 `#normal`、`#failed` 和 `#interrupted` 启动回放。每次回放后从 `#report` 读取 JSON。正常结束为 `completed/end_turn`，服务错误为 `failed/fixture_overloaded`，断流为 `interrupted/connection_lost`。三个场景均应有正文与 `paper-a` 第 6 页引用。第 12 轮分支按钮应能显示另一回答并返回主分支。

## 测量和交接

Windows 统一 CPU 架构和 WebView2 分发方式，Android 统一 ABI 和侧载安装形式。计划项使用 Tauri 2 和 MAUI 11。记录操作系统、设备型号与 CPU、RAM、屏幕刷新率、供电状态、WebView 版本、宿主/工具链版本、Release 优化选项、包版本、ABI 与安装命令。每个设备的 Tauri 和 MAUI 使用同样的窗口或旋转状态、测试方式、SQLite 环境和测试设备。

| 指标 | 测量与提交字段 |
| --- | --- |
| 下载和安装体积 | 安装包字节、额外运行时下载字节、安装后文件占用。另记共用前端、原生库、运行时字节，注明统计路径和是否压缩。 |
| 首次与冷启动 | 首次安装后记录 1 次。冷启动至少 10 次，每次确认应用及其专属 WebView 进程退出，保留已安装数据。提交原始样本、中位数和 P90。记录同一时间基准的进程启动和 WebView 导航触发时间，报告原生启动到首绘和输入可用。页面 `startup().firstContentfulPaintMs` 从页面导航计时，需加上启动至导航的耗时。输入探针使用自动化重复尝试聚焦并键入单个 `x`，记录尝试频率，页面 `startup().firstInputMs` 为首次收到该字符的导航后时间。FCP 缺失时记录测量失败及原因。 |
| 流畅度 | 页面可用后运行正常回放至少 5 次，提交各次 JSON。 `firstTextVisibleMs` 从第一段正文到进入视口并经历一个渲染机会。滚动由页面每帧推进 12 个 CSS 像素，从首段可见后到终止帧，提交 `scrollFrameCount`、`scrollFrameMedianMs` 与 `scrollFrameP95Ms`。分位数用最近秩法。 |
| 内存 | 提交空闲页面与正常回放中的峰值，含应用及属于它的 WebView 进程。同平台、同指标、同采样频率。Windows 可用私有工作集，Android 可用 PSS，报告记录进程组及采样命令。 |
| SQLite 与状态 | 提交 `sqliteRoundTripMs` 与 3 种回放报告，分别记录主分支与备用回答切换、两种异常保留正文和引用。 |

本机开工检查为 Node 24.14.1、.NET SDK 8.0.420/9.0.311、MAUI Android 9.0.120，ADB 设备列表为空。M0-C 收齐 M0-W 与 M0-A 的同口径 Release 报告后，按 [Plan.md §2.3](../../Plan.md#23-体积与运行速度如何比较)在本文件补记两端体积差（MB）、延迟差（ms）、波动和宿主结论。Android 的真机最终验收按原计划在双端候选包完备后执行。

## 局部检查

- `pnpm exec tsc -p preview/host-benchmark/tsconfig.json` 和 `pnpm exec oxlint preview/host-benchmark` 通过。Release UI 共 150 个文件、4,149,828 字节，资源清单 SHA-256 为 `2819471d8d1c26c947f653e4f968f9ea89a2ae5c147187a0f7bcd35844a46ae7`。
- `node preview/host-benchmark/smoke.mjs` 用本机 Edge 加载离线页面和内存模拟桥，验证首绘与真实输入事件、77/4/4 帧回放、18 个公式和表格、分支切换，以及异常时保留正文和第 6 页引用。此检查仅覆盖前端和桥接契约，报告中的时间来自浏览器模拟桥。原生 SQLite 与宿主性能由 M0-W 和 M0-A 采样。

## Windows 已集成

已核对 [M0-W Windows 对照](M0-W.md)的两份 x64 Release 安装包和原始 JSON。Tauri 比 MAUI 少下载 78.16 MB，冷启动首绘中位数分别为 510.6 ms 和 885.6 ms，输入中位数分别为 472.8 ms 和 892.7 ms。首段正文可见分别为 5.2 ms 和 6.4 ms，两个回放区间有重叠。两边滚动帧耗时中位数与 P95 的中位数均为 6.1 / 6.2 ms。

主工作区已具备 Android 的两种宿主 Release APK。四份 APK 的字节数和 SHA-256 与打包报告一致，Android 构建输入的 150 个前端文件与共用清单逐一匹配（MAUI 修复中文桥接与自动注入后重编了 `x86_64` 与 `arm64-v8a` 两份 APK）。

| Android ABI | Tauri 下载字节 | MAUI 下载字节 | 差额（1e6 字节计） |
| --- | ---: | ---: | ---: |
| `x86_64` | 13,609,211 | 21,484,990 | 7.88 MB |
| `arm64-v8a` | 14,092,542 | 21,071,324 | 6.98 MB |

## Android 已集成与双端宿主选型结论

已核对 [M0-A Android 对照](m0-a.md)的四份已签名 Release APK 及 Android 15（API 35 `x86_64` 模拟器，同一设备同口径）10 次冷启动、5 次正常回放与 2 次异常回放实测数据（[summary.json](../../output/host-android/summary.json)）：

- **体积与占用**：Android `arm64-v8a` 下载包 Tauri 为 `14.09 MB`、MAUI 为 `21.07 MB`（Tauri 小 `6.98 MB`）；`x86_64` 模拟器安装后可读磁盘占用 Tauri 为 `13,316 KB`、MAUI 为 `38,084 KB`（Tauri 少 `24,768 KB`，因 MAUI 设置 `extractNativeLibs=true` 需额外解压 CoreCLR/SQLite 等 `.so`）。Windows x64 下载包 Tauri 为 `4.31 MB`、MAUI 为 `82.48 MB`（Tauri 小 `78.16 MB`），安装后文件占用 `12.16 MB` vs `313.22 MB`。
- **冷启动与波动**：Android 冷启动至首绘中位数 / P90 Tauri 为 `2659.3 / 2878.9 ms`（范围 `2151.8–2909.9 ms`），MAUI 为 `2846.7 / 2946.6 ms`（范围 `2741.6–3314.0 ms`），Tauri 快 `187.4 ms`；冷启动至输入可用中位数 / P90 为 `2345.7 / 2741.1 ms` vs `2541.4 / 2916.2 ms`（Tauri 快 `195.7 ms`）。Windows 冷启动首绘中位数 / P90 Tauri 为 `510.6 / 526.8 ms`（范围 `498.4–528.5 ms`），MAUI 为 `885.6 / 981.8 ms`（范围 `867.2–995.1 ms`），Tauri 快 `375.0 ms`；输入中位数为 `472.8 ms` vs `892.7 ms`（Tauri 快 `419.9 ms`）。
- **SQLite、流畅度与内存**：Android SQLite 往返中位数 Tauri `41.0 ms`（`32.6–87.8 ms`）快于 MAUI `88.2 ms`（`78.6–263.9 ms`），差额 `-47.2 ms`；Windows SQLite 中位数为 `12.2 ms` vs `15.0 ms`。Android 首段正文可见中位数 Tauri `46.3 ms`（`38.6–58.7 ms`）与 MAUI `48.7 ms`（`20.4–70.7 ms`）波动区间重叠；两端滚动帧耗时中位数均为 `16.7 ms`（60 Hz 满帧），P95 中位数 Tauri `33.4 ms` 优于 MAUI `50.0 ms`。Windows 两端滚动帧耗时中位数 / P95 均为 `6.1 / 6.2 ms`。内存方面，Android 专有进程组（主进程 + 隔离 WebView 渲染器）空闲 PSS 中位数与峰值 Tauri 为 `123,951 / 188,187 KB`，MAUI 为 `172,203 / 244,029 KB`（Tauri 分别少 `48,252 KB` 与 `55,842 KB`）；Windows 空闲与峰值私有工作集 Tauri 为 `115.9 / 253.0 MB`，MAUI 为 `190.5 / 334.5 MB`（Tauri 分别少 `74.6 MB` 与 `81.5 MB`）。
- **桥接与协议工程约束**：MAUI 11 Android `HybridWebView.InvokeDotNet` 经 HTTP 请求头 `X-Maui-Request-Body` 传参，遇到中文需额外做 ASCII `\uXXXX` 转义且受限于请求头长度上限；Tauri Channel 与命令基于标准 IPC / JNI 通道直接传输 UTF-8 JSON，无请求头字符集或长度限制。

**宿主结论**：依据 [Plan.md §2.3](../../Plan.md#23-体积与运行速度如何比较) 选型标准（“若一个方案在两端都更小，且交互指标在重复测量的波动范围内持平或更好，优先采用该方案”），Tauri 2 在 Windows 与 Android 两端安装包与安装占用均显著更小、内存更低、冷启动与 SQLite 往返更快，且交互帧率在两平台持平或更优。**正式选定 Tauri 2 / Rust 作为 Professor Chat 的产品共享核心与跨平台宿主**（Android 端以 Kotlin 接入前台服务、分享与通知等平台能力，Windows 端继续基于现有 [src-tauri](../../src-tauri) 工程推进 M1–M4）。Android 真机最终验收在 M0–M4 全部实现并生成同版本双端候选包后统一执行。
