# Professor Chat 0.1.11 粉色猫娘版

使用已确认的角色图和插画更新 Windows 程序图标、Android 启动图标、侧栏标记、欢迎页、助手回复和素材库空状态。欢迎页根据内容区宽高调整插画尺寸，猫爪、星点和批注线使用当前主题的强调色。

新工作区默认使用「猫娘 · 樱花」和「猫娘 · 夜梅」作为跟随系统的浅深色配对。已有工作区保留保存过的配色。外观设置和工作区归档均识别两套新配色。

## 验证

TypeScript、Lint、四种窗口尺寸的输入区回归、移动返回与焦点回归，以及浏览器图像、图表、分支和归档恢复回归通过。Windows 实包的 25 项回归和窗口专项通过。[Windows 回归](../../output/m4-qa/0.1.11-20261126T185317971Z/windows-regression/checks.json) · [窗口专项](../../output/m4-qa/0.1.11-20261126T185317971Z/windows-look/windows-look.json)

Windows 实包和 Android x86_64 模拟器各通过 12 项视觉专项断言，覆盖欢迎页、窄屏、素材库、助手头像和以前保存的宣纸主题。Windows 程序提取了 32 像素资源图标，两个 APK 的启动图标与源码像素一致。Android x86_64 安装文件摘要与交付包一致。ARM64 检查覆盖构建、测试签名和包内图标。[Windows 界面记录](../../output/m4-qa/0.1.11-20261126T185317971Z/brand-windows/checks.json) · [Android 界面记录](../../output/m4-qa/0.1.11-20261126T185317971Z/brand-android/checks.json) · [构建清单](../../output/m4-qa/0.1.11-20261126T185317971Z/manifest.json)
