# 文件判题

`upstream/testlib.h` 和 `upstream/checkers/*.cpp` 保留 testlib 原始字节，来源为 https://github.com/MikeMirzayanov/testlib/tree/1e4e8a24c79c6bad3becbdb5a332ffc352b7d5dd ，使用 MIT 许可证，见 `../../third-party/testlib-LICENSE.txt`。

`driver.cpp` 将原版 lcmp、wcmp、ncmp、nyesno、rcmp4、rcmp6、rcmp9 放入独立命名空间并选择其中一个执行。原版文件未修改。Windows 包装层用 `_wfopen` 读取借用的 Unicode 路径，再接入 testlib 的文件读取器，不复制测试点内容。原始退出码决定 AC、WA、ERR；64 KiB 以内的报告只用于提取行号或项号，报告正文不发送到界面。

`fcmp.cpp` 用于核对上游的逐行比较规则；其规则不等同于 exCPH 的 `trimcmp`，因此默认 `trimcmp` 继续使用流式比较。没有适用原生程序的平台也继续使用流式比较。

在 Windows 使用 MinGW-w64 G++ 运行 `node tools/build-testlib-checker.js`，或以 `EXCPH_NATIVE_CXX` 指定编译器。产物为 `native/win32-x64/testlib-checker.exe`，源码与二进制校验值保存在旁边的 `testlib-checker.build.json`。现有 MinGW/GCC 运行库声明同样覆盖静态链接的 libgcc 和 libstdc++，见 `../third-party/`。

GCC 13.2.0 的 `-Os` 在该上游 revision 上会错误判定浮点比较：原版 rcmp4 对预期 `2.0`、实际 `3.0` 返回 AC；`-O0` 返回正确 WA。构建采用已通过真实判题回归的 `-O0`，并保留剥离符号、静态运行库、零 PE 时间戳和文件路径映射。
