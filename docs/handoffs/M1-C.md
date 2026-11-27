# M1-C 命令与快照

持有人 `pc-m1p-7c3a91`。主工作区 `E:\wweiyi\Project\Software\professor_chat`。这一层是内存中的命令事务，供界面和两端宿主调用。当前 `src/services/chat/store.ts` 仍使用 IndexedDB，还没有改成调用这里。SQLite 适配留到宿主选定之后，不要在 M0 测量期间替换现有会话存储。

## 变更

- `src/services/core/commands.ts`：`send`、`stop`、`rerun`，流式事件提交，进程恢复，快照和修订号缺口判断。
- `src/services/core/sample.ts`：一条可复现的论文提问命令。
- `src/services/core/checkCommands.ts`：对上述样例做断言。

会话树继续使用现有的 `appendBranch` 和 `getVisibleMessages`。回答内容继续使用 `applyEvent` 和 `settleReply`。协议事件使用 M1-P 的 `MessageStreamEvent`。

## 样例结果

`send` 命令 `cmd-paper-send` 创建会话并在一个修订里写下问题和回答：

| 字段 | 值 |
| --- | --- |
| sessionId | `session-paper` |
| questionId | `msg-question` |
| replyId | `msg-reply-a` |
| taskId | `task-reply-a` |
| revision | 1 |

模型快照是 `deepseek-flash`、Messages、`https://api.deepseek.com`、思考强度 `high`。

接着写入 `message_start`、正文块开始和正文「论文结论是」。`ping` 不提高修订号。快照修订号变为 4。用同一个 `cmd-paper-send` 再投递一次，返回同一组 ID，`duplicate: true`，修订号不变，消息树不增加节点。

`stop` 命令 `cmd-paper-stop` 按 `task-reply-a` 取消。回答状态为 `stopped`，正文仍是「论文结论是」，修订号变为 5。重复这条停止命令不再提高修订号。停止之后到达的正文事件被忽略。

进程恢复从修订号 4 的生成中状态出发，调用 `recoverGenerating`。回答变为 `error`，`error.kind` 为 `interrupted`，正文保留，修订号变为 5，任务改为 `settled`。这和用户主动停止不同：恢复结果不能当作可续写的 `stopped`。现有 IndexedDB 启动清理仍把未完成回答标成 `stopped`，切换到本模块后再改为 `interrupted`。

`rerun` 命令 `cmd-paper-rerun` 在 `msg-question` 下新增 `msg-reply-b` / `task-reply-b`，模型快照为 `deepseek-v4-pro`。修订号变为 6。当前可见分支是问题和 `msg-reply-b`。`msg-reply-a` 仍以 `stopped` 留在树里，模型仍是 `deepseek-flash`。重复重答不会增加第三条回答。

## 订阅

页面先订阅，再 `readSnapshot`。通知由 `revisionNotices` 给出，包含 `sessionId`、`revision` 和发生变化的 `replyId`。`nextRevisionAction(snapshotRevision, appliedRevision, eventRevision)`：

- 小于或等于已见修订号：`ignore`
- 正好是已见修订号加一：`apply`
- 出现缺口：`resync`，重新读取快照

命令结果里的 `revision` 是该命令提交时的修订号。之后的流式更新会继续提高会话修订号，重复投递不会把它改成最新值。

## 调用约束

- 新会话的 `send.sessionId` 为 null，`parentId` 为 null。已有会话必须带存在的父消息；已有消息时再传 null 会被拒绝。
- 会话里还有 `generating` 任务时，新的 `send` 和 `rerun` 返回 `busy`。`stop` 可以执行。
- 未知会话、未知任务、已结束任务和找不到的问题分别返回 `unknown-session`、`unknown-task`、`not-generating`、`unknown-question`。
- 生成中的任务收到 `message_stop` 后回答变为 `done`。失败和断流由调用方决定是 `stop` 还是 `recoverGenerating`，事件本身不推断原因。
- 本模块没有续写命令。输出上限后的续写仍沿用 `store.ts` 的 `continueReply`，Responses 继续由 `canContinueReply` 隐藏。

## 局部检查

- `pnpm type` 通过。
- `oxlint src/services/core` 为 0 error。
- 编译 `src` 后执行 `services/core/checkCommands.js`，退出码 0。临时目录已删除。

## 下游

- M1-U：发送使用 `send`，停止使用返回的 `taskId`，跨模型重答使用 `rerun` 并保留原问题。按修订号更新已有回答；缺口时重读快照。
- M1-W、M1-A：宿主选定后，把系统凭据、取消和进程恢复接到 `applyCommand`、`applyReplyEvent` 和 `recoverGenerating`。SQLite 一个事务对应这里的一次 `commit`。不要把 API Key 放进命令或快照。
- M2：项目会话沿用同一个会话树。`parentId` 决定分支，重答不覆盖旧回答。

## 2026-11-21 原生适配进度

原生网络、系统凭据、SQLite 会话存储和 Windows 正常关窗已接产品入口，详见 [M1-U 集成记录](M1-U.md)。既有 React/Zustand 会话操作通过 `db.ts` 写入原生 SQLite。此适配保留会话树与附件格式。共享的 `applyCommand`、修订号和幂等登记仍须接到调用入口，并把 Android 锁屏收流及 Activity 重建恢复转到应用级任务。
