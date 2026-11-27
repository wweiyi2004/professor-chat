# 0.1.4 候选包与宿主验收

本轮以 [0.1.4 第三批候选清单](../../output/m4-qa/0.1.4-20261121T070416640Z/manifest.json) 和其引用的源清单为准。冻结源清单 SHA-256 为 `6fbce11ac3d1dcc583fe065e2d358c496efcbac7d79c1e04a33f3d2b28a54172`。第二批到第三批只修改 Android Back 接线的 `MainActivity.kt`、`App.tsx` 和 `useBackLayers.ts`。各批结果使用实际测试包的摘要。

## 隔离构建

从项目根目录执行 `pwsh -File scripts/check_release_candidates.ps1`。脚本将输入复制到本次构建专用的临时目录，按内容计算源文件 SHA-256，依次检查类型、Lint、Windows x64 NSIS 和 Android 两个 ABI。Android 测试签名使用与 0.1.3 测试包匹配的本机调试签名，核验实际 ABI、版本、对齐及证书。候选包与清单写入 `output/m4-qa` 的版本批次目录。

Windows 验收使用独立 WebView2 用户资料和经标记的临时宿主数据根。其原生数据库、字体文件和 Windows Credential Manager 命名空间与日常使用环境隔离。Windows 实装情况另见 WQA 交接。

第三批 Windows NSIS SHA-256 为 `214f6196aec749593eb011ac101cefe099d62dfb3042e7424f8b70c738defd72`。从该 NSIS 提取的原生程序在 Windows 11 家庭版 10.0.26200 x64 和 WebView2 155 验证 25 项，全部通过。首次离线可输入实测 2,095 ms。内置产物有 21 个 WOFF2，其中 IBM Plex Mono Latin 为 17,544 字节。思源宋体在线下载 24,543,332 字节，已核验哈希、离线重开和移除。[Windows 测试记录](../../output/coverage/windows/third-candidate/candidate-result.json) · [Windows 交接](m4-wqa3.md)

## Android 验收

Android 使用专属端口的只读 AVD。测试启动前记录 AVD 进程参数并验证只读、禁止保存快照。操作和清理均针对该测试进程及应用包。模拟服务通过 ADB 反向转发，在环回地址提供固定响应。测试脚本会核对新旧 PID、Activity 销毁及创建回调、已落盘 SQLite 正文、通知、分享和字体缓存。

第二批 x86_64 APK SHA-256 为 `c93f5cbc65b5191e7f1ef31a59f6e6ec1c94031967a5d7a5c5496ebaa8d3a1b7`。模拟器为 Android 15、API 35、WebView 124.0.6367.219。通过系统字体比例变化触发 Activity 和 WebView 重建，销毁和创建回调发生在同一 PID。SQLite 中保留原回答 ID、一个回答和顺序完整的 20 段正文，模拟服务只收到一次模型请求。[第二批 Android 生命周期记录](../../output/m4-qa/0.1.4-20261121T063534823Z/android-lifecycle.json)

强杀后进程从 17470 换到 18648，SQLite 保留三个正文片段并显示中断。模拟器已接收外部文字、链接和具有系统读权限的 MediaStore 图片到可编辑草稿，无自动模型请求。前台通知 Stop 操作后，数据库保存一个停止回答及首段正文。主脚本在点击之后读取 WAL 时超出旧的 ADB 缓冲，已通过独立只读数据库快照复核最终状态，并扩大脚本读取缓冲。[Android 停止补验记录](../../output/m4-qa/0.1.4-20261121T063534823Z/android-stop-evidence.json)

使用旧 0.1.3 签名包实际写入流式回答，再以 `adb install -r` 覆盖安装第二批 APK。旧包等待最终片段超时，已落盘的 11 段正文、会话 ID 和回答 ID 在升级前后逐字节一致。更新后的应用将旧流式回答标记为中断。[Android 升级补验记录](../../output/m4-qa/0.1.4-20261121T063534823Z/android-upgrade-evidence.json)

第二批 Android SAF 首次取消没有创建文件，第二次通过系统选择器写入 Downloads 的 2,822 字节工作区 ZIP。通过系统选择器读回后，备份创建独立 SQLite 副本，原库和副本的会话记录一致，应用显示并选中已恢复副本。归档没有夹具凭据。[系统选择器与工作区选择证据](../../output/m4-aqa/android-0.1.4-final-saf-copy-verified-r2.json) · [归档与双库独立校验](../../output/m4-qa/0.1.4-20261121T063534823Z/android-saf-sqlite-evidence.json)

第二批 Android 通过无软键盘干扰的实体 Back 测试复现了退出到启动器的问题。第三批将 Back 交给当前 Activity 的 AndroidX 回调，再由现有前端层处理。第二批其它已验证结果保留其原摘要。[实际按键缺陷证据](../../output/m4-aqa/android-0.1.4-real-back-before-fix.json) · [修复说明](m4-back.md)

