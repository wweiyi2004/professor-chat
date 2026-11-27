# M5-CONNECT · 独立设备模型连接

版本 0.1.6。入口为「设置 → 模型与服务 → 添加模型连接」。Android 和 Windows 共用模型配置，用户在当前设备完成授权和模型请求。

- 自定义服务可输入域名、版本前缀或完整聊天接口。填入 Key 后可以读取模型目录，也可以手填模型名。验证会发送简短测试提问，检查所选模型是否实际返回该协议的结束事件，再保存有效路径和协议。鉴权失败和限流向用户显示，不会重放用户问题。
- 新增标准 Anthropic Messages 与 Gemini 原生请求，保留 DeepSeek 扩展、OpenAI Chat Completions 和 Responses。独立的标准协议不会带上 DeepSeek 扩展字段。Gemini 包含会话指令、历史角色、正文、思考内容和结束状态，Android 原生生成日志支持恢复这两种新增协议。
- ChatGPT 通过 OpenAI 面向开源本地客户端的 Sign in with ChatGPT 流程注册。系统浏览器授权、设备回环、PKCE、state、nonce、签名、签发方、受众与用量权限均由原生层处理。可加载授权账号的模型、重新授权和断开连接。Responses 请求使用 store=false 和 stream=true。轮换令牌记录以系统凭据保护的密钥加密，限于该设备。收费或远程托管分发需要按 OpenAI 对应接入条件另行核实。[官方接入说明](https://developers.openai.com/siwc/token-sharing-open-source)
- OpenDesign 和 Command Code 通过用户自己的套餐 Key 在手机或 Windows 直连。控制台入口可管理 Key 和用量。Command Code 对 Go 档额外计费的提示位于连接表单内。[OpenDesign](https://open-design.ai/help/cloud-api/) · [Command Code](https://commandcode.ai/docs/provider)

## 开发验证

`pnpm type`、`pnpm lint`、`cargo test --manifest-path src-tauri/Cargo.toml --lib`。针对新增线路的回归可以通过下列命令单独运行。

```powershell
pnpm exec tsc -p tsconfig.json --noEmit false --outDir output/m5-connect/compiled
node scripts/check_model_connections.mjs output/m5-connect/compiled
node scripts/check_model_services.mjs output/m5-connect/compiled
node scripts/check_workspace_fixes.mjs output/m5-connect/compiled
```

构建批次 [0.1.6 候选清单](../../output/m4-qa/0.1.6-20261126T083023385Z/manifest.json) 对应 346 个输入文件，已逐一核对当前工作区 SHA-256。13 项 Rust 测试通过，其中授权回调测试覆盖无关请求、错误 state、有效 state 和套餐授权作用域。TypeScript 类型、Lint、原有模型服务及工作区回归、新增四协议回归均通过。

[Windows 连接实测](../../output/m5-connect/windows-0.1.6.json) 和 [Android 模拟器连接实测](../../output/m5-connect/android-0.1.6.json) 均经过实际设置、系统凭据和原生 HTTP。两端从根地址读取模型目录、验证 Gemini，然后发送两轮对话。通过界面修改会话指令后，测试服务收到新指令和完整历史，第二次回答显示在同一会话。Android 另外确认系统浏览器打开 OpenAI 的授权地址。[Windows 原有 25 项实包回归](../../output/m5-connect/windows-regression.json) 全部通过。

实包测试使用本地固定响应，只在测试连接中录入夹具 Key。真实个人套餐的授权完成和实际扣额、ARM64 实体手机仍需使用对应账号和设备验证。

