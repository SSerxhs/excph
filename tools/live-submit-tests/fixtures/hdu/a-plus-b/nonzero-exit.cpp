#include <windows.h>

int main() {
    // A Win32 exception exit status, without performing an invalid access.
    ExitProcess(EXCEPTION_ACCESS_VIOLATION);
}
