# 上游来源、修改版本与开源许可

exCPH 是在以下上游基础上修改的版本，由 SSerxhs 维护。本次介绍、中文文档、界面和运行配置修改日期为 **2026-11-29**，VS Code 扩展与浏览器后端版本均为 **0.1.7**。根目录工具、安装器和文档采用 GPL-3.0-or-later；各组件继续适用各自许可，范围见 LICENSES.md。

## 上游基线

- VS Code 扩展：[agrawal-d/cph](https://github.com/agrawal-d/cph)，提交 `b9323099da46495df057e692bc6b37b51dd0a0ba`；该提交 manifest 版本 `2077.0.0`，许可 GPL-3.0-or-later。
- 浏览器后端：[agrawal-d/cph-submit](https://github.com/agrawal-d/cph-submit)，提交 `d55ff8c9cc3fd0f13e4b246ba9a71553b8235485`；该提交版本 `1.0.0`，包元数据声明作者 Divyanshu Agrawal、许可 MIT。
- 题目解析行为参考：[jmerle/competitive-companion](https://github.com/jmerle/competitive-companion)，提交 `df90fabb52e8f566ea3382405e22d246af5d6a69`。

本项目从整理后的源码建立独立仓库，不迁移旧项目的 Git 历史、内部验证报告或上游运营配置。以上固定提交用于记录来源，本项目版本不代表上游发布版本。

## CPH 与 exCPH 的版权和许可

保留原版权声明：**Copyright (C) 2019 - Present Divyanshu Agrawal**。

exCPH 修改：Copyright (c) 2026 SSerxhs。修改包括浏览器多 OJ 导入与提交、本地运行与比较器、测试点管理、多窗口路由、设置、中文文案和安装交付；具体版本变化见版本记录。

`packages/vscode` 继续采用 GPL-3.0-or-later，完整英文原文在 packages/vscode/LICENSE，随包 LICENSE-VSCODE-GPL-3.0.txt 保留同一文本。原作者版权、GPL 声明与不附担保的声明未移除。

`packages/chrome` 继续采用 MIT。固定上游提交没有单独 LICENSE 文件，因此本项目依据其明确的 MIT 包元数据补充完整标准 MIT 条款与原作者署名，不推测原作者版权年份；见 packages/chrome/LICENSE 及随包 LICENSE-CHROME-MIT.txt。

共享协议 `packages/protocol` 为本项目编写，保留其 MIT 版权声明与完整条款；包版本和工作区版本 `0.1.7` 不随产品介绍重命名。

## 第三方组件

浏览器解析器为参考 Competitive Companion 的公开 MIT 解析行为和通信格式所写的独立实现，MIT 浏览器包不包含 CCHv2 解析器代码。

MikeMirzayanov/testlib 提交 `1e4e8a24c79c6bad3becbdb5a332ffc352b7d5dd` 的原版头文件和比较器保存在 packages/vscode/native/testlib/upstream/，Windows x64 文件判题通过独立包装程序调用。原文件字节未修改；Unicode 路径包装、构建参数和平台回退说明见该目录 README.md。`doubleCompare` 的有限数值分支另被改写为 TypeScript，供文本比较和流式回退使用。原 MIT 许可、版权和修改说明保留在 packages/vscode/third-party/ 及发布包。

PDF.js `4.10.38` 保留 Mozilla Foundation 版权和完整 Apache-2.0，位于 packages/chrome/third-party/。PDFJS-NOTICE.txt 说明 exCPH 对 Node.js 回退分支的 import.meta.url 构建替换；这是本项目提供的修改说明。浏览器包同时保留原有 PDF.js 版权 sidecar。

实际打包的运行依赖在构建时生成完整 THIRD-PARTY-NOTICES 文件，列出包名、版本、来源、许可和原条款。VS Code 的 codicons 字体与相关代码分别保留 Microsoft Corporation 署名及 CC-BY-4.0/MIT 文本。依赖公告与手写第三方修改说明均随相应扩展及完整安装包提供。

图标资源沿用上述固定上游提交：VS Code 的 icon.png、static/play.png、static/panel-view-icon.svg，以及浏览器的 icon-48.png。panel-view-icon.svg 的图形与 [Simple Icons 的 Codeforces 图标](https://github.com/simple-icons/simple-icons/blob/develop/icons/codeforces.svg)一致；Simple Icons 采用 CC0-1.0。codicons 的单独署名和许可仍按前述说明保留。

## 对应源码

完整安装包包含同版本 `excph-source.zip` 和 SOURCE.md，提供源码、资源、锁文件、安装器及构建脚本。在线访问 [本项目 excph 分支](https://github.com/SSerxhs/excph/tree/excph)，下载二进制与对应源码无需付费。随包源码清单可用于核对本次发布内容；线上分支后续会更新。

请在再分发时保留各组件版权、许可、修改说明和对应源码获取方式。软件按其适用开源协议提供，不附带任何担保。
