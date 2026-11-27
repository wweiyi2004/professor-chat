# M4-AQA Android 业务验收

`scripts/check_android_business.mjs <只读模拟器> <APK 路径> <SHA-256> <新 JSON 报告路径>` 核对 APK 文件与实际安装的字节。夹具通过本机环回模拟服务响应，所有输入都是试验项目、论文、表格和令牌。报告逐项记录实际观察到的结果。

脚本覆盖模型连接及三协议内容、预设填入草稿和另一模型重答、两层返回、PDF 第 2 页引用及项目隔离、生成及编辑图片、MCP 重试及产物，以及系统保存与备份回导。

0.1.3 导出复现记录见 `output/m4-aqa/android-0.1.3-export-probe-r2.json`。首批 0.1.4 SHA-256 `aea087252e972a62e1f6ffa944a15a811c9c334d038d707cee050ed0c50aee0c` 的校准验证了模拟凭据。校准脚本在发送后多触发一次系统 Back，退出到启动器，后续未形成有效通过证据。夹具已移除发送后的多余 Back。

保留当前模拟器数据的导出回导方式为设置 `PC_AQA_PROBE_EXPORT_ONLY=1`、`PC_AQA_EXPECT_SAF=1` 与 `PC_AQA_ROUND_TRIP=1` 后运行同一命令。终验目标 x86_64 包 SHA-256 为 `c93f5cbc65b5191e7f1ef31a59f6e6ec1c94031967a5d7a5c5496ebaa8d3a1b7`。

该包已通过实际保存与恢复。第一次系统保存选择器取消未写入，第二次保存的 ZIP 为 2,822 字节，SHA-256 `da35f45a83247929e969cf66dec86d7220d7ccc9739ad60b01a0c3cc02280475`。从 Downloads 选回文件，应用显示预览，创建独立 SQLite 副本。原库仍可选，副本已选中，两库实际会话 JSON 相同。记录在 `output/m4-aqa/android-0.1.4-final-saf-roundtrip.json` 与 `output/m4-aqa/android-0.1.4-final-saf-copy-verified-r2.json`。

同一第二批 APK 的 Messages、Chat Completions、Responses 都实际连接并显示完整答复，SQLite 中保留三种协议的思考、结束原因和用量，Messages 另有引用和工具步骤。见 `output/m4-aqa/android-0.1.4-final-business.json` 与 `output/m4-aqa/android-0.1.4-final-protocol-database.json`。

第三批 x86_64 包 SHA-256 `d503fc31be758654338512c04f7c919c107ad640b237032a3c8ff2c08380843f` 通过实体 Back 两条嵌套流程及根页系统返回。见 `output/m4-aqa/android-0.1.4-release-physical-back.json`。

第三批同一 APK 的实际 WebView 经 CDP 操作，使用当前正在监听的环回模拟服务及原生 SQLite 取证。

- 预设保存、复制、编辑、填入草稿不自动发送，跨模型重答保留同一原始附件与冻结上下文。图像生成、编辑实际命中两个原生端点，原图与结果均渲染并关联 SQLite 素材。MCP 第一次编辑响应 503，同一任务重试后取回编辑 CSV，再转换并打开 Markdown，派生记录均保留原件关联。[业务实测](../../output/m4-aqa/android-0.1.4-release-cdp-r2.json)
- 两页 PDF 通过实际 WebView File 输入到项目。模型请求仅包含指定的第 2 页内容，回复的 `[P1]` 打开当时第 2 页正文，项目 B 请求没有该资料。归档入口另核对 Android DocumentsUI 返回。[PDF 与项目隔离](../../output/m4-aqa/android-0.1.4-release-paper-cdp-r3.json) · [归档选择与预览](../../output/m4-aqa/android-0.1.4-release-paper.json)
- 真实系统选择器取消未生成文件，随后保存的 ZIP 为 35,895 字节，包含实际用例的 7 个会话和 6 个素材原件。经实际文件输入回导到新工作区，7 个 SQLite 会话记录与 ZIP 相同，原工作区可选。测试归档保留于输出目录。[第三批系统保存与回导](../../output/m4-aqa/android-0.1.4-release-saf-cdp-r2.json)
- 用相同测试签名的 0.1.3 实包实际提交附原件提问、生成两个分支并选回第一版。旧包的环回测试配置由驱动设置，密钥经实包原生接口验证。随后使用 `adb install -r` 覆盖第三批 0.1.4，回读同一会话、原选中分支、两条回答正文、附件 ID 和原件 SHA-256。[旧包样本](../../output/m4-aqa/android-0.1.3-legacy-branch-attachment-r2.json) · [升级回读](../../output/m4-aqa/android-0.1.4-release-legacy-branch-upgrade.json)

CDP 业务复验命令为 `node scripts/check_android_webview.mjs <只读模拟器> <已安装 APK> <SHA-256> <新 JSON 报告>`。旧包升级用例指定 `PC_AQA_CDP_CASES=legacySeedBranchAndAttachment` 准备样本，覆盖安装后用 `legacyPreservesBranchAndAttachment`，并设置 `PC_AQA_LEGACY_REPORT` 指向第一阶段报告。运行脚本在退出时清除自己的 adb forward 和 reverse。
