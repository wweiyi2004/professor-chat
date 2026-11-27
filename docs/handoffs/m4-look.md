# M4-LOOK 界面实包复核

0.1.5 的 Windows x64 NSIS 和 Android arm64 APK 从同一份暂存源码串行构建。暂存目录包含 Windows 专用 Tauri 配置，配置的 SHA-256 与工作区源文件一致。TypeScript 检查、Lint 和两端 Rspack 构建通过。Android APK 的包名为 `app.professorchat.client`，versionCode 为 1005，ABI 为 arm64-v8a，APK v2、v3 测试签名和 16 KB 对齐已核验。

- [Windows x64 NSIS](../../output/m4-qa/0.1.5-20261121T095613765Z/Professor-Chat_0.1.5_windows-x64-setup.exe)
- [Android arm64 测试签名 APK](../../output/m4-qa/0.1.5-20261121T095613765Z/Professor-Chat_0.1.5_android-arm64-v8a-test-signed.apk)
- [构建和 SHA-256 清单](../../output/m4-qa/0.1.5-20261121T095613765Z/manifest.json)

## Windows 整窗与首轮

[0.1.4 与 0.1.5 实窗对照](../../output/m4-qa/0.1.5-20261121T095613765Z/compare.html)包含欢迎页、发送前聚焦、首轮流式和首轮完成。两版使用相同浅色主题、150% 缩放、1160×790 CSS 像素的 WebView 视口及本地模拟服务。Win32 `PrintWindow` 从实际窗口原样截取，系统窗口边界列入原图。

0.1.5 无独立系统标题栏，窗口控件与会话工具同排。文本区获得焦点时计算轮廓为 `none`，整卡保留焦点边框。输入框纵向坐标在发送前、流式和完成时均为 658.51 CSS 像素。首条提问从 0.1.4 的 88 CSS 像素移到 0.1.5 的 300.33 CSS 像素，短回复从流式到完成时首条提问的位置保持一致。

测试对同一个、核对过所属 PID 的 HWND 验证了最大化、还原和最小化。顶栏空白区双击实际最大化，单击在 Tauri 传输层发出拖动命令，自动化拦截了这一条命令以避免占用系统鼠标。Win32 左、右、上边缘命中码为 10、11、12，并通过 `SetWindowPos` 完成两次调整尺寸。窗口关闭按钮使隔离进程以 0 正常退出，SQLite 保存了已完成回复和关闭时仍在流式生成的回复片段。

- [Windows 实包报告](../../output/m4-qa/0.1.5-20261121T095613765Z/windows-look/windows-look.json)
- [隔离预览启动器](../../output/m4-qa/0.1.5-20261121T095613765Z/Start-Professor-Chat-Preview.cmd)
- [预览 EXE 校验记录](../../output/m4-qa/0.1.5-20261121T095613765Z/windows-preview.json)

预览启动器每次创建独立临时数据目录和 WebView2 配置，并启动从同一 NSIS 包提取、与实包测试摘要一致的原始 EXE。当前会话未运行 Windows 安装向导，也未在 Android 真机安装。物理鼠标拖动和 Windows 系统快捷键未实测。
