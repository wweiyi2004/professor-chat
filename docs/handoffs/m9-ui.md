# Professor Chat 0.1.10 界面修复

- 设置切换分组时从顶部开始。手机端五个分组同时显示。默认模型的思考强度按该模型的能力提供，内置 DeepSeek 凭据单独显示。文档 MCP 配置入口直接打开「联网与语音」。
- 聊天输入框只保留本轮的「模型生图」开关，图像工作室可从聊天顶部菜单或欢迎页打开。取消输入框内重复的模型名，保留资料引用与 DeepSeek 额度提示。代码预览和回答配图使用统一的界面控件。
- 修正保存工具服务按钮的英文溢出、密钥框焦点双描边和深色预览空状态。空工作区显示空状态，有内容时按实际数量显示各类型比例。

## 验证

使用 `pwsh -NoProfile -File scripts/check_release_candidates.ps1 -Platform Both` 构建同版本的 Windows x64、Android x86_64 和 ARM64 安装包。三个安装包的大小及 SHA-256 与清单一致，两个 APK 均通过测试签名与对齐校验。[构建清单](../../output/m4-qa/0.1.10-20261126T172405107Z/manifest.json)

TypeScript、Lint、Edge 输入区和移动返回检查通过。Edge 图像、项目图表、跨模型分支和归档恢复回归通过。Windows 实包通过 25 项现有回归。[Windows 回归](../../output/m4-qa/0.1.10-20261126T172405107Z/windows-regression/checks.json)

Windows 与 Android x86_64 模拟器各通过六组界面检查，包含中英文设置导航、设置切页、MCP 配置入口、深色预览、英文按钮、窄屏输入区，以及本地模拟模型生图后回到对话显示。Windows 实包验证了 320 CSS 像素的输入区。Android 安装文件的摘要与清单一致。ARM64 APK 校验范围为构建、签名与文件摘要。[Windows 界面记录](../../output/m4-qa/0.1.10-20261126T172405107Z/ui-windows/checks.json) · [Android 界面记录](../../output/m4-qa/0.1.10-20261126T172405107Z/ui-android/checks.json)
