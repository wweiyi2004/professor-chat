# Professor Chat 0.1.8 界面与对话生图

- 助手回复的上方移除了服务、模型名和协议行。当前模型仍可从会话顶部的切换控件选择。
- 模型连接页面读取模型目录各页，以可滚动列表显示搜索结果及总数。用户可以点选默认模型，再勾选本次同时添加的模型。管理已有连接时可复用系统中保存的密钥。密钥验证与复制限制在同一服务范围内。Anthropic 的目录游标使用 `after_id`，Gemini 使用 `pageToken`，OpenAI 兼容目录使用 `after`。
- 科研、创作、语音和 HTML/SVG 工作区弹窗使用应用的主题色、输入背景、边框和圆角。工作区标签显示当前页。
- 图像服务启用后，输入框里有「模型生图」选项。开启这一轮并提出画图要求后，聊天模型可以调用 `generate_image`。应用调用当前图像服务，保存图片原件，将结果附到同一条回复，再通过对应协议把结果送回模型。一轮最多发送一次生图请求。模型工具回合只在当前活动会话执行，恢复历史流时不会重复提交生图。[Claude 工具调用](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls) · [OpenAI 函数调用](https://developers.openai.com/api/docs/guides/function-calling) · [Gemini 函数调用](https://ai.google.dev/gemini-api/docs/function-calling)

### 验证

类型检查、Lint、13 项 Rust 测试与五组 Node 检查通过。模拟目录覆盖分页去重。工具协议检查覆盖参数分片、完整结束条件与对应的工具结果消息。

Windows 最终候选包通过 25 项回归。界面专项使用两页共 100 个模型的本地目录，验证了搜索、多选、重进连接页后加载目录以及复用已保存的密钥。模拟 Anthropic 服务返回结构化工具调用，应用只向图像服务发送一次请求。生成的图像与模型继续生成的文字出现在同一条回复内。[Windows 回归](../../output/m7-chatui/windows-final-regression.json) · [Windows 界面专项](../../output/m7-chatui/windows-final.json)

Android 模拟器在最终 x86_64 包上通过相同的目录、密钥与工具调用流程。运行界面截图覆盖 Windows 深色弹窗和 Android 浅色弹窗。[Android 界面专项](../../output/m7-chatui/android-final.json) · [Windows 工作区](../../output/m7-chatui/workbench.png) · [Android 工作区](../../output/m7-chatui/android-workbench.png) · [对话生图示例](../../output/m7-chatui/image-conversation.png)

构建与测试对象以 [0.1.8 发布清单](../../output/m4-qa/0.1.8-20261126T164605914Z/manifest.json) 的 SHA-256 为准。真实套餐扣额与实体手机测试沿用用户之前指定的范围。

