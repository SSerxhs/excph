// Select an unmodified upstream checker and borrow its three input files.
#include <windows.h>
#include <cstdio>
#include <string>
#include <vector>
#include <sstream>
#include "upstream/testlib.h"

static std::vector<std::wstring> filePaths;

static void openBorrowedFile(InStream& stream, const std::wstring& path, TMode mode, const char* name) {
    FILE* file = _wfopen(path.c_str(), L"rb");
    if (!file)
        quitf(_fail, "Cannot open checker data file");
    if (_fseeki64(file, 0, SEEK_END) != 0)
        quitf(_fail, "Cannot inspect checker data file");
    const long long size = _ftelli64(file);
    if (size < 0 || _fseeki64(file, 0, SEEK_SET) != 0)
        quitf(_fail, "Cannot inspect checker data file");
    if (static_cast<unsigned long long>(size) > stream.maxFileSize)
        quitf(_fail, "Checker data file exceeds testlib size limit");
    stream.close();
    stream.init(file, mode);
    stream.name = name;
}

// testlib's narrow filename API cannot open every Windows Unicode path.
// Retain its original registration, then replace the empty NUL readers with
// borrowed wide-path FILE readers. No testcase is copied into a string.
static void registerBorrowedTestlibCmd(int argc, char* argv[]) {
    (void)argc;
    char empty[] = "NUL";
    char* registration[] = {argv[0], empty, empty, empty};
    registerTestlibCmd(4, registration);
    openBorrowedFile(inf, filePaths[0], _input, "input");
    openBorrowedFile(ouf, filePaths[1], _output, "output");
    ouf.skipBom();
    openBorrowedFile(ans, filePaths[2], _answer, "answer");
}

#define registerTestlibCmd registerBorrowedTestlibCmd
#define main checkerMain
namespace checker_lcmp {
#include "upstream/checkers/lcmp.cpp"
}
namespace checker_wcmp {
#include "upstream/checkers/wcmp.cpp"
}
namespace checker_ncmp {
#include "upstream/checkers/ncmp.cpp"
}
namespace checker_nyesno {
#include "upstream/checkers/nyesno.cpp"
}
namespace checker_rcmp4 {
#include "upstream/checkers/rcmp4.cpp"
}
namespace checker_rcmp6 {
#include "upstream/checkers/rcmp6.cpp"
}
namespace checker_rcmp9 {
#include "upstream/checkers/rcmp9.cpp"
}
#undef main
#undef registerTestlibCmd

int wmain(int argc, wchar_t* argv[]) {
    if (argc != 5)
        return 3;
    filePaths.assign(argv + 2, argv + 5);
    std::string id;
    for (const wchar_t* p = argv[1]; *p; ++p) {
        if (*p < L'a' || *p > L'z') {
            if (*p < L'0' || *p > L'9')
                return 3;
        }
        id.push_back(static_cast<char>(*p));
    }
    char* checkerArgv[] = {const_cast<char*>(id.c_str())};
    if (id == "lcmp") return checker_lcmp::checkerMain(1, checkerArgv);
    if (id == "wcmp") return checker_wcmp::checkerMain(1, checkerArgv);
    if (id == "ncmp") return checker_ncmp::checkerMain(1, checkerArgv);
    if (id == "nyesno") return checker_nyesno::checkerMain(1, checkerArgv);
    if (id == "rcmp4") return checker_rcmp4::checkerMain(1, checkerArgv);
    if (id == "rcmp6") return checker_rcmp6::checkerMain(1, checkerArgv);
    if (id == "rcmp9") return checker_rcmp9::checkerMain(1, checkerArgv);
    return 3;
}
