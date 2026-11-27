# M4-PROTO 流式用量和思考摘要

实际运行 Windows 0.1.4 候选的三协议用例时发现两个解码缺口。Messages 回答此前丢弃省略缓存计数的合法用量。现在每个流式事件只更新已报告的累计字段，最终回复补齐缓存默认值，并保留请求早期已报告的输入与缓存数字。[Messages 流式事件](https://platform.claude.com/docs/en/build-with-claude/streaming)

Responses 同时识别思考正文和思考摘要增量。对每个输出项从首个有效增量确定显示来源，避免双类型来源混流时重复拼接，其他输出项独立处理。[Responses 流式事件](https://developers.openai.com/api/reference/resources/responses/streaming-events)

通过 TypeScript、Lint、原三协议的 18 个用例和新增异常帧断言。新增断言覆盖仅输出计数、缺省缓存、保留早期字段、无效负用量和思考两类事件的两种到达顺序。最新同源候选包需运行 Windows 全量验证。