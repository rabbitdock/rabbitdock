// The few functions of Linux's C library that the app calls through koffi, bound on first use, which
// only works on Linux with glibc, like Electron needs.
import koffi from 'koffi'

function bind() {
    const libc = koffi.load('libc.so.6')
    return {
        renameat2: libc.func('int renameat2(int fromDir, const char *from, int toDir, const char *to, unsigned int flags)'),
        // Variadic, so a call gives the type of its third argument before it.
        fcntl: libc.func('int fcntl(int fd, int command, ...)'),
    }
}

let bound: ReturnType<typeof bind> | undefined

export function libc(): ReturnType<typeof bind> {
    return (bound ??= bind())
}
