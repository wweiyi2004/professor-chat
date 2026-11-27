# M4-WQA Windows 与浏览器验收

## 运行方式

- 项目根运行 `node scripts/check_image_chart_ui.mjs`。脚本临时打包真实应用组件，使用独立 Edge 配置、IndexedDB 和本地 HTTP 模拟协议。结果写到 `output/coverage/windows/browser-evidence.json`。
- 从项目根运行 `node scripts/check_windows_candidate.mjs <Windows NSIS 文件>`。需要 Windows WebView2、Node 与 PATH 中的 7-Zip。验收从安装包提取的原始程序启动，候选支持临时 appData 标记后才允许启动。单独的 WebView2 配置、SQLite 与凭据命名空间和真实用户数据隔离，凭据清理仅针对本次写入。
- Windows 用例在 `output/coverage/windows/candidate-result.json` 记录确切安装包与 EXE SHA-256、系统与 WebView2 版本、输入及断言结果。浏览器证据和原生 EXE 证据分别记录。

## 浏览器实测

- Edge 155 已通过。用户从输入框打开图像工作室，使用内置模板并保存自定义模板。首次出图建立会话，从结果发起修改可同时查看原件与新图。仅生成服务隐藏修改入口。
- 同会话继续文字，使用第二模型重答并保留两个分支。重新加载后从实际本地存储打开；v2 归档恢复后仍可加载自定义模板并用恢复的原图再次修改。
- 项目 CSV 通过界面绘图，能查看原始测量值。归档保留 PNG、CSV 原件和来源关联。真实应用的 UI 与存储通过，本地 HTTP 夹具仅替换浏览器预览的网络传输。
- 外观设置选择 IBM Plex Mono 后，浏览器加载对应的内置 Latin 字体面及 17,544 字节 WOFF2 原件。首批包发现字体文件未被界面引用，已登记到应用 CSS。

## 实测边界

- 此 Windows Home 用户与现有应用共享安装注册信息。提取同一 NSIS 的原始程序验证运行与旧数据迁移。Windows 安装向导、注册、旧安装器原地覆盖和物理资源管理器拖放须在隔离用户或虚拟机补验。
- 模型、图像、检索与 MCP 的协议响应使用本地夹具。真实账号与余额结果需要外部凭据。Android 设备操作另见 M4-QA。

## 首批 Windows 包

原生 WebView2 155 的第一轮完整验收在 0.1.4 NSIS `22442e3a4936f4fecf7c4a200ad0cf8bbfa5a8fd5caf0c9cfe5c3e61b44e0057` 上完成。旧数据迁移、命令后的保存状态、两分支与共享附件、图像修改、指定 PDF 页、CSV 图表、MCP 事务、窗口生命周期、字体以及归档通过。实测暴露的 Messages 用量和 Responses 思考摘要缺陷由 M4-PROTO 修复，见首批记录。

## 最终 Windows 候选

- Windows 11 家庭版 x64，内部版本 26200，WebView2 155。使用 0.1.4 NSIS `93d52d95bc7af1a177e3304f302b0c62fdcf97e3d59efd3ee24b2d048b5e365e`。脚本退出码 0，25 项全部通过。 [实测 JSON](../../output/coverage/windows/candidate-result.json)
- Messages 在缺省缓存字段时仍保留 21 输入和 34 输出 token。Responses 保存思考摘要、正文及 9 输出 token。Chat Completions、鉴权、拒绝、输出上限、流内错误、断流和手动停止均通过。真实键盘事件确认 Shift+Enter 换行和 Enter 提交。
- 旧历史、选中版本及附件从兼容 IndexedDB 迁移到 SQLite WAL。Windows Credential Manager 空命名空间验证凭据迁移、读写及清理，模拟余额为 42.50。窗口最小化期间持续收流，正常退出与异常终止均保留已收片段。
- 第 2 页资料可加入提问，原件和冻结摘录保持关联。确认的 Markdown 记忆写入 appData，恢复副本独立重建。CSV 测量三行保留原列及单位和来源。文档 MCP 模拟编辑首次失败后在第二次完成，同一写入在重启后没有重复执行。 [CSV 图表](../../output/coverage/windows/csv-derived-plot.png)
- 会话图像原件与修改结果同时显示，PNG 和来源随 v2 工作区恢复。v2 归档 86,172 字节，基线 ZIP 21,346 字节，诊断 975 字节。损坏归档保留原工作区，归档中无测试凭据。 [图像对照](../../output/coverage/windows/image-comparison.png)
- WebView 离线首次可输入耗时 2,063 ms。内置 IBM Plex Mono 拉丁字体实际加载 17,544 字节。候选含 21 个 WOFF2 共 277,336 字节及 20 个 WOFF 共 303,116 字节。在线安装 24,543,332 字节的思源宋体，缓存离线启动到可输入耗时 640 ms。移除当前字体后回退到系统字体。
