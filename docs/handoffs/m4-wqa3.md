# M4-WQA3 第三批 Windows 回归

Windows 11 家庭版 x64（内部版本 26200，WebView2 155）实测 0.1.4 第三批 NSIS 提取的原始程序。安装包 SHA-256 为 `214f6196aec749593eb011ac101cefe099d62dfb3042e7424f8b70c738defd72`，对应源清单 SHA-256 为 `6fbce11ac3d1dcc583fe065e2d358c496efcbac7d79c1e04a33f3d2b28a54172`。复用独立 SQLite、WebView2 用户配置和凭据命名空间。 [第三批构建清单](../../output/m4-qa/0.1.4-20261121T070416640Z/manifest.json)

脚本退出码 0，25 项全部通过。覆盖三协议、键盘与分支、网页与 PDF 原文、会话图像、CSV 图表、MCP、缩放与侧栏、进程恢复、原生另存为与归档恢复。测试档案独立保留。 [第三批 Windows 测试记录](../../output/coverage/windows/third-candidate/candidate-result.json) · [第二批原记录](../../output/coverage/windows/candidate-result.json)

WebView 离线首次可输入用时 2,095 ms，思源宋体缓存重开用时 728 ms，内置 IBM Plex Mono 实际读取 17,544 字节。v2 归档 86,172 字节，基线 ZIP 21,346 字节，诊断 975 字节。损坏归档保留原工作区，恢复副本独立重建 Markdown 原件。 [图像对照](../../output/coverage/windows/third-candidate/image-comparison.png) · [CSV 图表](../../output/coverage/windows/third-candidate/csv-derived-plot.png)

Windows 安装向导、每用户注册和资源管理器实体拖放需要独立 Windows 用户或虚拟机。真实模型服务账号与生产余额仍需相应的外部凭据。

```powershell
node scripts/check_windows_candidate.mjs output/m4-qa/0.1.4-20261121T070416640Z/Professor-Chat_0.1.4_windows-x64-setup.exe output/coverage/windows/third-candidate/candidate-result.json
```
