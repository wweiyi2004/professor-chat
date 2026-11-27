# M1-U 聊天界面阶段交接

会话 `pc-9e0f1ee6b2b4`。本阶段使用主工作区的现有 React 与 IndexedDB 入口，依照 [M1-C 命令与快照样例](M1-C.md)保留原问题和回答分支。

## 已实现

- 输入框的快捷提问含论文精读、对照比较、审稿质疑和学术润色四个示例，随界面语言切换。自定义预设可新建、复制和编辑，可以从已有用户消息存为预设。插入时保留现有草稿和附件，用户仍可编辑后发送。自定义记录为 `{ id, name, text }`，本地存储键为 `professor-chat:prompt-presets`。
- 助手回答的「用另一模型重答」在同一问题下使用指定模型新增回答，复用历史路径、附件和源回答保存的 `latestReminder`。输入框默认模型保持原选择。现有的重生成和续写入口继续使用原调用方式。
- 通用设置可选强调色、正文大小，以及界面、正文和代码的系统字体组合，预览同时展示中文、英文、数字与代码。设置立即应用，本地存储键为 `professor-chat:appearance`。
- 模型服务页增加独立图像服务，保存标准化地址、模型、文生图和参考图修改能力。`useImageService.getState().config` 提供 `{ id, baseUrl, model, canGenerate, canEdit }`。同一地址修改模型或能力时保留 ID，更换地址生成新的 ID。记录保存在 `professor-chat:image-service`。

## 检查

全项目 `pnpm type` 和 `pnpm lint` 通过。独立 Release 构建输出到 [output/m1-u-smoke/ui](../../output/m1-u-smoke/ui)。[本机 Edge 冒烟脚本](../../output/m1-u-smoke/check.cjs)通过预设新建、复制、编辑、重载、390 px 宽度下插入、保留草稿、从历史消息保存、跨模型新增分支及复用原 `latestReminder`、外观设置恢复、图像服务配置恢复，以及更换地址时轮换配置 ID。重答检查使用本地固定会话和 IndexedDB 读回断言。

## 下游接入

- M1-C 将 `Session.systemInstruction` 和 `AssistantMessage.systemInstruction` 接入共享持久化与原生请求。项目默认指令通过新会话的 `SendTurn.defaultInstruction` 传入，跨模型重答通过 `RerunTurn.sourceReplyId` 复用源回答快照。
- M1-W、M1-A 已提供系统凭据接口。图像服务调用应以 `config.id` 读取相应的系统凭据。聊天界面的密钥迁移和原生网络见下面的集成记录。
- M2-I 可读取上述图像配置并分别用 `canGenerate`、`canEdit` 决定入口。真实生成与参考图修改由 M2-I 接入。
- M4-B 备份恢复时纳入自定义预设和外观设置。图像服务元数据可随用户设置恢复，图像生成记录通过稳定配置 ID 引用服务。

## 平台接线与会话指令补充

- `src-tauri/src/lib.rs` 已按 Windows 目标注册 M1-W 的八个 IPC 命令。数据管理中的历史 ZIP 导出在 Windows 调用系统 Save As。Windows 正常退出时的取消和事务提交仍需共享核心注册关闭回调。
- 桌面和移动会话顶栏已提供会话指令，支持保存及清空。普通发送和编辑提问记录当时的指令，跨模型重答及续写保留原快照。已有历史缺省为空。Messages 使用 `system`，Chat Completions 将指令写入首条 `system` 消息，Responses 通过 `instructions` 接收。M4-B 给工作区备份增加上述两个字段。
- 外观设置已内置 17,544 字节的 IBM Plex Mono 拉丁字形和完整 OFL 许可，同时提供思源宋体简体中文 2.003 的按需下载与移除。两端复用平台缓存，只在选用时注册字体。删除正使用的字体时退回系统字体。思源宋体字节数为 24,543,332，目录保存实际 SHA-256。[IBM Plex 官方版本](https://github.com/IBM/plex/releases/tag/%40ibm%2Fplex-mono%402.5.0) · [思源宋体官方版本](https://github.com/adobe-fonts/source-han-serif/releases/tag/2.003R)

[独立 Release 前端冒烟](../../output/m1-u-host-check/check.cjs)通过内置字体加载、会话指令保存和清空，以及改指令后跨模型重答保留原快照。三种协议的请求和流样例、共享命令和指令快照脚本均通过。[Windows 原生验证](../../output/m1-u-host-check/native-font-result.json)在 WebView2 成功完成真实 HTTPS 下载、SHA-256、缓存、二进制 IPC、字形加载与移除。Save As 的交互、Android 新界面的字体流程和正常退出等待核心事务留待产品联调。

本阶段文件 lint 与隔离 TypeScript 检查通过。Windows 独立编译曾把临时目录建在主工作区根目录，已迁回登记的输出目录，复跑通过。

## 2026-11-21 生产入口集成

- [原生模型传输](../../src-tauri/src/model_http.rs)发送 Messages、Chat Completions 和 Responses，并复用同一传输处理余额、文件及语音。Windows 通过 Credential Manager 读密钥，Android 通过 Keystore 读取。查找键按标准化后的服务地址生成。界面只记录凭据状态。启动时旧密钥成功迁移后清除本地明文，更换地址后单独检查该地址的配置。连接校验成功才覆盖旧密钥，授权请求禁止重定向。
- [会话存储](../../src-tauri/src/chat_storage.rs)已从产品 `db.ts` 接入 SQLite。首次在宿主启动时从旧 IndexedDB 逐条复制会话及附件，并原子写入迁移标记。原 IndexedDB 保留。新增会话、附件和引用索引在同一事务提交，继续支持分支、指令和共享附件。旧 ZIP 继续用独立暂存后原子替换。开发预览仍使用 IndexedDB。
- 原生宿主的正文流按 250 ms 间隔写入检查点。Windows 正常关闭时等待已收正文和结束状态写入 SQLite，再退出。强制终止后加载会话时把未完成的旧回复标为中断并保留正文。Android 锁屏和 Activity 重建后的收流仍需接入应用级任务。
- 图像设置可按独立服务配置 ID 存储系统密钥。更改图像服务地址后用新 ID，和聊天密钥隔离。生图菜单及图像原生请求继续由 M2-I 集成。

全项目 `pnpm type`、`pnpm lint`、生产 UI 构建、三种协议及共享命令样例通过。Android arm64 交叉编译通过。Windows 用本机模拟服务实测三协议 UTF-8 SSE、multipart、PCM、重定向隔离、两阶段取消、密钥迁移、图像密钥隔离、SQLite 事务和真实关窗。窗口进程退出后重新打开 SQLite，核对了部分正文和停止状态。[测试结果](../../output/m1-native-http-check/result.json) · [Windows 构建](../../output/m1-native-http-check/final-host-build.log) · [Android 编译](../../output/m1-native-http-check/android-sqlite-check.log)
