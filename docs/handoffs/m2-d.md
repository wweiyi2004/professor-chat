# M2-D 项目资料、解析、预算与记忆交接

会话 `pc-m0a-8f4b21`。本阶段在 [src/services/project](file:///e:/wweiyi/Project/Software/professor_chat/src/services/project/index.ts) 实现项目隔离工作区、多格式本地解析、页码/工作表/幻灯片/行号定位引用、单轮上下文预算与临时压缩、全局与项目已确认 Markdown 记忆、跨会话与资料全文检索、大纲生成及当前分支 Markdown 导出。

## 已实现

- [types.ts](file:///e:/wweiyi/Project/Software/professor_chat/src/services/project/types.ts)：定义 `ProjectRecord`、`ProjectSessionMeta`、`ProjectAsset`、`AssetLocator`（`pdf` / `sheet` / `slide` / `text`）、`AssetDerivation`、`RemoteFileBinding`、`MemoryEntry`、`SearchHit`、`OutlineNode`、`TurnContextPlan`。
- [parsers.ts](file:///e:/wweiyi/Project/Software/professor_chat/src/services/project/parsers.ts)：基于现有依赖 `fflate` 实现纯本地离线解析，不增加外部依赖：
  - **PDF**：解析 `%PDF-` 页面对象与未压缩 / `FlateDecode` 内容流，提取按 1-based 页码分段的文本与首行目录，生成 `PdfLocator { kind: 'pdf', page, section }`；检测到页面存在但无可提取文字层时标为 `parseStatus: 'image-only'` 并给出可读提示。
  - **Word（`.docx`）**：读取 `word/document.xml`，按 `Heading1..6` 提取结构化大纲与 `TextLocator`。
  - **Excel（`.xlsx`）**：解析 `workbook.xml`、`.rels`、`sharedStrings.xml` 与 `sheet*.xml`，按工作表分块生成 `SheetLocator { sheetName, sheetIndex, rowStart, rowEnd }`。
  - **PowerPoint（`.pptx`）**：按幻灯片序号提取文本与标题，生成 `SlideLocator { slide, title }`。
  - **Markdown / 纯文本 / CSV / 代码 / HTML**：生成按标题或行号分段的大纲与 `TextLocator`。
- [store.ts](file:///e:/wweiyi/Project/Software/professor_chat/src/services/project/store.ts)：实现 `ProjectWorkspaceStore` 与可替换的原件二进制契约 `AssetBinaryStorage`（默认内存参考 `MemoryBinaryStorage`）：
  - **项目隔离与默认指令**：`createProject` / `updateProjectDefaultInstruction` / `bindSessionToProject` / `setSessionInstruction`。新建项目会话时快照继承当前默认指令，允许会话内覆盖或清空；修改项目默认指令仅影响后续新建会话。
  - **原件与派生关联**：`importAsset` 计算 SHA-256 并在同项目内自动去重（关联多条 `sessionRefs`），保存相对路径 `storageRelPath`（如 `projects/<projectId>/assets/<assetId>_<name>`）；`readAssetBytes(assetId, requestingProjectId)` 与派生 `sourceAssetId` 校验严格禁止跨项目访问；`bindRemoteFile` / `getRemoteFileId` 按 `(serviceId, accountKey)` 隔离远端 `file_id`。
  - **记忆生命周期**：`proposeMemory`、`confirmMemory`、`dismissMemory`、`listMemoriesForProject`、`exportConfirmedMemoriesAsMarkdown`。候选记忆不自动注入模型请求，确认后的记忆仅向全球或所属项目可见并导出为相对路径 `memories/global/*.md` / `projects/<projectId>/memories/*.md`。
- [budget.ts](file:///e:/wweiyi/Project/Software/professor_chat/src/services/project/budget.ts)：`planTurnContextBudget` 在 `maxContextTokens - reservedOutputTokens` 内按「生效指令 → 已确认记忆 → 本轮问题 → 相关资料块 → 最近历史」分配预算；历史超出预算时仅在本轮生成 `[Temporary Context Summary]`，绝不修改持久化会话与原件内容。
- [search.ts](file:///e:/wweiyi/Project/Software/professor_chat/src/services/project/search.ts) 与 [export.ts](file:///e:/wweiyi/Project/Software/professor_chat/src/services/project/export.ts)：实现按 `projectId` 隔离的跨消息/素材块/已确认记忆检索 `searchWorkspace`、问题与正文标题大纲 `buildSessionOutline`，以及仅导出当前激活分支并附带 `[1]` 引用脚注（不含备用分支与凭据）的 `exportBranchToMarkdown`。
- [checkProject.ts](file:///e:/wweiyi/Project/Software/professor_chat/src/services/project/checkProject.ts)：使用真实生成的 `FlateDecode` PDF、纯图像扫描 PDF、`DOCX`、`XLSX`、`PPTX` 覆盖全链路断言。

## 局部检查

最终编辑后已执行并全部通过：

1. `pnpm lint`（`oxlint src rspack.config.ts`）：`Found 0 warnings and 0 errors`（156 个文件）。
2. `pnpm type`（`tsc -p tsconfig.json`）：通过（0 错误）。
3. 编译 [output/m2-d-check/tsconfig.json](file:///e:/wweiyi/Project/Software/professor_chat/output/m2-d-check/tsconfig.json) 并运行 `node output/m2-d-check/dist/services/project/checkProject.js`：`M2-D checkProject passed (assets=8, pdfPages=2, outline=1)`（退出码 0）。

## 下游接入

- **M2-I（图像服务与改图）**：保存生成图、参考图修改和再次生成结果时调用 `store.importAsset({ projectId, sessionId, name, mimeType, bytes, sourceAssetId, derivation })`，以 `sourceAssetId` 关联原图，并以 `readAssetBytes(sourceAssetId, projectId)` 读取原图二进制；派生图可在同一会话/同项目另一会话中继续作为素材选用。
- **M3-T（搜索与文档工具）**：网页与文档工具写入或转换新文档后调用 `store.importAsset({ ..., sourceAssetId, derivation: { kind: 'doc-edit' | 'doc-convert', ... } })` 保留来源关联；读取与范围修改通过 `store.readAssetBytes`、`store.getAsset` 和 `Chunk.locator` 定位页码、工作表与行号。
- **M1-C / 原生宿主 SQLite 集成**：将 `AssetBinaryStorage` 接入桌面/移动应用私有目录文件读写，并将 `ProjectWorkspaceStore` 的项目、会话绑定、素材索引、远端文件绑定与记忆元数据接入 SQLite 事务。
- **M1-U / M4-B（界面与备份）**：来源面板使用 `buildAssetCitationRefs` 与 `formatLocatorLabel` 跳转原件与对应位置；v2 工作区备份通过 `storageRelPath` 和 `exportConfirmedMemoriesAsMarkdown` 纳入原件、派生关系、项目指令和已确认记忆。
