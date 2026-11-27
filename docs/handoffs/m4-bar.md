# M4-BAR Windows 一体化顶栏

Windows 宿主使用 `src-tauri/tauri.windows.conf.json` 启用无装饰的可缩放主窗口，应用顶栏成为窗口的第一行。会话标题、模型、资料和窗口操作共用同一行，顶部保存失败提示仍可显示在顶栏下方。紧凑布局会隐藏部分文字，按钮保留中英文可访问名称和键盘焦点。标题栏使用应用当前主题的画布颜色。

拖动和双击走 Tauri 的 `data-tauri-drag-region="deep"`。Tauri 2.12.7 在匹配可交互控件时停止拖动判定。最小化、最大化和还原调用当前窗口 API。关闭按钮调用会触发 `CloseRequested` 的 `close()`，由现有 Windows 关闭回调执行停止生成和落盘再退出。Windows 专用 capability 仅授予主窗口拖动、最小化、切换最大化和正常关闭。Android 继续使用共用宿主配置，Web 预览也没有 Windows 窗口按钮。

## 验证

- `node scripts/check_windows_chrome.mjs` 通过。隔离 Edge 上覆盖了模拟宿主 IPC 指令、系统 resize 后的最大化状态更新、按钮 Tab 焦点、320／430／768／1160 CSS px、100–200% DPR、浅深主题和 Android／浏览器分支。DPR 由 Edge 模拟。
- `pnpm run type` 和 `pnpm run lint` 通过。
- 下一版 Windows 候选包需核验实际鼠标拖动、双击、边缘缩放、Win+方向键、窗口按钮和正常关闭后的数据。自绘最大化按钮不提供 Windows 11 原生悬停布局面板，系统快捷键仍交还 Windows。
