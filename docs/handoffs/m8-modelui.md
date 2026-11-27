# Professor Chat 0.1.9 模型与设置修正

- 第三方模型可以在输入框设置思考和搜索。检测到原生能力时使用当前模型的接口。缺少能力时，输入框提供由用户逐轮开启的 DeepSeek 辅助思考与联网，使用官方 API 地址上已保存的凭据。辅助请求只接收当前文字问题，两项同时开启时合为一个 DeepSeek 请求。主模型收到的是辅助笔记与可点击来源。[DeepSeek 思考与强度](https://api-docs.deepseek.com/guides/thinking_mode/) · [DeepSeek Messages 与联网](https://api-docs.deepseek.com/guides/anthropic_api/)
- 模型目录可从下拉框选择，手动输入和「搜索或批量添加」在独立入口里。添加同服务、同模型、同密钥的配置时复用已有 ID。旧配置依据系统凭据判断等同项，模型切换菜单标记 API 或订阅来源，有多个同名账号时标明配置序号。
- 全局指令与技能、OpenDesign 授权按钮使用应用的常规小按钮。英文配色卡的主题和配色名分行显示，卡片列数和标题旁的操作允许根据容器宽度重排。

### 验证

TypeScript 类型、Lint、13 项 Rust 测试与六组 Node 检查通过。测试 DeepSeek 辅助使用模拟模型流，覆盖官方地址、合并请求、思考强度、搜索、回传笔记及 URL 过滤。Windows 和 Android 产品界面使用本地测试凭据。

Windows 与 Android 模拟器均读取两页共 100 个模型的下拉目录，并在多选和重新保存后确认本地只有 3 项。模拟的第三方 Messages 请求收到低档思考强度和联网工具。两端均检查 DeepSeek 辅助的开启状态、额度提示、来源标签和英文配色卡。Windows 另通过 25 项回归。[Windows 专项](../../output/m8-modelui/windows.json) · [Android 专项](../../output/m8-modelui/android.json) · [Windows 回归](../../output/m8-modelui/windows-regression.json)

交付物与测试对象绑定到 [0.1.9 构建清单](../../output/m4-qa/0.1.9-20261126T170255076Z/manifest.json) 的 SHA-256。[Windows 英文配色卡](../../output/m8-modelui/appearance-english.png) · [Android 英文配色卡](../../output/m8-modelui/android-appearance-english.png) · [模型来源菜单](../../output/m8-modelui/model-menu.png)

