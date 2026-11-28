# 官网产品截图

三张截图均来自 Professor Chat 0.1.13 正式客户端，使用浅色主题及简体中文界面。

| 文件 | 像素 | 字节 | 场景 |
| --- | --- | --- | --- |
| [desktop-chat.webp](../../website/media/desktop-chat.webp) | 1719 × 1275 | 108 582 | 春日书店项目的开业评审，展示两份 TXT 原件、用户提问、三项优先行动和答复操作 |
| [desktop-home.webp](../../website/media/desktop-home.webp) | 1719 × 1275 | 102 452 | Windows 欢迎页，展示猫咪、项目侧栏、快捷入口和输入框 |
| [mobile-home.webp](../../website/media/mobile-home.webp) | 1080 × 2400 | 115 246 | Android 欢迎页，保留系统状态栏和手势条 |

## 截取来源

- Windows 使用 `Professor-Chat_0.1.13_windows-x64-setup.exe` 的原生程序。NSIS SHA-256 为 `35e1e2da21acaad07b80aa378a07f5a70974d2a84e34da4af4f2c1da73b2c372`，提取的程序 SHA-256 为 `0da607b6f1ec2d3f7a0fe7c750f888b4de39bd3d17c16ea5a63339efebc8e617`。启动时指定独立 SQLite 数据根和 WebView2 用户目录，在 Windows 窗口调整尺寸后截取 WebView2 客户区。
- 书店场景使用虚构的《社区访谈纪要》和《春季开业方案》。应用实际导入项目原件、发送带附件的消息并收完答复。回环 HTTP 服务向应用流式返回事先编写的答复，并确认它收到了两个附件文件名。文案、目录和模型连接均独立于用户的应用数据。
- Android 使用 `Professor-Chat_0.1.13_android-x86_64.apk`，SHA-256 为 `6071c514cddb2e10dd1b625c8f6dcff71fb447d90986cb358c4f1cb0938eb2b9`。在独立的 Android 15 Pixel 7 模拟器中安装后，核对了应用标识 `app.professorchat.client`、版本 `0.1.13`、x86_64 ABI 和应用语言 `zh-CN`。用 ADB `screencap` 截取整屏，系统状态栏使用 Android 演示模式。
- 两个平台的安装资产摘要与首发清单一致。参见 [v0.1.13 首发交接](m13-release.md)。

## 校对

保留原始 PNG 尺寸，以 WebP 品质 94 导出，移除 EXIF、XMP 和 ICC 元数据。解码后核对三张图片的尺寸与可读性，并逐张检查姓名、账户、服务地址、凭据及系统通知等信息。书店图中两份附件名、提问和完整答复均在一屏内。

本机 `output/m14-media/` 保留三张原始 PNG、截图脚本、WebP 与 PNG 的 SHA-256 清单 `media-manifest.json` 及验证脚本 `verify_media.py`。
