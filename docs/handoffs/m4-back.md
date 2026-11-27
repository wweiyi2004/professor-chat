# M4-BACK Android 实体返回

- 在 0.1.4 第二批 x86_64 包 `c93f5cbc65b5191e7f1ef31a59f6e6ec1c94031967a5d7a5c5496ebaa8d3a1b7` 上确认实体返回问题。无软键盘时，素材库打开图像工作室，设备实体返回直接到启动器。见 `output/m4-aqa/android-0.1.4-real-back-before-fix.json`。
- Android Activity 把实体 Back 交给当前 WebView 中 App 的弹层处理器。已消耗时保持当前 Activity，Chat 根界面没有可关层时返回系统。Activity 重建时随 WebView 重新登记回调，现有逻辑窗口与生成生命周期保持关联。
- `pnpm type`、`pnpm lint` 和 `node scripts/check_mobile_navigation.mjs` 通过。脚本覆盖浏览器双层返回与焦点，以及 Android 桥两层消耗和根返回交给宿主的布尔结果。
- 在第三批 x86_64 包 `d503fc31be758654338512c04f7c919c107ad640b237032a3c8ff2c08380843f` 上复测。无软键盘时，图像工作室、设置分别按两次实体 Back 返回素材库、聊天。聊天根页的第五次 Back 交还系统，恢复此前的 PDF 查看器。逐步窗口焦点见 `output/m4-aqa/android-0.1.4-release-physical-back.json`。
