// The few Win32 functions the app calls through koffi, bound on first use, which only works on
// Windows. Handles are opaque pointers, null when a function fails, and BOOL results are ints,
// nonzero when the function succeeds.
import koffi from 'koffi'

// A kernel handle, which only the functions below read.
export type Handle = object

function bind() {
    const kernel32 = koffi.load('kernel32.dll')
    koffi.pointer('HANDLE', koffi.opaque())
    const basicLimit = koffi.struct('JOBOBJECT_BASIC_LIMIT_INFORMATION', {
        PerProcessUserTimeLimit: 'int64_t',
        PerJobUserTimeLimit: 'int64_t',
        LimitFlags: 'uint32_t',
        MinimumWorkingSetSize: 'size_t',
        MaximumWorkingSetSize: 'size_t',
        ActiveProcessLimit: 'uint32_t',
        Affinity: 'uintptr_t',
        PriorityClass: 'uint32_t',
        SchedulingClass: 'uint32_t',
    })
    const ioCounters = koffi.struct('IO_COUNTERS', {
        ReadOperationCount: 'uint64_t',
        WriteOperationCount: 'uint64_t',
        OtherOperationCount: 'uint64_t',
        ReadTransferCount: 'uint64_t',
        WriteTransferCount: 'uint64_t',
        OtherTransferCount: 'uint64_t',
    })
    const extendedLimit = koffi.struct('JOBOBJECT_EXTENDED_LIMIT_INFORMATION', {
        BasicLimitInformation: basicLimit,
        IoInfo: ioCounters,
        ProcessMemoryLimit: 'size_t',
        JobMemoryLimit: 'size_t',
        PeakProcessMemoryUsed: 'size_t',
        PeakJobMemoryUsed: 'size_t',
    })
    const accounting = koffi.struct('JOBOBJECT_BASIC_ACCOUNTING_INFORMATION', {
        TotalUserTime: 'int64_t',
        TotalKernelTime: 'int64_t',
        ThisPeriodTotalUserTime: 'int64_t',
        ThisPeriodTotalKernelTime: 'int64_t',
        TotalPageFaultCount: 'uint32_t',
        TotalProcesses: 'uint32_t',
        ActiveProcesses: 'uint32_t',
        TotalTerminatedProcesses: 'uint32_t',
    })
    const startupInfo = koffi.struct('STARTUPINFOW', {
        cb: 'uint32_t',
        lpReserved: 'void *',
        lpDesktop: 'void *',
        lpTitle: 'void *',
        dwX: 'uint32_t',
        dwY: 'uint32_t',
        dwXSize: 'uint32_t',
        dwYSize: 'uint32_t',
        dwXCountChars: 'uint32_t',
        dwYCountChars: 'uint32_t',
        dwFillAttribute: 'uint32_t',
        dwFlags: 'uint32_t',
        wShowWindow: 'uint16_t',
        cbReserved2: 'uint16_t',
        lpReserved2: 'void *',
        hStdInput: 'HANDLE',
        hStdOutput: 'HANDLE',
        hStdError: 'HANDLE',
    })
    const startupInfoEx = koffi.struct('STARTUPINFOEXW', { StartupInfo: startupInfo, lpAttributeList: 'void *' })
    koffi.struct('PROCESS_INFORMATION', { hProcess: 'HANDLE', hThread: 'HANDLE', dwProcessId: 'uint32_t', dwThreadId: 'uint32_t' })
    return {
        extendedLimitSize: koffi.sizeof(extendedLimit),
        accountingSize: koffi.sizeof(accounting),
        startupInfoExSize: koffi.sizeof(startupInfoEx),
        handleSize: koffi.sizeof('HANDLE'),
        CreateJobObjectW: kernel32.func('HANDLE __stdcall CreateJobObjectW(void *attributes, const char16_t *name)'),
        SetInformationJobObject: kernel32.func('int __stdcall SetInformationJobObject(HANDLE job, int infoClass, _In_ JOBOBJECT_EXTENDED_LIMIT_INFORMATION *info, uint32_t length)'),
        QueryInformationJobObject: kernel32.func('int __stdcall QueryInformationJobObject(HANDLE job, int infoClass, _Out_ JOBOBJECT_BASIC_ACCOUNTING_INFORMATION *info, uint32_t length, void *returned)'),
        AssignProcessToJobObject: kernel32.func('int __stdcall AssignProcessToJobObject(HANDLE job, HANDLE process)'),
        TerminateJobObject: kernel32.func('int __stdcall TerminateJobObject(HANDLE job, uint32_t exitCode)'),
        OpenProcess: kernel32.func('HANDLE __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)'),
        // The command line is a buffer, since CreateProcessW may write to it.
        CreateProcessW: kernel32.func('int __stdcall CreateProcessW(const char16_t *application, void *commandLine, void *processAttributes, void *threadAttributes, int inheritHandles, uint32_t flags, void *environment, const char16_t *directory, _In_ STARTUPINFOEXW *startup, _Out_ PROCESS_INFORMATION *info)'),
        // The list and the value of an attribute are memory that koffi.alloc gives, which stays put
        // until CreateProcessW is done with it.
        InitializeProcThreadAttributeList: kernel32.func('int __stdcall InitializeProcThreadAttributeList(void *list, uint32_t count, uint32_t flags, _Inout_ size_t *size)'),
        UpdateProcThreadAttribute: kernel32.func('int __stdcall UpdateProcThreadAttribute(void *list, uint32_t flags, uintptr_t attribute, void *value, size_t size, void *previous, void *returnSize)'),
        DeleteProcThreadAttributeList: kernel32.func('void __stdcall DeleteProcThreadAttributeList(void *list)'),
        ResumeThread: kernel32.func('uint32_t __stdcall ResumeThread(HANDLE thread)'),
        TerminateProcess: kernel32.func('int __stdcall TerminateProcess(HANDLE process, uint32_t exitCode)'),
        WaitForSingleObject: kernel32.func('uint32_t __stdcall WaitForSingleObject(HANDLE handle, uint32_t milliseconds)'),
        GetExitCodeProcess: kernel32.func('int __stdcall GetExitCodeProcess(HANDLE process, _Out_ uint32_t *exitCode)'),
        CreateNamedPipeW: kernel32.func('HANDLE __stdcall CreateNamedPipeW(const char16_t *name, uint32_t openMode, uint32_t pipeMode, uint32_t maxInstances, uint32_t outBufferSize, uint32_t inBufferSize, uint32_t defaultTimeout, void *attributes)'),
        CreateFileW: kernel32.func('HANDLE __stdcall CreateFileW(const char16_t *name, uint32_t access, uint32_t share, void *attributes, uint32_t disposition, uint32_t flags, void *template)'),
        SetHandleInformation: kernel32.func('int __stdcall SetHandleInformation(HANDLE handle, uint32_t mask, uint32_t flags)'),
        MoveFileExW: kernel32.func('int __stdcall MoveFileExW(const char16_t *from, const char16_t *to, uint32_t flags)'),
        CloseHandle: kernel32.func('int __stdcall CloseHandle(HANDLE handle)'),
        GetLastError: kernel32.func('uint32_t __stdcall GetLastError()'),
    }
}

let bound: ReturnType<typeof bind> | undefined

export function kernel32(): ReturnType<typeof bind> {
    return (bound ??= bind())
}

// Whether a handle is INVALID_HANDLE_VALUE, which the functions that open files and pipes return when
// they fail, instead of null.
export function isInvalidHandle(handle: Handle): boolean {
    return koffi.address(handle) === 2n ** 64n - 1n
}

// An error for a Win32 function that failed, with the code GetLastError gives right after it.
export function win32Error(what: string): Error {
    return new Error(`${what} failed with Windows error ${kernel32().GetLastError()}`)
}
