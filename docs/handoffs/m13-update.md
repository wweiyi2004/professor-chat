# M13-UPDATE 签名界面更新宿主

Windows 和 Android 共用 Tauri Assets。宿主先校验磁盘中保存的界面包，再创建主 WebView。界面包沿用应用原来的 WebView origin 和 Tauri IPC，HTML 与静态资源响应均带 `Cache-Control: no-store`。更新资源来自签名 ZIP，在内存中读取，界面回滚使用上一个通过校验的缓存界面或安装包内置界面。

清单由 Ed25519 验证。Rust 从清单读取目标版本、最低宿主版本、原生 API 版本、各平台安装包及界面 ZIP 的元数据，再校验下载的 ZIP 字节数和 SHA-256。发布源为 `wweiyi2004/professor-chat` 的 GitHub Releases，HTTPS 重定向仅允许 GitHub 发布资源域。原生 API 不匹配或宿主版本低于要求时，设置页提供对应平台的安装包。内置 32 字节更新公钥的 SHA-256 为 `6933cc82d63ea57b380505b49cbf6f53767145c33aec15f32dc9459955da4d5c`。

更新状态保存于应用本地数据目录下的 `ui-updates/state.sqlite3`。插入签名清单和 ZIP、切换当前版本及记录待确认启动状态在同一事务提交，单独的 SQLite 写锁区分主进程和并行启动的实例。界面启动并恢复工作区后经 `update_ready({ bootId })` 清除待确认状态。启动超时 45 秒或进程在确认前终止时，宿主从本地缓存恢复。最高已尝试版本在回滚后保留，故障版本需要递增版本号才能再次提供应用。聊天工作区和草稿继续使用原有存储接线。

## 验证

`cargo test --manifest-path src-tauri/Cargo.toml --lib` 通过 17 项。专项覆盖签名和版本约束、ZIP 条目及大小、离线回退、缓存损坏和并行实例。Rust 测试使用临时密钥与临时目录。

Windows 正式候选 `Professor-Chat_0.1.13_windows-x64-setup.exe` 的 SHA-256 为 `35e1e2da21acaad07b80aa378a07f5a70974d2a84e34da4af4f2c1da73b2c372`。基线实测的原生与界面版本均为 0.1.13，原生 IPC 可用，HTML 与主脚本从 `http://tauri.localhost` 同源提供并返回 `no-store`。设置页正常显示发布源不可达，独立工作区中写入的会话、工作区记录和草稿可读。记录见本地 `output/m13-update/windows-update-smoke.json`。

正式候选搭配签名的 0.1.14 本地夹具通过 8 项 Windows 回归。

| 场景 | 实测结果 |
| --- | --- |
| 篡改签名清单 | 拒绝更新，界面保持 0.1.13，缓存无写入。 |
| 篡改 ZIP 并保持长度 | 拒绝更新，界面保持 0.1.13，缓存无写入。 |
| 从设置页应用健康包 | 下载并切到 0.1.14，返回更新页。同源资源继续返回 `no-store`，启动确认清除 `pending`。 |
| 健康包离线冷启 | 0.1.14 从 SQLite 缓存加载，新的启动凭据经 IPC 确认。 |
| 从设置页手动恢复 | 恢复 0.1.13，删除已回滚的缓存，保留最高尝试版本。 |
| 重新检查同版 | 宿主抑制重新应用已回滚的 0.1.14。 |
| 坏包强杀重开 | 确认坏页面已载入后终止进程，离线冷启恢复 0.1.13，全程 1.940 秒。 |
| 坏包启动超时 | 坏页面停在待确认状态，错误启动凭据也未确认。进程内原生定时器触发后离线恢复 0.1.13，全程 45.376 秒。 |

健康包切换与冷启、手动恢复、坏包强杀恢复与超时恢复后，测试会话、工作区记录和未发送草稿均可读取。两个计时从点击应用更新到恢复后的内置界面可用。自动恢复后，设置页可能继续显示上次检查发现的版本，下一次成功检查会清除该提示。原始数据和截图见本地 `output/m13-update/windows-update-result.json` 和同目录 PNG。

Windows [复验脚本](../../scripts/check_windows_update_candidate.mjs)使用 Node.js 24 和 7-Zip，运行正式 NSIS 原样提取的载荷。脚本为每个用例创建带标记的临时原生数据目录和独立 WebView2 profile。测试服务只绑定环回地址，清单与更新包仍由宿主使用内置公钥验证。签名夹具及热更新验证端点仅供本轮本机验收使用。Android 端的实包签名与更新缓存验证归 M13-SIGN。

```powershell
node scripts/check_windows_update_candidate.mjs $nsis --smoke output/m13-update/windows-update-smoke.json
node scripts/check_windows_update_candidate.mjs $nsis $fixtureDirectory output/m13-update/windows-update-result.json
```