第三批 x86_64 SHA-256 为 `d503fc31be758654338512c04f7c919c107ad640b237032a3c8ff2c08380843f`。设备已安装 APK 的摘要一致，飞行模式并关闭 Wi-Fi 后首次启动至输入可见实测 11,312 ms，Android 报告 Activity 启动 1,616 ms。系统 Back 复测覆盖图像工作室和设置两条路线，两次返回分别回到素材库和聊天，在聊天根层交还系统处理。[第三批 Android 生命周期记录](../../output/m4-qa/0.1.4-20261121T070416640Z/android-lifecycle.json) · [第三批系统 Back 记录](../../output/m4-aqa/android-0.1.4-release-physical-back.json)

第三批复测保留同 PID、同回答 ID、一个回答节点、20 段正文顺序完整及一次 HTTP 发送。强杀后新进程从 SQLite 恢复三个片段并显示中断。文字、链接和图片分享仍进入可编辑草稿。思源宋体下载原件哈希与目录一致，选作正文字体后通过离线重启，移除时回退到系统字体。[第三批 Android 生命周期记录](../../output/m4-qa/0.1.4-20261121T070416640Z/android-lifecycle.json)

第三批也完成旧包实际覆盖升级。设备先安装 `b7f08aa3…df4` 的 0.1.3 并写入流式检查点，再覆盖为 `d503fc31…843f` 的 0.1.4。测试查验安装文件摘要，恢复原回答 ID 与两段已落盘正文，回答错误类型为中断。[第三批 Android 升级复验](../../output/m4-qa/0.1.4-20261121T070416640Z/android-upgrade.json)

另一次实包升级先在 0.1.3 的真实 WebView 发送附原件提问、重答成两个分支并选回第一版。核对两个 APK 的测试证书摘要均为 `e08e8ae54c8ac1718bbbf2cd82e18fe7ab6362e42a3a0739941a5eda77222863` 后，以 `adb install -r` 覆盖到第三批 0.1.4。SQLite 回读保留会话、两条回答及正文、原选中版本、附件 ID 和文件名，原件 SHA-256 摘要前后一致。[旧包生成的分支与附件](../../output/m4-aqa/android-0.1.3-legacy-branch-attachment-r2.json) · [第三批升级后的分支和原件](../../output/m4-aqa/android-0.1.4-release-legacy-branch-upgrade.json)

第三批 Android 系统保存选择器取消未写入，随后保存的 ZIP 为 35,895 字节，含 7 个会话与 6 个素材原件，保留了 PDF 和改图关系。通过真实 WebView 的导入文件入口回读已保存 ZIP，创建独立 SQLite 副本，核对 7 个会话记录与归档一致且原工作区仍可选。归档没有夹具凭据。[第三批 SAF 与工作区恢复](../../output/m4-aqa/android-0.1.4-release-saf-cdp-r2.json)

第三批使用独立测试监听器取得应用真实发布的两个 `PendingIntent`。在另一个会话可见时锁屏，数据同步前台服务继续接收，系统随后发布完成通知。监听器发送实际通知动作后，ActivityTaskManager 记录携带 extras 的 `OPEN_SESSION`，应用回到原问答并显示第 16 段。发送实际 Stop 动作后，SQLite 回答为 `stopped`，保留首段，前台服务和原生流都已关闭。测试后撤销监听权限并卸载测试程序。通知栏的实体点击仍待验证。[系统通知实际动作记录](../../output/m4-qa/0.1.4-20261121T070416640Z/android-notification-intents-r2.json)

第三批主脚本的两条通知尝试分别停在通知标题定位和聊天发送定位，留下原始失败记录。第一轮监听器实际启动了通知意图，读取的事件缓冲没有输出 action，造成断言超时。补验读取 ActivityTaskManager 的真实启动记录并验证页面结果。第二批实体 Back 的退出是独立复现的产品缺陷，已用第三批实包复测两条嵌套路径通过。

```powershell
$sdk = "$env:LOCALAPPDATA/Android/Sdk"
$env:ANDROID_AVD_HOME = 'E:/dev/android/avd'
Start-Process "$sdk/emulator/emulator.exe" -ArgumentList @(
  '-avd', 'aifi-test', '-port', '5582', '-read-only', '-no-window', '-no-audio',
  '-no-snapshot-load', '-no-snapshot-save', '-gpu', 'swiftshader_indirect'
) -WindowStyle Hidden
node scripts/check_native_lifecycle.mjs emulator-5582 <x86_64-candidate.apk> <android-report.json> <signed-0.1.3.apk>
node scripts/check_android_webview.mjs emulator-5582 <x86_64-candidate.apk> <sha256> <new-cdp-report.json>
```

