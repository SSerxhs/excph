# 平台支持与验证范围

exCPH 使用一套 TypeScript 核心和同一份 VSIX。界面、题目存储、解析协议、
评测流程和浏览器后端不按操作系统复制开发；安装、进程管理和原生内存统计
保留必要的平台适配。

## 当前范围

| 环境 | 安装与运行方式 | 验证情况 | 内存统计 |
| --- | --- | --- | --- |
| Windows x64 | 完整 ZIP 内的 Windows 安装器 | 当前版本在本地验证构建、安装、评测、停止与界面回归 | 支持主进程峰值工作集 |
| macOS Apple 芯片 / Intel | 同一 ZIP 内的 macOS 安装器，同一份 VSIX | 提供安装器；当前版本尚未完成原生验收 | 未实现 |
| Windows ARM64 | 共用核心有对应平台判断 | 尚未原生验收，不声明与 Windows x64 同等覆盖 | 原生 ARM64 宿主不启用 |
| Linux | 代码包含平台适配；需手动安装 VSIX 和加载浏览器后端，无专用安装器 | 尚无完整原生验收记录，不将 Windows 测试通过视为 Linux 实测通过 | 未实现 |
| SSH / WSL / Dev Containers / Codespaces | 扩展宿主和本机浏览器可能位于不同系统或网络环境 | 不在当前本机浏览器共享服务的支持范围 | 不作保证 |
| vscode.dev 等纯网页扩展宿主 | 无本扩展所需的 Node.js 文件系统、进程接口 | 不支持 | 不支持 |

内存统计是可选能力：原生辅助程序不可用时继续评测，不能将缺少该统计解读为
已提供跨平台内存上限或 MLE 判定。

编译器和解释器需在目标系统安装并配置。参数分组语法一致，具体编译选项仍由
所选工具链决定，例如 Windows 的链接器参数需按 macOS/Linux 工具链调整。

旧版 Framework `csc` 在长缓存路径下可能返回 CS1619，可使用较短的生成文件目录；
当前参数处理不保证修复旧编译器的长路径限制。

## 平台适配位置

- `packages/vscode/src/platform/runtime.ts`：Python 命令兼容、.NET 程序名、
  系统工具路径和内存统计能力判断。
- `packages/vscode/src/utils/runProcess.ts`：进程启动、Windows 进程树终止、
  Unix 进程组信号，以及统一的停止期限与输出限制。
- `packages/vscode/src/utils/processMemory.ts`：可选 Windows x64 辅助程序。
- `packages/vscode/src/windows/LocalPeerIdentity.ts`：系统用户身份检查；
  Windows、macOS、Linux 分别采用各自的接口，检查失败仍拒绝连接。
- `installer/windows` 和 `installer/macos`：独立的安装器，共用扩展产物。

`src/windows` 指 VS Code 的多个窗口，并不是一套 Windows 专版核心。
平台分支保留在上述系统边界，不为各平台复制一套评测逻辑。

## 编译器和解释器参数

各组运行配置、编译器和解释器共用 `commandArguments.ts`。
命令栏填写可执行程序名称或完整路径，参数另填。参数字段的规则在各系统一致：

- 空格、Tab、换行分隔参数；单双引号内的空白保留，引号用于分组，不传给程序。
- 引号可与其他文本相邻，例如 `-I"C:\My SDK\include"` 是一个参数。
- 普通路径反斜杠保留，包括 UNC 路径；引号外可用 `\ ` 表示空格。
- 双引号前的一组反斜杠按成对规则处理，`\"` 表示字面双引号，
  引号内以反斜杠结尾的目录可写成 `"C:\My SDK\\"`。
- 单引号内内容原样保留，`""` 或 `''` 可传递一个空参数。
- 不执行 Shell 变量、通配符、管道或命令替换；`$HOME`、`%USERPROFILE%`
  等按字面传给程序。请使用实际路径。
- 未闭合的引号在运行时返回中文错误；仍可打开设置修正原参数。

例如：

```text
-std=c++20 -I"C:\My SDK\include" '-DMESSAGE="hello world"'
-std=c++20 -I"/opt/My SDK/include" '-DMESSAGE="hello world"'
```

编译时直接传递参数数组；原生 C# 编译器也不再经过 Shell 二次拆分。
