# M1-P 协议样例

持有人 `pc-m1p-7c3a91`。主工作区 `E:\wweiyi\Project\Software\professor_chat`。固定样例用于开发和最终复现，没有连接真实 DeepSeek。

## 变更

- `src/services/api/protocolRequests.ts`：Messages、Chat Completions、Responses 的请求转换。
- `src/services/api/client.ts`、`chatCompletionsClient.ts`、`responsesClient.ts`：改为调用上述函数。流式读取、错误分类和取消路径不变。
- `src/services/api/fixtures/samples.ts`：同一条提问的请求、续写请求，以及 3 种协议 × 6 个场景的线路帧和统一事件。
- `src/services/api/fixtures/checkSamples.ts`：用现有解码器和 `applyEvent` / `settleReply` 断言这些样例。

统一事件仍是 `MessageStreamEvent`。Messages 用 `readMessageEvent`，Chat Completions 用 `ChatCompletionDecoder`，Responses 用 `ResponsesDecoder`。

## 请求

`sampleRequest` 是一条开启思考、联网搜索和标题的用户提问。思考强度 `high`。

| 协议 | 函数 | 线路 |
| --- | --- | --- |
| Messages | `toMessagesRequest` | 原请求加 `output_config.effort` 和 `stream: true` |
| Chat Completions | `toChatCompletionRequest` | `messages`、`reasoning_effort`、`stream: true`。工具只保留 `type` |
| Responses | `toResponsesRequest` | `instructions`、`input`、`reasoning.effort`、`stream: true` |

思考关闭时，三个函数都把强度写成 `none`，忽略传入的 `low` / `high` / `max`。

`continuationRequest` 在用户消息后附带一条已有助手回答。Messages 原样保留思考和签名。Chat Completions 只在最后一条助手消息上设置 `prefix: true` 和 `reasoning_content`，签名不上传；客户端继续对这种请求使用 `/beta/chat/completions`。Responses 不能续写：历史里只留下正文，不发送思考、签名或 `prefix`。界面应隐藏 Responses 的续写。

## 统一事件与保留

样例数组是 `protocolSamples`。正常结束和断流都有；另外覆盖拒绝、流内失败、输出上限和一次搜索工具。

已收内容先按 `applyEvent` 合并，再按结束方式调用 `settleReply`。

| 场景 | 回复状态 | 已收正文、思考、引用 | 结束原因 |
| --- | --- | --- | --- |
| `complete` | `done` | 保留。引用 URL 为 `https://example.edu/paper`，摘录是「注意力机制有效。」。Messages 的思考签名是消息 id；另外两种协议签名为空 | `end_turn`。标题在 `message_delta.delta.title`，本样例为「论文结论」。用量在 `message_delta.usage` |
| `interrupted` | 连接在 `message_stop` 之前结束时为 `error`，`error.kind = interrupted`。用户主动停止时为 `stopped`，不写错误 | 两种结束都保留已收正文和思考 | 无 |
| `refusal` | `done` | 流里到过思考和正文。结束后清除思考块和正文块，工具块保留 | `refusal`。Messages 带 `stop_details`。Chat Completions 的 `content_filter` 和 Responses 的 `incomplete_details.reason = content_filter` 只映射为 `stop_reason` |
| `failed` | `error`，`error.kind = stream`，文案 `upstream timeout` | 保留失败帧之前的正文和思考 | 无 |
| `max_tokens` | `done` | 保留已收正文和思考 | `max_tokens`。Chat Completions 的 `finish_reason = length`；Responses 的 `incomplete` 在原因不是 `content_filter` 时同样映射为 `max_tokens` |
| `tool` | `done` | 保留 `server_tool_use`、`web_search_tool_result` 和之后的正文「见来源。」 | `end_turn` |

用量线路值是 `prompt_tokens` 或 Responses 的 `input_tokens` 为 20、缓存 4、输出 12。统一用量是 `input_tokens` 16、`cache_read_input_tokens` 4、`output_tokens` 12。

Chat Completions 若在 `message_stop` 之前收到 data 为 `[DONE]` 的帧，客户端记为 `interrupted`，保留规则与断流相同。这个标记不是 JSON，没有放进样例帧。

## 局部检查

- `pnpm type` 通过。
- `oxlint` 检查上述 6 个文件，0 error。
- 将 `src` 编译到临时目录后执行 `services/api/fixtures/checkSamples.js`，退出码 0。断言覆盖 18 组统一事件、SSE 往返、两份请求体、关闭思考时的 `none`、拒绝清除，以及断流和主动停止。临时目录已删除。根 `package.json` 未改，没有新增脚本。

## 尚未接入

宿主还没选定。产品网络仍是现有 `@tauri-apps/plugin-http`，取消仍是 `AbortSignal`。宿主选定后，由对应平台任务把同一次取消接到产品网络栈。不要改 `protocolSamples` 的统一事件形状。

## 下游

- M1-C：按上表把统一事件写入会话。断流、失败、停止和拒绝的保留结果不同。重复命令返回已登记结果，不要重放样例流。
- M1-U：用 `complete`、`refusal`、`interrupted` 渲染正文、引用、思考和结束状态。会话标题读取 `message_delta.delta.title`。Responses 不提供续写。
- M3-T：`tool` 场景是搜索步骤样例，块类型为 `server_tool_use` 和 `web_search_tool_result`。
- FINAL：两端连接模拟服务时，用同一组 `frames` 核对统一事件。没有 `DEEPSEEK_API_KEY` 时，真实服务验收保持未验证。
