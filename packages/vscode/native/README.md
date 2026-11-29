# Windows 内存统计

`windows/memory-runner.c` 与本扩展同属 GPL-3.0-or-later。预编译的 x64 程序随 VSIX 分发，不依赖用户安装编译器或 PowerShell。

内存标记展示主进程的峰值工作集（RSS，按 1024 进位的 KB/MB），包括语言运行时，不累计子进程。使用 Windows `GetProcessMemoryInfo` 的 `PeakWorkingSetSize`，退出后读取也能捕获快速申请、释放的峰值。Job Object 用于停止所属进程树，不设置内存上限，不判 MLE。

当前支持 Windows x64；其他平台或统计不可用时显示 `—`，继续正常评测。统计程序的建立失败会在目标程序尚未执行时回退到原运行方式。标准输入、输出、错误与统计文件分离。

修改源码后，在 Windows 上设置 `EXCPH_NATIVE_CC` 为 MinGW-w64 GCC 路径，执行 `node tools/build-memory-runner.js`。发布构建核对源码及二进制 SHA-256；已有匹配的预编译文件时无需编译器。构建参数不写入时间戳。

随程序静态链接的 MinGW-w64 CRT 和 GCC 运行库保留完整版权、许可及 GCC Runtime Library Exception，见 [third-party/NOTICE.md](third-party/NOTICE.md)。
