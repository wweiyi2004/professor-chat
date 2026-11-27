# WorkBuddy 云端任务授权服务

需要腾讯为应用开通 `user.task.readable` 和 `user.task.invokable`，在开放平台登记 HTTPS 回调 `https://你的域名/callback`。普通聊天应用能否取得这两项权限取决于腾讯审核。[腾讯应用注册](https://open.workbuddy.cn/docs/third-party-app) · [OAuth、云任务与 ACP](https://open.workbuddy.cn/docs/openapi)

在自己的 HTTPS 反向代理后运行 Node.js 24 的 `node integrations/workbuddy/server.mjs`。将以下环境变量配置在服务器的凭据存储中。

| 变量 | 用途 |
| --- | --- |
| PUBLIC_ORIGIN | 对外 HTTPS 源地址，结尾不带斜杠 |
| WORKBUDDY_CLIENT_ID / WORKBUDDY_CLIENT_SECRET | 腾讯签发的应用标识与机密 |
| VAULT_KEY | 32 字节随机密钥的 Base64，用于加密 SQLite 里的账号令牌 |
| ENROLLMENT_KEY | 至少 24 字符的随机接入码，仅给获准使用该部署的用户 |
| DATA_DIR | 持久、私有的存储目录，连同 VAULT_KEY 备份 |
| PORT / BIND_HOST | 默认监听 127.0.0.1:8787 |

在手机或 Windows 的「模型与服务 → WorkBuddy Cloud」填入部署地址和接入码，用系统浏览器完成授权。手机独立连接云端。每次聊天请求以当前分支的上下文创建云端任务，答案从 ACP 返回；需要工具许可的动作默认取消。通过腾讯账号管理撤销授权。部署方可以删除相应加密会话或撤销接入码。请让反向代理关闭 SSE 缓冲并避免记录查询串、凭据和请求正文。

