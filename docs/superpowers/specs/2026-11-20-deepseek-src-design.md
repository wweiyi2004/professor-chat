# DeepSeek src 工程改造设计定稿

## 意图与范围

本设计面向 Windows 和 Android 安装包内的共享聊天模块。用户可配置 DeepSeek 服务地址、协议、模型与思考强度，测试连接和查询余额，在同一会话切换模型继续讨论，重启后查看历史回答、引用及其生成配置。

本文描述三种聊天协议及其界面接入。跨模型重答复用原问题的上下文、附件和当时生效的指令，在新分支记录新模型。聊天与图像服务分别配置，提示词预设和图像工作流的范围见[主计划第 1.2、1.3 节](../../../Plan.md#12-提示词预设与跨模型重答)。原生宿主、SQLite、系统凭据、锁屏后台生成和平台文件集成按主计划实施。

## 方案

采用统一协议适配器。沿用现有 `MessageStreamEvent`、`applyEvent` 和分支消息结构，将现有会话字段迁移到共享核心的 SQLite 存储。Messages、Chat Completions、Responses 分别转换请求和流事件。

未采用另外两种方案：

- 自建代理服务：增加部署、密钥托管和运维成本，不符合普通聊天由设备直连模型服务的约束。
- 重写聊天状态层：会破坏现有分支、停止、恢复和历史导入能力，也不能降低协议适配复杂度。

## 工程边界

- `src/services/api/`：HTTP、SSE、协议请求转换、事件归并、余额和错误分类。
- `src/services/settings.ts`：当前服务配置；旧设置缺省迁移到 `https://api.deepseek.com`、Messages、`deepseek-flash`。
- `src/services/chat/`：创建回答时保存模型、协议、服务地址、思考开关和强度快照；流结束继续复用现有持久化。
- `src/components/settings/` 与输入区：模型服务设置、连接和余额状态、下一轮模型选择；回答显示生成时配置。

## 能力与兼容

| 能力                   | Messages  | Chat Completions  | Responses                 |
| ---------------------- | --------- | ----------------- | ------------------------- |
| 正文、思考、用量、标题 | 支持      | 支持              | 支持                      |
| 文件与图片             | Files API | 对应内容块        | input_file / input_image  |
| 联网、网页阅读与引用   | 支持      | DeepSeek 扩展字段 | output item / annotation  |
| 达到输出上限后续写     | 支持      | beta prefix       | 不支持，界面隐藏          |
| 内容拒绝               | refusal   | content_filter    | incomplete/content_filter |

所有请求使用当前生成快照并可取消。流内错误保留已收正文但标记失败；主动停止标记 stopped；缺终止事件标记 interrupted。内容拒绝按现有规则清除思考和正文，达到输出上限保留已收正文。

## 安全与数据

Windows 和 Android 安装包按服务配置 ID 使用系统凭据保存聊天与图像服务的密钥。服务地址只允许 HTTP(S)，不附带 query/hash。历史备份不包含 API Key。日志、错误展示和验收输出不得打印密钥。

## 最终验收用例

M0–M4 全部实现并生成 Android 与 Windows 候选安装包后，以下用例随双端用例统一执行。[主计划的最终验收](../../../Plan.md#7-最终验收)

- Node 内联断言覆盖三种协议的正文、思考、引用、工具、用量、标题、错误与结束原因。
- `pnpm type`、`pnpm lint`、`pnpm build` 全部通过，构建命令在 Windows 可用。
- Windows 与 Android 应用分别连接模拟服务，核对实际请求、逐事件渲染、主动停止、模型切换、跨模型重答和应用重启恢复。
- 仅在进程环境已有 `DEEPSEEK_API_KEY` 时执行真实 DeepSeek 验收；没有凭证时明确保留为未验证。
