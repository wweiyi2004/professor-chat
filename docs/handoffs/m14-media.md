# 官网产品截图

两张 Windows 截图来自 Professor Chat 0.1.13，Android 截图来自 0.1.14。三张均使用正式客户端、浅色主题及简体中文界面。

| 文件 | 像素 | 字节 | 场景 |
| --- | --- | --- | --- |
| [desktop-chat.webp](../../website/media/desktop-chat.webp) | 1719 × 1275 | 108 582 | 春日书店项目的开业评审，展示两份 TXT 原件、用户提问、三项优先行动和答复操作 |
| [desktop-home.webp](../../website/media/desktop-home.webp) | 1719 × 1275 | 102 452 | Windows 欢迎页，展示猫咪、项目侧栏、快捷入口和输入框 |
| [mobile-home.webp](../../website/media/mobile-home.webp) | 1080 × 2400 | 117 504 | Android 欢迎页，开启默认「高」思考，保留系统状态栏和手势条 |

## 截取来源

- Windows 使用 `Professor-Chat_0.1.13_windows-x64-setup.exe` 的原生程序。NSIS SHA-256 为 `35e1e2da21acaad07b80aa378a07f5a70974d2a84e34da4af4f2c1da73b2c372`，提取的程序 SHA-256 为 `0da607b6f1ec2d3f7a0fe7c750f888b4de39bd3d17c16ea5a63339efebc8e617`。启动时指定独立 SQLite 数据根和 WebView2 用户目录，在 Windows 窗口调整尺寸后截取 WebView2 客户区。
- 书店场景使用虚构的《社区访谈纪要》和《春季开业方案》。应用实际导入项目原件、发送带附件的消息并收完答复。回环 HTTP 服务向应用流式返回事先编写的答复，并确认它收到了两个附件文件名。文案、目录和模型连接均独立于用户的应用数据。
- Android 使用 `Professor-Chat_0.1.14_android-x86_64.apk`，SHA-256 为 `ace48263abc7ca56112688934e4b607cbe4a425b40c595698cc0943263a70134`。在独立的 Android 15 Pixel 7 模拟器中安装后，进入简体中文浅色欢迎页，以默认「高」展示单行工具栏，使用 ADB `screencap` 截取整屏。参见 [v0.1.14 Android 输入栏验证](m15-aqa.md)。
- Windows 安装资产摘要与首发清单一致。参见 [v0.1.13 首发交接](m13-release.md)。

## 校对

保留原始 PNG 尺寸，以 WebP 品质 94 导出，移除 EXIF、XMP 和 ICC 元数据。解码后核对三张图片的尺寸与可读性，并逐张检查姓名、账户、服务地址、凭据及系统通知等信息。书店图中两份附件名、提问和完整答复均在一屏内。

本机 `output/m14-media/` 保留首批原始 PNG、截图脚本、原始 SHA-256 清单 `media-manifest.json` 和验证脚本。新版 Android 原始 PNG `android-welcome-0.1.14.png` 和当前摘要清单 `site-media.json` 在 `output/m15-aqa/`。
