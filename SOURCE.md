# 对应源码与构建

本安装包包含 exCPH VS Code 扩展与浏览器后端 0.1.7，以及同版本的 `excph-source.zip`。源码包收录修改版本的源码、安装器、资源、依赖锁文件、构建脚本和许可声明；不包含 node_modules、本机配置、生成测试输出或 Git 元数据。

在线源码：https://github.com/SSerxhs/excph/tree/excph
完整安装包：https://github.com/SSerxhs/excph/raw/refs/heads/excph/release/exCPH.zip
版本记录：https://github.com/SSerxhs/excph/commits/excph

以随包源码为准；线上 excph 分支会随新版更新。源码 ZIP 中的 SOURCE-MANIFEST.json 记录包版本及各源文件 SHA-256，供核对本次交付的源码。

解压源码后，在源码根目录准备 Node.js 22 或更高版本与 Corepack，并运行：

    corepack pnpm install --frozen-lockfile
    corepack pnpm run typecheck
    corepack pnpm run package:artifacts
    corepack pnpm run bundle:release

pnpm 的版本由 package.json 指定（10.15.1）。构建脚本分别位于 packages/vscode 与 packages/chrome；Windows x64 内存辅助器和原版 testlib 比较器的构建步骤见 packages/vscode/native/README.md 和 packages/vscode/native/testlib/README.md。随包原生程序先校验源码、参数和二进制哈希，需重建时以 EXCPH_NATIVE_CXX 指定 MinGW-w64 G++。本地安装另运行 corepack pnpm run install:local。

VS Code 扩展为 GPL-3.0-or-later；浏览器后端和共享协议保留 MIT；第三方组件保留各自许可。随包 UPSTREAM.md、LICENSE 文件、第三方声明及源码中的版权说明应一并保留。
