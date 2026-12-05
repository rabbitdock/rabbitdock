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
    return {
        extendedLimitSize: koffi.sizeof(extendedLimit),
        accountingSize: koffi.sizeof(accounting),
        CreateJobObjectW: kernel32.func('HANDLE __stdcall CreateJobObjectW(void *attributes, const char16_t *name)'),
        SetInformationJobObject: kernel32.func('int __stdcall SetInformationJobObject(HANDLE job, int infoClass, _In_ JOBOBJECT_EXTENDED_LIMIT_INFORMATION *info, uint32_t length)'),
        QueryInformationJobObject: kernel32.func('int __stdcall QueryInformationJobObject(HANDLE job, int infoClass, _Out_ JOBOBJECT_BASIC_ACCOUNTING_INFORMATION *info, uint32_t length, void *returned)'),
        AssignProcessToJobObject: kernel32.func('int __stdcall AssignProcessToJobObject(HANDLE job, HANDLE process)'),
        TerminateJobObject: kernel32.func('int __stdcall TerminateJobObject(HANDLE job, uint32_t exitCode)'),
        OpenProcess: kernel32.func('HANDLE __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)'),
        CloseHandle: kernel32.func('int __stdcall CloseHandle(HANDLE handle)'),
        GetLastError: kernel32.func('uint32_t __stdcall GetLastError()'),
    }
}

let bound: ReturnType<typeof bind> | undefined

export function kernel32(): ReturnType<typeof bind> {
    return (bound ??= bind())
}

// An error for a Win32 function that failed, with the code GetLastError gives right after it.
export function win32Error(what: string): Error {
    return new Error(`${what} failed with Windows error ${kernel32().GetLastError()}`)
}