系统通知动作复验通过 `scripts/build_notification_qa.ps1` 生成独立测试 APK。运行生命周期脚本时，`PC_QA_CASES=lockscreenNotification,notificationStop` 和指向测试 APK 的 `PC_QA_NOTIFICATION_PROBE` 启用此复验。脚本校验只读模拟器进程后授权监听，运行后清理授权及测试 APK。

实体 Android 真机、正式签名及真实模型服务凭据需另由用户环境提供。测试签名候选与本地模拟服务结果按实测记录。

## Plan §7 覆盖

| 范围 | Windows x64 第三批 | Android x86_64 |
| --- | --- | --- |
| 双端聊天与三协议 | 实际 WebView2 和模拟服务覆盖 Messages、Chat Completions、Responses，以及正常结束、输出上限、拒绝、鉴权失败、流内错误、断流和手动停止。 | 第三批通过 Messages、同进程重接、强杀恢复和实际通知 Stop。二批同实现的三个原生端点和三个回复正文有实包记录。 |
| 提示词与跨模型重答 | 预设、WebView 键盘、跨配置重答和原分支恢复通过。 | 第三批实际 WebView 经 CDP 操作通过预设保存、复制、编辑、填入草稿且不自动发送。两种模型回答使用同一附件原件并落盘。 |
| 图像生成与复用 | 实包通过独立图像服务、文生图、上下文改图和原图与改图展示。浏览器补验通过独立归档恢复及原图复用。 | 第三批实际 WebView 经 CDP 操作通过文生图和原图编辑，命中两个原生端点，保存两份结果并关联原图，展示 2×2 夹具图。 |
| 双端宿主与模型服务 | SQLite WAL、真实 Windows Credential Manager、模拟服务连接和余额通过。 | 第三批经真实 Android Keystore 配置模拟凭据，测试包强杀后从 SQLite 恢复。外部服务真钥待补。 |
| 外观与字体 | 初次离线启动、内置 Plex 字体和思源宋体下载、离线重启与移除通过。 | 第三批离线清装启动、线上下载思源宋体、切换、离线重启与移除回退均通过。 |
| 论文讨论与项目隔离 | 实包通过指定 PDF 页、原件、重答分支、Markdown 记忆原件和 CSV 图表。跨项目资料作用域由浏览器回归补验。 | 第三批实际 WebView 经 CDP 操作通过原件输入、PDF 第 2 页引用、原生模型回答和项目隔离。归档输入另经过 Android 系统选择器。 |
| 联网与文档工具 | 网页来源原文和文档 MCP 修改、取回、转换、重试及重启幂等通过。 | 第三批实际 WebView 经 CDP 操作连接原生 MCP，编辑共两次尝试、转换一次，生成 CSV 和 Markdown 并关联各自原件。 |
| Android 真机 | 不适用。 | 第三批模拟器通过外部文字、链接、媒体草稿、软键盘、实体 Back、同进程页面重建和强杀恢复。应用真实通知动作通过系统返回原回答和停止。ARM64 真机及实际通知栏点击待验。 |
| Windows | 键盘、边栏、最小化继续收流、正常及异常退出恢复通过。使用 Win32 对同 SHA 的原生窗口依次调整到 780×620 和 1024×740，读回尺寸一致。资源管理器实物拖放留待独立桌面。 | 不适用。 |
| 安装、升级与备份恢复 | NSIS 原生负载冷启、迁移旧数据、v2 归档、损坏检测与诊断通过。安装向导与当前账户的安装注册需隔离账号或虚拟机。 | 第三批实包清装及从 0.1.3 覆盖升级通过。保留未完成正文、已完成两分支、选中版本和实际附件字节。第三批 v2 ZIP 经系统取消与保存、真实文件入口回导至独立副本，核对 7 个会话和凭据排除。 |

[第三批 Windows 窗口缩放](../../output/m4-qa/0.1.4-20261121T070416640Z/windows-resize-evidence.json) · [Android 业务交接](m4-aqa.md) · [第三批 Android 实包业务](../../output/m4-aqa/android-0.1.4-release-cdp-r2.json) · [第三批 Android PDF 页码与隔离](../../output/m4-aqa/android-0.1.4-release-paper-cdp-r3.json) · [第二批 Android 三协议](../../output/m4-aqa/android-0.1.4-final-protocol-database.json) · [第三批 Android 归档输入](../../output/m4-aqa/android-0.1.4-release-paper.json) · [第三批 Android 系统保存回导](../../output/m4-aqa/android-0.1.4-release-saf-cdp-r2.json) · [第三批 Android 旧分支与附件升级](../../output/m4-aqa/android-0.1.4-release-legacy-branch-upgrade.json) · [宿主选型 M0-C](M0-C.md) · [SQLite 与 Android 生命周期实现](m4-sync.md) · [协议解码](m4-proto.md) · [Android 系统文件导出](m4-saf.md)
