# Windows 原生程序的运行库许可

`memory-runner.exe` 和 `testlib-checker.exe` 使用 MinGW-Builds 提供的 GCC 13.2.0（x86_64、win32 线程、SEH、UCRT、rt_v11、rev0）构建。该工具链的 MinGW-w64 头文件版本为 11.0.1，构建器版本为 MinGW-W64-builds-5.0.0。

工具链来源：[13.2.0-rt_v11-rev0 发布页](https://github.com/niXman/mingw-builds-binaries/releases/tag/13.2.0-rt_v11-rev0)，文件名为 `x86_64-13.2.0-release-win32-seh-ucrt-rt_v11-rev0.7z`。GCC 源码来源：https://ftpmirror.gnu.org/gnu/gcc/gcc-13.2.0/gcc-13.2.0.tar.xz 。

2026-11-29 使用这份工具链和项目构建参数核对，`memory-runner.exe` 重建结果与随包程序 SHA-256 一致：`69bedf2c55f240a5a7523e123e81327497bc509ad56e17815070914003dfa89b`。链接记录确认该程序包含 MinGW-w64 CRT 与 `libgcc` 的 `_chkstk_ms.o`、`_ctors.o`；Windows UCRT 和系统 DLL 由系统提供。

以下文件逐字复制自该工具链的 `licenses/`，未修改条款或版权声明：

| 随包文件 | 工具链中的原文件 | SHA-256 |
| --- | --- | --- |
| `COPYING.MinGW-w64-runtime.txt` | `mingw-w64/COPYING.MinGW-w64-runtime.txt` | `e7a33fd8d164abd188ee629bbe3b07912419b29192a6bbfdce29de0ad4f0e7fb` |
| `COPYING.RUNTIME.GCC.txt` | `gcc/COPYING.RUNTIME` | `90077ba306ee9d8ed966cab1b4abd69b6e728acf08777283cc50283cd9503fa6` |
| `COPYING3.GCC.txt` | `gcc/COPYING3` | `0b383d5a63da644f628d99c33976ea6487ed89aaa59f0b3257992deac1171e6b` |

MinGW-w64 原文要求二进制分发保留相应版权、许可和免责声明；按其指引保留完整运行库公告。该公告覆盖工具链可能链接的多个组件，不表示本程序使用了其中的全部组件。GCC 运行库适用 GPLv3 与 GCC Runtime Library Exception 3.1；两个程序使用普通 GCC 编译流程。testlib 程序静态链接 libgcc 和 libstdc++，其原版 testlib 源码保留 MIT，exCPH 包装代码及内存统计 C 源码采用 GPL-3.0-or-later。testlib 程序的源码、参数和二进制校验值见 `../win32-x64/testlib-checker.build.json`。

这些文件随 VSIX 的 `native/third-party/`、完整安装包的 `native-third-party/` 和对应源码一并分发。
