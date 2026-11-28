# M13 发布签名与 Android 升级验收

## 发布身份

界面更新清单使用 Ed25519，原生宿主内置 32 字节公钥，其 SHA-256 为 `6933cc82d63ea57b380505b49cbf6f53767145c33aec15f32dc9459955da4d5c`。发布工作站使用 DPAPI 保管私钥，本机已核对签名和验证，以及私钥对应的内置公钥。

Android APK 使用发布证书 `a64784af612a7bf7ffd651189cca7c5ecb6ee4f45f95eb1b6022a1b39a99d490`。签名谱系允许 Android 9（API 28）及以上从旧测试证书升级并保留数据。Android 7–8.1（API 24–27）继续使用兼容签名，旧证书为 `e08e8ae54c8ac1718bbbf2cd82e18fe7ab6362e42a3a0739941a5eda77222863`。已用 SDK Build Tools 36.1.0 对烟雾包分别验证 API 24–27、28–32 和 33–37 的实际验证证书。

首次实装升级暴露 `INSTALL_FAILED_DUPLICATE_PERMISSION`。Android 包管理器在签名轮换后核对同一包重新声明的 AndroidX 签名权限，要求原证书具备许可能力。使用 apksigner 修改谱系并保管迁移前的本地备份。新谱系允许历史证书继承应用数据和签名权限。共享 UID、签名降级和认证授权能力均为 false。[Android 包管理器实现](https://android.googlesource.com/platform/frameworks/base/+/main/services/core/java/com/android/server/pm/InstallPackageHelper.java#2285)

## 交付与验证入口

`-PublicRelease` 同批生成 Windows x64 NSIS、Android arm64 和 x86_64 APK、界面 ZIP 及签名清单。构建清单记录源码、界面和候选包摘要，以及 Android 发布证书与签名轮换下限。签名脚本核对安装包文件摘要和宿主所用界面指纹，再生成签名清单。[构建脚本](../../scripts/check_release_candidates.ps1) · [签名脚本](../../scripts/release_sign.py)

正式候选为 `0.1.13-20261128T190236486Z-resigned`。两个 APK 均使用同一批已对齐的冻结输入重签，逐个核对非签名 ZIP 条目、ABI、版本、16 KiB 对齐、三个 Android API 范围的实际证书和内置签名谱系。Windows NSIS 和界面 ZIP 与原构建文件逐字节相同。五个发布资产的名称、大小和 SHA-256 均与本批构建记录一致，更新清单的 Ed25519 签名有效，签名载荷中的三个安装包及界面 ZIP 元数据均与现有文件一致。[正式候选清单](../../output/m13-sign/releases/0.1.13-20261128T190236486Z-resigned/manifest.json) · [五资产校验](../../output/m13-sign/artifact-verification.json)

Windows NSIS 的 SHA-256 为 `35e1e2da21acaad07b80aa378a07f5a70974d2a84e34da4af4f2c1da73b2c372`，其 Authenticode 状态为 `NotSigned`。

`init-android` 可为本机的既有签名谱系应用此次能力修正。对尚未发布的完整构建，`resign-release` 先验证原签名清单和冻结的构建，再用已对齐 APK 重签并原子创建一个新的相邻候选目录。该流程可复用，参数见 `--help`。

## Android 15 实装

在只读 x86_64 模拟器上用 `adb install -r` 从 0.1.12 升级至正式 0.1.13。设备实际 APK 与候选 SHA-256 一致，appId 和首次安装时间一致。原 SQLite 会话和问答 ID、IndexedDB 草稿及附件字节均被保留。使用原来的本地测试模型配置和凭据完成新对话，回答正常写回 SQLite。设置中的版本和原生 `update_status` 均显示 0.1.13。[实测数据](../../output/m13-sign/upgrade/checks.json) · [草稿与附件](../../output/m13-sign/upgrade/draft-after-upgrade.png) · [更新设置](../../output/m13-sign/upgrade/version-settings.png)

禁用模拟器网络后，由签名的健康 0.1.14 缓存启动，原生状态显示界面 0.1.14，确认后 SQLite 的 pending 为 0。缺少确认的有效签名界面实际可见，pending 保持 1。强停应用后冷启回到内置 0.1.13，坏缓存已删除，最高版本 0.1.14 记录保留，原会话和附件仍可打开。[健康界面](../../output/m13-sign/upgrade/healthy-ui.png) · [未确认界面](../../output/m13-sign/upgrade/unhealthy-ui.png) · [回退后的界面](../../output/m13-sign/upgrade/rollback-native.png)

模拟器启动时 Android System UI 的 ANR 弹窗遮挡了第一轮系统截图。关闭弹窗后重新采集，WebView 和 SQLite 断言已通过。验收脚本顺序为 `seed`、`upgrade`、`verify-cache`。界面夹具从发布批次生成并保存在本机忽略目录。实体 ARM64 和 Android API 24–34 实装升级待现场验证。[Android 验收脚本](../../scripts/check_android_release_update.py)
