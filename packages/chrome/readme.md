# exCPH 浏览器后端

exCPH 0.1.7 配套的 Chrome/Edge 扩展，由 SSerxhs 在 cph-submit 基础上维护，采用 MIT 许可。用于导入题目和比赛，并向支持的站点提交代码、跟踪结果。具体能力见[网站支持范围](../../docs/site-support.md)。

## 使用

使用[完整安装包](https://github.com/SSerxhs/excph/raw/refs/heads/excph/release/exCPH.zip)中的安装器安装后端。在浏览器扩展页开启开发者模式，加载安装器给出的 `chrome-unpacked` 目录。更新时覆盖同一目录并重新加载两个扩展；后端尚未上架扩展商店。

打开题目页面后点击 exCPH 图标，题目发给最近激活的 VS Code 窗口。VS Code 发起的提交及结果固定属于发起窗口；同一时间连接一个浏览器后端实例。登录与人机验证在浏览器中处理。更多操作见[用户指南](../vscode/docs/user-guide.md)，数据处理见[隐私说明](privacy-policy.md)。

## 构建

在仓库根目录准备 Node.js 22 或更高版本、Corepack 与 pnpm，并运行：

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm --filter cph-submit webpack
corepack pnpm --filter cph-submit package
```

生成 `chrome/extension.zip` 和 `chrome/unpacked`。`cph-submit` 保留为内部包名。单元测试为 `corepack pnpm --filter cph-submit test:unit`。

## 来源与反馈

原作者 MIT 版权和许可见 [LICENSE](LICENSE)，固定上游提交及第三方声明见 [UPSTREAM.md](../../UPSTREAM.md)。源码位于 [excph 分支](https://github.com/SSerxhs/excph/tree/excph/packages/chrome)。[反馈问题](https://github.com/SSerxhs/excph/issues)时请注明版本、题目链接及复现步骤。
