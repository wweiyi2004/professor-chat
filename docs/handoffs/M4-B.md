# M4-B v2 工作区备份

持有人 `pc-m1p-7c3a91`。主工作区 `E:\wweiyi\Project\Software\professor_chat`。本模块只定义和校验归档，不替换当前历史 ZIP 的导入入口，也不写入正在使用的会话库。

## 格式

`src/services/backup/workspace.ts` 写出的 ZIP 以 `workspace.json` 开头。`format` 为 `professor-chat-workspace`，`version` 为 2。随后是 `sessions.json`、`projects.json`、`presets.json`、`images.json`，可选 `appearance.json`，以及 `images/files/{assetId}` 原件。

归档包含项目、默认指令、已确认记忆、会话全部消息分支、会话指令和回答上的指令快照、自定义预设、外观选项，以及生成图的服务 ID、模型、提示词、尺寸和 `sourceAssetId`。样例里一张原图对应两次修改。不含 API Key、口令或其他凭据字段；发现 `apiKey`、`secret`、`password`、`token`、`credential`、`authorization` 会拒绝打包和读取。

`classifyArchive` 把现有历史 ZIP（首个条目 `manifest.json` 且 `export_format_version` 为 3）标为 `baseline`。基线导入仍走 `src/services/chat/history/`。缺原件时的文件名和可用状态继续由该导入器处理。v2 读取不会把基线 ZIP 当成工作区。

## 恢复和损坏

`readWorkspace` 校验分支父节点、选中子节点、项目引用、改图原图和原件 SHA-256。失败时抛出 `WorkspaceError`：

| code | 含义 |
| --- | --- |
| `damaged` | ZIP 无法读取、JSON 不完整或字段不合法 |
| `unsupported` | 工作区格式版本不是 2 |
| `missing-file` | 记录指向的原件缺失或摘要不符 |
| `secret` | 归档含凭据字段 |
| `link` | 项目、消息分支或原图引用接不上 |

读取失败不修改调用方持有的当前工作区。`openWorkspaceCopy` 返回独立副本，确认后再打开。

## 局部检查

`oxlint src/services/backup` 通过。仅编译 `src/services/backup` 及其 ZIP 依赖后执行 `services/backup/checkWorkspace.js`，退出码 0。覆盖往返、双分支、两次改图、截断归档、缺原件、断链、凭据字段和基线 ZIP 识别。全项目 `pnpm type` 目前停在 `src/services/tools` 的未完成文件，该目录由 M3-T 持有，本模块没有改它。

## 下游

- 设置里的恢复入口调用 `classifyArchive`。`baseline` 交给现有历史导入；`workspace` 先 `readWorkspace` 预览，再 `openWorkspaceCopy`。任何错误都留下当前工作区。
- M2-D 把项目 ID、默认指令和记忆填进 `projects`。会话用 `projectId` 关联。
- M2-I 的 `ImageRecord` 对应这里的 `images` 加 `files`。恢复时同时保留 `assetId` 和 `recipe.sourceAssetId`。
- M1-U 的自定义预设和外观设置分别放入 `presets` 与 `appearance`。会话指令放在会话和对应回答上。
- 凭据继续只存在系统凭据库，不进入这份 ZIP。
