# Professor Chat

Professor Chat 是面向 Windows 和 Android 的本地 AI 聊天工作区。可以在一个会话中切换模型，上传文档、表格和图片，保存提示词，并按轮次找回提问、回答及其分支。

[产品官网与交互演示](https://blog.wweiyi.com/professor-chat/) · [下载最新正式版](https://blog.wweiyi.com/professor-chat/#download)

## 安装

从 [GitHub Releases](https://github.com/wweiyi2004/professor-chat/releases/latest) 下载与你的设备匹配的文件。

| 平台 | 文件 |
| --- | --- |
| Windows x64 | 名称以 `windows-x64-setup.exe` 结尾的安装程序 |
| Android ARM64 手机和平板 | 名称以 `android-arm64-v8a.apk` 结尾的安装包 |
| Android x86_64 模拟器 | 名称以 `android-x86_64.apk` 结尾的安装包 |

首次打开，在「设置 → 模型与服务」选择 API Key 或订阅账号。自定义 API 可自动读取模型目录，也可手动填写模型名。订阅服务按各自支持的方式授权。模型请求由设备发送到你选择的服务，普通工作区备份不包含模型密钥。

## 聊天与文件

- 发送前可查看附件的读取范围。支持 PDF、DOCX、XLS/XLSX、PPTX、CSV、常用文本及图片。具体传入模型的内容取决于服务的文件和视觉能力。
- 输入区的「快捷提问」可将模板填入草稿。「本轮指令」支持首轮设置会话要求，查看生效的全局指令和技能，或者仅暂停一轮。
- 点击顶栏轮次可打开对话大纲。阅读长回答时可以暂停跟随、回到最新或返回原位置。选中文字可以引用追问。
- 会话、草稿和原件保存在本机。「设置 → 存储与备份」可以导出工作区，并在独立副本中恢复。

## 更新

从 0.1.13 开始，「设置 → 版本与更新」支持手动检查和前台每日自动检查。发现兼容的界面更新后，点「应用界面更新」，应用会校验发布签名、保存当前工作区并重新加载界面。已安装的更新可离线使用，也可在设置中恢复上一个可用界面。需要升级原生组件时，设置会提供适合当前平台的完整安装包。

0.1.12 及更早版本首次升级请使用完整安装包。

## 从源码构建

前端使用 React、TypeScript 和 Rspack，宿主使用 Tauri 2 和 Rust。在 Windows 上安装 Node.js、pnpm、Rust、Visual Studio C++ 构建工具和 WebView2。构建 Android 还需要 JDK、Android SDK/NDK 和 Rust Android 目标。

```powershell
pnpm install --frozen-lockfile
pnpm type
pnpm lint
pnpm run build:windows
pnpm run build:android
```

正式发布的 Android 签名与热更新签名由维护者在本机完成。自行构建的版本应为自己的分发渠道配置独立的更新源与信任密钥。

## 许可

项目沿用 [MIT 许可证](LICENSE)。上游聊天界面来自 [DeepSeek Chat Demo](https://github.com/deepseek-ai/chat-demo)。PDF、表格和字体等第三方资源的许可随构建分发。
