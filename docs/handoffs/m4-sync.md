# 原生会话同步与生成恢复

- Windows、Android 使用 SQLite 即时事务提交发送命令、会话树（含新问题和回答）、生成任务和附件引用。附件先在暂存区写入，事务确认后才成为正式文件。重复命令获得第一次的会话、回答和修订号，附件失败和无效回答会回滚。
- 会话记录每次写入时更新独立修订行，提交后发出 `chat-session-revised`，包含工作区、会话 ID 和修订号。删除保留修订标记。订阅方使用同一 SQLite 查询读取记录及对应修订号。重开浏览器级页面也有 IndexedDB 的命令与修订事务。
- 一个宿主进程只在第一次打开工作区 SQLite 时恢复中断任务。恢复保留已提交正文，原先正在接收的回答变更为 `interrupted`。进程保留而 Activity 或 WebView 重建时，前端重新订阅并稍后重放原生成流。
- Android 由宿主读取三协议响应，按工作区、task ID 保存流日志。应用连接断开后任务仍接受响应。Activity 保留 Wry 逻辑窗口 ID 并重建原生 WebView，React 使用日志的初始回答块和字节零位置重放。全进程退出后，冷启从留下的日志和数据库恢复。确认最终回答落盘后删除日志。超时和通知栏停止直达 Rust 取消，前台服务完成通知携带原任务的会话和回答 ID。日志是临时恢复数据，排除在 Android 备份外。
- 已确认记忆以 SQLite 工作区快照为来源，在应用数据的 `workspace-originals/live` 或独立副本目录写入 UTF-8 Markdown。SQLite 记录规范化相对路径，已确认条目以外的文件会在下一次同步时移除。文件写入问题留待下次工作区读写重试，备份恢复后的副本也按自身快照生成原件。
- Windows 候选验收可在受控临时目录保存原生数据。目录必须是当前临时根下已存在的绝对子目录，包含正文为 `professor-chat-qa-v1` 的 `.professor-chat-qa`。使用 `PROFESSOR_CHAT_QA_DATA_DIR` 时，需另指定 WebView2 临时用户数据目录。

## 验证

- 隔离 Windows 构建用 `cargo test --locked --offline --lib` 通过 11 项测试。新增覆盖发送原子性、ID 去重、附件事务回滚、同进程修订读写、模拟冷进程重新打开后中断和正文保留、Messages／Chat Completions／Responses 三组 SSE 完整终止帧、记忆原件字节与工作区隔离，以及解除文件冲突后重试。
- 隔离 `cargo check --offline --target x86_64-linux-android` 成功。Kotlin `:app:compileUniversalDebugKotlin` 在隔离工程经缓存的 Gradle 9.6.1 成功。
- 实装后的 Activity 销毁与同 PID 重建、通知交互、系统终止与新 PID 启动分别由 M4-QA 在 0.1.4 候选验证。
