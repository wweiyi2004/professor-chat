# M12 文件读取与原件核查

PDF.js 读取页树、字体编码和 ToUnicode 映射。升级时从保存的原件重新索引旧 PDF、有编码异常的文本和旧版 Excel 文件。保存于历史回答的引用保留原始摘录，发生变化的索引使用新片段 ID。用户可以在来源面板选择原件的当前页。

标准模型路径发送完整解析正文。超过请求大小限制时显示拆分提示。UTF-8、带 BOM 的 UTF-16 LE/BE、Excel 97–2003 XLS 以及 DOCX 正文中的内嵌图片已接入。视觉模型接收 DOCX 的可用图片，文字模型显示省略的图片数量。服务端原件路径继续按照当前服务和凭据上传，卡片标明由服务解析。未支持的输入按文件反馈，批选中的有效文件保留。

草稿附件显示当前模型的读取范围，历史附件可展开详情。文件预检供聊天输入、项目、素材库和 Android 分享入口共用。

## 验证

- 服务模块使用现有编译输出运行 `node scripts/check_file_reading.mjs <compiled>`，验证中文 PDF 与页序、XLS 工作表、DOCX 内嵌图片、UTF-16、长 CSV 末行、混合文件、历史图片提示及索引升级。可附加两个之前审查所用的样例目录以同时验证真实文件。
- `node scripts/check_file_reading.mjs --browser` 使用 Edge 从打包的资源目录启动 PDF.js 模块 Worker，核对中文与页序、XLS、Word 图片、混合文件和完整 CSV。
- 原有 `src/services/project/checkProject.ts` 检查通过，文件专项的 Lint 通过。双端完整构建与候选包验证由 M12-UX / M12-AQA 登记。
