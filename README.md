# exCPH

中文竞赛编程助手，包含 VS Code 扩展与 Chrome/Edge 浏览器后端。当前版本 **0.1.7**，由 SSerxhs 在 CPH 基础上维护。

## 主要功能

- 从浏览器导入题目、比赛与样例，兼容 Competitive Companion。
- 本地编译评测、比较输出、管理测试点；各语言可独立配置多组运行。
- 向支持的 OJ 提交代码并跟踪结果（洛谷不支持提交）。具体能力见[网站支持范围](docs/site-support.md)。

## 安装与使用

下载[完整安装包](https://github.com/SSerxhs/excph/raw/refs/heads/excph/release/exCPH.zip)，解压后运行 Windows 的 `一键安装.cmd` 或 macOS 的 `安装.command`，按提示安装 VSIX 并加载浏览器后端。Linux 需手动安装，验证范围见[平台支持说明](docs/platform-support.md)。升级时直接覆盖安装 VSIX 和同一后端目录，再重新加载两个扩展；同一 VS Code Profile 内保留已有设置。

在 VS Code 打开文件夹，浏览器打开题目后点击 exCPH 图标。默认 `Ctrl+Alt+B` 运行、`Ctrl+Alt+S` 提交。编译器与解释器需自行安装；设置从评测视图右上角齿轮进入。详情见[用户指南](packages/vscode/docs/user-guide.md)。

## 开发与源码

源码位于 [excph 分支](https://github.com/SSerxhs/excph/tree/excph)，完整安装包附带同版本 `excph-source.zip`。构建需要 **Node.js 22 或更高版本**、Corepack 与 pnpm 10.15.1，步骤见[源码说明](SOURCE.md)和[开发指南](packages/vscode/docs/dev-guide.md)。项目在本地验证，不保留 GitHub Actions 自动测试工作流。

## 许可与反馈

VS Code 扩展及根目录采用 GPL-3.0-or-later；浏览器后端和共享协议采用 MIT。版权与第三方声明见[许可范围](LICENSES.md)及[上游来源](UPSTREAM.md)。保留原作者版权：**Copyright (C) 2019 - Present Divyanshu Agrawal**。

[反馈问题](https://github.com/SSerxhs/excph/issues)请附版本、题目链接与复现步骤，公开日志前检查个人信息；数据处理见[隐私说明](packages/chrome/privacy-policy.md)。
