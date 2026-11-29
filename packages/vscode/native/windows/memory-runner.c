/* SPDX-License-Identifier: GPL-3.0-or-later */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <psapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

/* Quote argv for the Windows CRT, including empty args and trailing slashes. */
static wchar_t *command_line(int argc, wchar_t **argv) {
    size_t capacity = 1;
    for (int i = 0; i < argc; ++i) capacity += 2 * wcslen(argv[i]) + 4;
    if (capacity > 32767) return NULL;
    wchar_t *line = calloc(capacity, sizeof(wchar_t)), *out = line;
    if (!line) return NULL;
    for (int i = 0; i < argc; ++i) {
        if (i) *out++ = L' ';
        *out++ = L'"';
        const wchar_t *p = argv[i];
        for (;;) {
            size_t slashes = 0;
            while (*p == L'\\') { ++slashes; ++p; }
            size_t count = (*p == L'"' || !*p) ? 2 * slashes : slashes;
            while (count--) *out++ = L'\\';
            if (!*p) break;
            if (*p == L'"') *out++ = L'\\';
            *out++ = *p++;
        }
        *out++ = L'"';
    }
    *out = 0;
    return line;
}

static void report(const wchar_t *file, const char *key, unsigned long long value) {
    FILE *out = _wfopen(file, L"wb");
    if (out) { fprintf(out, "{\"%s\":%llu}", key, value); fclose(out); }
}

int wmain(int argc, wchar_t **argv) {
    if (argc < 4) return 125;
    const wchar_t *result_file = argv[1], *stop_file = argv[2];
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
    wchar_t *line = command_line(argc - 3, argv + 3);
    HANDLE job = CreateJobObjectW(NULL, NULL);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    STARTUPINFOW startup = {0};
    startup.cb = sizeof(startup);
    startup.dwFlags = STARTF_USESTDHANDLES;
    HANDLE handles[3] = {0};
    DWORD ids[3] = {STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE};
    int ready = line && job && SetInformationJobObject(job,
        JobObjectExtendedLimitInformation, &limits, sizeof(limits));
    for (int i = 0; ready && i < 3; ++i)
        ready = DuplicateHandle(GetCurrentProcess(), GetStdHandle(ids[i]),
            GetCurrentProcess(), &handles[i], 0, TRUE, DUPLICATE_SAME_ACCESS);
    startup.hStdInput = handles[0];
    startup.hStdOutput = handles[1];
    startup.hStdError = handles[2];
    PROCESS_INFORMATION child = {0};
    if (!ready) {
        report(result_file, "retryWithoutMemory", 1);
    } else if (!CreateProcessW(NULL, line, NULL, NULL, TRUE, CREATE_SUSPENDED,
                              NULL, NULL, &startup, &child)) {
        report(result_file, "launchErrorCode", GetLastError());
    } else if (!AssignProcessToJobObject(job, child.hProcess)) {
        /* The suspended target has never executed: retrying is safe. */
        TerminateProcess(child.hProcess, 125);
        WaitForSingleObject(child.hProcess, INFINITE);
        report(result_file, "retryWithoutMemory", 1);
    } else if (ResumeThread(child.hThread) == (DWORD)-1) {
        TerminateJobObject(job, 125);
        WaitForSingleObject(child.hProcess, INFINITE);
        report(result_file, "retryWithoutMemory", 1);
    } else {
        while (WaitForSingleObject(child.hProcess, 20) == WAIT_TIMEOUT) {
            if (GetFileAttributesW(stop_file) != INVALID_FILE_ATTRIBUTES)
                TerminateJobObject(job, 1);
        }
        /* Windows retains PeakWorkingSetSize after exit: short-lived peaks count. */
        PROCESS_MEMORY_COUNTERS memory = {0};
        if (GetProcessMemoryInfo(child.hProcess, &memory, sizeof(memory)))
            report(result_file, "peakMemoryBytes", memory.PeakWorkingSetSize);
        DWORD code = 1;
        GetExitCodeProcess(child.hProcess, &code);
        CloseHandle(child.hThread);
        CloseHandle(child.hProcess);
        for (int i = 0; i < 3; ++i) if (handles[i]) CloseHandle(handles[i]);
        CloseHandle(job); /* Also closes any remaining descendants' pipes. */
        free(line);
        ExitProcess(code);
    }
    if (child.hThread) CloseHandle(child.hThread);
    if (child.hProcess) CloseHandle(child.hProcess);
    for (int i = 0; i < 3; ++i) if (handles[i]) CloseHandle(handles[i]);
    if (job) CloseHandle(job);
    free(line);
    return 125;
}
