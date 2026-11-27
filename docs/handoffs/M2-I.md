# M2-I 图像生成和素材记录

会话 `pc-9e0f1ee6b2b4`。图像工作流位于 [workflow.ts](../../src/services/image/workflow.ts)，持久化契约见 [records.ts](../../src/services/image/records.ts)。服务设置来自 M1-U 的 `useImageService`。

- `runImage` 按服务的 `canGenerate` / `canEdit` 判断能力。文生图发送 JSON，参考图修改发送包含原图字节的 multipart 请求。兼容返回内联 Base64 或 HTTPS 下载地址。结果下载调用独立接口。图像字节、MIME、真实尺寸和原始提交参数验证后才保存。[Images 请求协议](https://developers.openai.com/api/reference/typescript/resources/images) · [参考图修改](https://developers.openai.com/api/reference/resources/images/methods/edit)
- 原图和生成结果各用独立 `assetId`，改图配方记录 `sourceAssetId`。同项目下可跨会话读取；普通会话以 `sessionId` 隔离。原图可以被多次独立使用，已有原件保持可读。
- `rerunImage` 使用原记录的服务 ID、模型、提示词、选项和原图，结果另存为新素材。服务切换导致原配置不可用时，应提示恢复对应配置。 `readImageComparison` 读取生成结果及参考图，`readImageExport` 提供可交给本机保存或分享的文件名和原始字节。

## 下游接入

- **M2-D。** 提供 `ImageMaterials.read(scope, assetId, signal)`，校验项目或普通会话归属。 `commit(result, blob, signal)` 原子保存原件及记录，返回新的资产 ID，供当前会话显示。引用从原件 ID 转入另一会话时继续走项目素材权限。
- **共享宿主。** `ImageTransport.request` 按服务 ID 从系统凭据中读取密钥并发送 POST，限制授权请求重定向。 `download` 通过独立请求下载结果，且保持 HTTPS。两条调用都传入同一取消信号。前端用 `inspectImage` 解码验证实际尺寸。
- **M4-B。** 备份 `assetId`、项目及会话 ID、`recipe`、输出 MIME 与像素尺寸、字节数、可选的服务修订提示词和创建时间，以及原件字节。恢复时同时迁移 `assetId` 与 `recipe.sourceAssetId`。示例含一张原图、同原图的两次独立修改、一次按原配方重跑，以及四份图像原件。[备份样例](../../output/m2-i-check/workspace-fixture/image-records.json)

## 局部检查

`pnpm type`、图像模块 Oxlint 及 [本地回放](../../output/m2-i-check/check.cjs)通过。回放使用本机测试 HTTP 服务，验证 JSON 生图、multipart 改图、独立无授权下载、同一原图两次修改、使用原模型重新生成、跨会话对照和导出、跨项目拒绝、取消、HTTP 失败及超限时不写入素材。

项目内的生图菜单、原图对照视图和原生凭据请求仍待产品界面与共享宿主接入。

## 项目原件接入

会话 `pc-m1p-7c3a91` 增加 [projectMaterials.ts](../../src/services/image/projectMaterials.ts)。`createProjectImageMaterials(store)` 实现图像工作流的 `ImageMaterials`：

- `commit` 调用 `ProjectWorkspaceStore.importAsset`。文生图的派生类型是 `generated-image`，参考图修改是 `edited-image`，并用 `sourceAssetId` 指向原图。提示词、服务 ID、模型、尺寸、宽高和修订提示词写在派生参数里。
- `read` 调用 `readAssetBytes`。同一项目的其他会话可以读取；没有项目的素材只对记录中的会话可见。跨项目读取抛出 `ProjectAccessError`。
- 原图字节在两次修改后保持不变。`readImageComparison` 能同时取回改图和原图。

局部检查编译 `src/services/image/checkMaterials.ts` 及其依赖后运行，退出码 0。产品菜单没有改。
