# M4-SAF Android 本机导出

- 在只读 x86_64 模拟器上的 0.1.3 既有包复现。点「备份工作区」后界面显示导出成功，未打开保存选择器，Downloads 没有 ZIP。记录见 `output/m4-aqa/android-0.1.3-export-probe-r2.json`。
- Android 原件、备份、图像和其他 Blob 导出统一使用系统文件创建选择器。WebView 分块写入私有缓存，Android 从缓存复制到用户选择的 URI。系统取消时返回未保存结果，并清理临时文件。写入失败显示错误，用户可重试。
- TypeScript、Lint、窄窗浏览器回归、Android x86_64 Rust 检查和 `scripts/check_android_save.mjs` 通过。后者校验二进制分块、ZIP/PDF/PNG、取消和写入失败清理。
- 在最终 0.1.4 x86_64 APK `c93f5cbc65b5191e7f1ef31a59f6e6ec1c94031967a5d7a5c5496ebaa8d3a1b7` 上验证。第一次选择器取消未创建文件，第二次保存的 2,822 字节 ZIP 可回读，SHA-256 `da35f45a83247929e969cf66dec86d7220d7ccc9739ad60b01a0c3cc02280475`。通过系统选择同一个 ZIP 后，原 SQLite 保留，副本会话记录与原件一致，界面已选中恢复副本且原工作区仍可选。结果见 `output/m4-aqa/android-0.1.4-final-saf-copy-verified-r2.json`。打开选择器和取消的记录见 `output/m4-aqa/android-0.1.4-final-saf-roundtrip.json`。
