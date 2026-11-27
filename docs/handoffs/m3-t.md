# M3-T 搜索、MCP 与文档工具

会话 `Kimi-Atlas`。主工作区 `E:\wweiyi\Project\Software\professor_chat`。实现位于 `src/services/tools/`，未修改界面、宿主、共享聊天类型或其他任务文件。

## 已交付

- `web.ts`：`runWebSearch` / `readWebPage` 通过注入的 `WebToolTransport` 搜索和读取网页，输出现有 `server_tool_use`、`web_search_tool_result`、`web_fetch_tool_result`，可直接进入消息块与来源面板。校验 HTTP(S)、响应大小、MIME、URL 去重和取消；HTML 去除脚本、样式与标题重复。
- `mcp.ts`：`McpClient.connect` 完成 initialize 与 initialized 通知；`listTools` 支持分页发现；`callTool` 校验 JSON-RPC ID、文本和资源内容，保留结构化结果。普通响应上限 8 MiB，文档调用可显式提高。
- `runner.ts`：`ToolTaskRunner` 提供步骤数/尝试数预算、单步重试、稳定幂等键和步骤快照。HTTP 408、429、5xx 与网络 `TypeError` 可重试，参数和协议错误默认不可重试。`ToolTaskJournal` 的原子 claim、30 秒租约、续期和属主校验避免并发运行器重复执行；终态成功或失败重复投递均返回原结果。崩溃留下的 running 尝试恢复时不额外消耗预算。
- `documents.ts`：`runDocumentOperation` 以 `document.edit` / `document.convert` 修改表格和转换 PDF、Office、Markdown、文本、CSV。原件不变，结果经 `DocumentAssets.commit` 保存为独立 `doc-edit` / `doc-convert` 派生件，保留 `sourceAssetId`、目标格式、命令 ID 和项目/会话作用域。源文件上限 32 MiB，结果上限 64 MiB；Base64、扩展名和规范化 MIME 均校验。已完成命令不读取原件，直接返回日志中的派生结果。

## 局部检查

以下均在最终格式化后的源码上通过：

- `pnpm type`
- `pnpm lint`，0 warning / 0 error
- `pnpm exec oxfmt --check src/services/tools`
- 编译并执行 `checkTools.js`、`checkMcp.js`、`checkRunner.js`、`checkDocuments.js`、`checkReliability.js`，全部退出码 0。
- `pnpm exec rspack build -c rspack.config.ts --node-env production --output-path output/m3-t-check/dist`，Rspack 成功。

断言覆盖搜索与网页来源、MCP 初始化/发现/调用、取消信号、预算、重试同幂等键、跨运行器恢复、两个并发运行器只执行一次、永久失败不重跑、503 重试、原件不可读时完成命令恢复、CSV MIME 参数、7 MiB MCP 文档响应、表格编辑、格式转换及不重复提交素材。

## 下游接入

- **宿主 / M1-C。** 用产品网络栈实现 `WebToolTransport` 和 `McpTransport`，所有请求传递原 `AbortSignal`；授权头只在宿主内按服务配置注入，不进入日志或备份。MCP 工具调用在 `_meta['idempotency-key']` 收到 `${commandId}:${step.id}`；远端必须按该键去重，才能在“远端已写入但本地响应/日志丢失”时避免重复副作用。
- **M1-C / SQLite。** 实现 `ToolTaskJournal`：`command_id` 唯一，claim/renew/write/release 必须以 owner 和 expires_at 做原子条件更新；租约过期才允许另一运行器恢复。直接内存 `structuredClone` 只用于开发回放，不是产品持久化。任务日志需随工作区恢复，否则恢复后无法识别已完成命令。
- **M2-D。** 实现 `DocumentAssets.read/commit`。commit 必须在同一事务内写文件和素材记录，并对 `(scope, commandId)` 建唯一约束；重复提交返回已存在派生件。可映射到 `ProjectWorkspaceStore.importAsset` 的 `sourceAssetId`、`derivation.kind` 和 `params.targetFormat`，不要覆盖原资产。跨项目/普通会话作用域必须继续隔离。
- **M1-U / 消息与来源。** 搜索和网页结果可追加到 `AssistantMessage.blocks`；现有 `useReplyView` / `SearchPanel` 消费搜索结果。MCP 任务快照提供步骤名、attempts、状态和错误，可据此渲染工具步骤与重试状态。文档返回的 assetId 交给现有附件打开/保存入口。
- **M4-B。** 备份并恢复任务日志、派生件 `sourceAssetId`、`doc-edit` / `doc-convert`、目标格式和命令 ID；凭据不进入备份。

## 边界与后续小项

当前仅本机模拟回放，尚未连接真实搜索后端、文档 MCP、SQLite 或产品 UI；最终双端验收仍需真实/模拟宿主端到端接线。

审查后暂留的非阻断项：搜索 `maxResults` 尚未拒绝 NaN/小数；幂等键拼接可对含冒号 ID 做无碰撞编码；MCP 协议版本、capabilities 与 inputSchema 可更严格；initialized 通知响应后的取消可再检查；网页旧编码 charset/meta 尚未解码。这些不影响已覆盖样例，但接入真实服务时宜继续收紧。
