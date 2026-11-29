# exCPH 开发指南

当前版本 **0.1.7**。使用方法见[用户指南](user-guide.md)，许可及固定上游提交见[UPSTREAM.md](../../../UPSTREAM.md)。

## 目录与数据

| 目录 | 职责 |
| --- | --- |
| `packages/vscode` | 扩展宿主、评测与设置界面、编译执行、题目及提交管理 |
| `packages/chrome` | 浏览器题目解析、提交适配与结果跟踪 |
| `packages/protocol` | 共享协议、任务与语言类型 |
| `installer` / `tools` | 安装器、构建、发布校验与本地回归 |

扩展入口为 `src/extension.ts`。React 界面在 `src/webview/frontend`，统一设置由 `LanguageSettingsPanel.ts` 管理；编译和执行在 Node.js 宿主完成。批次控制见 `localRunController.ts`，进程、停止及输出限制见 `utils/runProcess.ts`，比较器见 `builtinCheckers.ts`。

题目元数据保存在 `.prob`，大数据在所属 `<短哈希>.prob.data` 目录，运行输出在源码旁 `.cph/o/`，编译缓存为 `.cph-compile-cache`。兼容包名、命令及数据字段不随产品改名。

本地共享服务位于 `127.0.0.1:27121`，校验固定浏览器扩展来源及操作系统用户。浏览器导入路由到最后激活窗口，VS Code 任务和结果归属发起窗口。服务实现见 `src/windows`；此处 windows 指编辑器窗口。登录留在浏览器，提交适配读取页面实时语言，不使用固定编译器 ID，也不能自动重复提交。

## 构建与验证

准备 **Node.js 22 或更高版本**、Corepack 和 pnpm 10.15.1，在根目录运行：

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm run typecheck
corepack pnpm run test
corepack pnpm run package:artifacts
corepack pnpm run bundle:release
```

`package:artifacts` 构建并校验两端；`bundle:release` 生成完整 ZIP 与同版本源码。两者都必须通过 `test:browser` 的逐帧布局检查，自动查找 Chrome/Edge，也可用 `EXCPH_BROWSER_EXECUTABLE` 指定；缺少浏览器或检查失败时停止打包。Windows 本地安装另运行 `corepack pnpm run install:local`，并更新正在使用的浏览器后端。产物见[源码说明](../../../SOURCE.md)。保留最新完整本地 ZIP，先同步私有仓库的 `excph` 分支；公开发布须有明确要求。

本地验证改动，不创建或恢复 GitHub Actions 工作流。常规测试覆盖评测、进程、比较器、存储和设置；选择与改动相关的检查。浏览器回归使用隔离 Chrome/Edge 配置，验证生产界面的导航、布局、编辑草稿与保存失败。真实 OJ 操作使用手动工具；不要发布测试账号或运行记录。

开发宿主工作目录使用 `packages/vscode`，自行配置 `extensionDevelopmentPath`；浏览器加载 `packages/chrome/chrome/unpacked`。源码更新后重新构建、加载。Windows 内存辅助器见[原生程序说明](../native/README.md)，跨平台范围见[平台支持说明](../../../docs/platform-support.md)。

<a id="adding-support-for-a-new-language"></a>

## 扩展语言与站点

新增语言同时更新默认命令、扩展名、语言 Profile、编译/执行、设置及协议 `LanguageId`；提交端补充对站点实时语言选项的匹配。用真实工具链检查参数分组、带空格路径、失败、停止与缓存。

站点能力统一记录在[网站支持范围](../../../docs/site-support.md)。新增适配须区分导入和提交，不能把尚未开放的内部代码写成已支持功能。

<a id="adding-a-new-translation"></a>

## 文案与交付

界面默认中文，保留已有多语言键。设置项仅用简短标签和控件，单位与条件就近显示；入口只在评测视图齿轮，不增加重置按钮。

保留原作者版权、许可原文、修改说明及第三方声明。完整源码包含资源、依赖锁文件、安装器和构建脚本；发布校验排除本机信息、私密文件及生成测试输出。问题反馈使用[本项目 Issues](https://github.com/SSerxhs/excph/issues)。
