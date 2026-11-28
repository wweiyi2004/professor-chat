# 0.1.14 Android 输入栏验证

使用只读隔离的 Android 15 x86_64 Pixel 7 模拟器。通过 ADB 覆盖安装并读取已装 APK 的 SHA-256，与正式签名候选核对。Android 签名证书沿用 v0.1.13。

- 0.1.13 APK SHA-256 为 `6071c514cddb2e10dd1b625c8f6dcff71fb447d90986cb358c4f1cb0938eb2b9`。
- 0.1.14 冻结批 APK SHA-256 为 `ace48263abc7ca56112688934e4b607cbe4a425b40c595698cc0943263a70134`。
- 核对两个 APK 共用正式证书 SHA-256 `a64784af612a7bf7ffd651189cca7c5ecb6ee4f45f95eb1b6022a1b39a99d490`。

0.1.13 测试数据仅写入同源 WebView 设置 `reasoning-effort=high`，清除 `thinking` 标记。重启前等待 WebView 完成持久化，再重启核对原始值和旧输入栏的关闭状态。模型请求使用模拟器反向转发到本机的 Chat Completions 服务，输入和回复均为虚构的读书会内容。

## 覆盖安装与系统键盘

- 覆盖安装后，原生版本和界面版本均为 `0.1.14`。同源设置仍为 `high` 且没有单独的思考标记，输入栏已将旧强度继承为开启状态。
- 在 412 CSS px 的实际 Android WebView 中选择「最大」，通过触碰消息框呼出 Gboard。Android 确认可见键盘，输入框保留焦点。六个工具的顶部都在 423.48 CSS px，最小触控区为 44 × 44 CSS px。输入卡片底缘 475.24 CSS px 位于 527.24 CSS px 的可视范围内。
- 在正常发送界面选择「高」、关闭本轮思考，再使用下一轮自动恢复的「高」。本机服务对三条 `POST /chat/completions` 分别收到 `enabled/high`、`disabled/none` 和 `enabled/high`，全部为流式请求。三个答复均在应用里显示完成。
- 将系统字体设为 1.3 倍后，「最大」文字宽度从 24.99 增到 32.49 CSS px，高度从 14.48 增到 19.05 CSS px。真实键盘可见时，六个控件仍在同一行，且均保有至少 44 × 44 CSS px 的触控区。复测后恢复系统字体为 1.0 倍。
- 可分享近景为 `output/m15-aqa/android-composer-closeup.png`，从正式签名 Android 应用的系统截图截取输入框及实际键盘，尺寸 1080 × 1350。

复现脚本为 `scripts/check_m15_android.py`，原生整屏截图、几何测量值、请求摘要和可分享近景保存在本机 `output/m15-aqa/`。
