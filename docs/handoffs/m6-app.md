# M6-APP · Professor Chat 0.1.7

Windows 和 Android 使用相同的 React 界面和本地会话核心。此批源于 0.1.6。PDF 文字层和已有 Office 解析继续使用项目自己的解析器。扫描 PDF 的 OCR 按用户指定的范围排除。

### 实际入口

| 使用位置 | 行为 |
| --- | --- |
| 设置 → 模型与服务 → 全局指令与技能 | 编辑全局系统指令、技能名、关键词和提示词。普通聊天会将全局、选中技能和会话指令冻结到回答快照。快捷提问弹窗可单独删除自建预设。 |
| 设置 → 添加模型连接 | 选定模型后读取其模型目录声明。可勾选最多三次额外样例检测验证图片、思考与联网。普通文档通过本地文本提取进入请求，支持图片输入的模型使用对应协议的原生图片块。 |
| 设置 → 账号额度与重置时间 | 展示服务上次返回的速率窗口、套餐百分比或重置时间。Command Code、经账单授权的 OpenDesign、OpenCode Go 有主动读取入口。服务不提供的数值显示未知。 |
| 设置 → ChatGPT | 可以命名并保留多份授权，每个配置使用自己的加密本地令牌。0.1.6 的默认账号沿用原存储位置。 |
| 顶栏「…」→ 指令、学习与创作工作区 | 学习和科研可以选模型和该范围内的资料。创作支持管理、导入导出角色卡和世界书、AI 选角、大纲和多角色顺序对话。指令、素材定义和工作区记录随完整备份迁移。 |
| 图像工作室、长回答操作栏 | 批量逐张生成。局部修改用同尺寸透明 PNG 蒙版，关联本地蒙版原件供再生成。可为回答生成配图；图像服务设置中另有自动为长回答配图选项。 |
| 工作区 → 连续语音对话 | 开始后按麦克风电平和静音停顿分段，调用语音转写、对话模型和云端朗读。再次开口会停止正在进行的回答或朗读。可在语音设置中填写服务支持的音色 ID。 |
| 消息代码块 → 编辑与预览，或科研工作区 → HTML / SVG 编程与预览 | 源码可修改、隔离预览和保存。OpenCode Go 在这里处理源代码，用户预览后决定采用或放弃修改。Windows 科研工作区还提供显式选择窗口并执行前台、最小化、最大化与还原的任务。 |

### 服务接入条件

- WorkBuddy Cloud 使用第三方应用 OAuth、云端任务和 ACP 通道。手机可以连接独立部署的 HTTPS 授权服务。应用密钥和上游刷新令牌仅在服务端使用。此工作区提供了可部署实现和配置说明，未进行外部部署。腾讯需批准应用的云端任务权限。[运行说明](../../integrations/workbuddy/README.md) · [腾讯文档](https://open.workbuddy.cn/docs/openapi)
- OpenCode Go 使用其官方编程工具接口与额度 API，绑定编辑会话 ID。[Go 文档](https://opencode.ai/docs/console/go/)
- Claude Pro/Max 个人订阅与 Antigravity 消费者套餐不能作为这个手机应用的第三方模型额度。设置中的替代连接分别写明 Claude API、Gemini API 的独立计费。ChatGPT 账号使用官方公开客户端的计划调用渠道，若响应没有返回额度窗口，则可打开官方用量页。[Claude 账户条件](https://support.claude.com/en/articles/18467148-use-your-claude-platform-account-in-a-third-party-app) · [Antigravity FAQ](https://antigravity.google/docs/faq) · [ChatGPT 计划用量](https://developers.openai.com/siwc/token-sharing-open-source)

### 可复现的开发检查

```powershell
pnpm type
pnpm lint
cargo test --manifest-path src-tauri/Cargo.toml --lib
pnpm exec tsc -p tsconfig.json --noEmit false --outDir output/m6-app/compiled
node scripts/check_workspace_extensions.mjs output/m6-app/compiled
node scripts/check_model_services.mjs output/m6-app/compiled
node scripts/check_workspace_fixes.mjs output/m6-app/compiled
```

WorkBuddy 测试走本机临时 SQLite 和模拟腾讯响应，覆盖设备授权、回调验证、一次性换取凭证、ACP 会话、文本增量、工具许可取消和退出。用户指定跳过真实套餐扣额与实体手机验证。

### 交付候选包

复测对象以 [0.1.7 构建清单](../../output/m4-qa/0.1.7-20261126T162407435Z/manifest.json) 的 SHA-256 为准，包含 Windows x64 安装程序、Android arm64 测试签名包及 x86_64 模拟器包。

- Windows 候选包通过 25 项回归。专项测试确认批量请求返回两张图，空蒙版时禁用编辑，涂抹后的透明 PNG 随改图请求发送。注入测试音频完成两轮语音对话，第二轮开口时第一轮的八秒朗读提前停止。[Windows 回归报告](../../output/m6-app/windows-final-regression.json) · [图像与语音专项报告](../../output/m6-app/windows-final.json)
- Android x86_64 候选包在干净的测试模拟器上走通 Gemini 图像输入、全局指令和技能、两角色顺序发言以及 HTML/SVG 隔离预览。[Android 模拟器报告](../../output/m6-app/android-final.json)
- TypeScript 类型检查、Lint、四组 Node 检查及 13 项 Rust 单元测试通过。

