# Professor Chat 官网

官网沿用 MuBangumi 的 GitHub Pages 发布方式。首屏包含产品说明、版本入口和可交互的示例，之后是工作区功能、实际 Windows / Android 截图、平台下载和常见问题。示例中的书店数据为虚构数据，界面截图来源见[媒体记录](m14-media.md)。

页面支持切换演示、回放示例输出、键盘切换标签、截图放大、深浅主题和系统减少动态效果偏好。页面、图片与显示字体均从本站加载。

平台下载入口是稳定的站内链接。每次打开入口或重新点击下载都会重新读取 GitHub 最新正式 Release，并核对平台、文件名、上传状态和下载地址。访问限流、离线、资产缺失或记录异常时提供官方 Latest 页面。旧页面无需重新部署即可获取新安装包。

[官网](https://blog.wweiyi.com/professor-chat/) · [发布工作流](../../.github/workflows/pages.yml) · [下载回归](../../scripts/check_showcase.mjs) · [界面与动效回归](../../scripts/check_showcase_browser.py)
