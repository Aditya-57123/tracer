"""Deadlock-free "exit when stdin closes" watcher for Windows.

Why: a thread blocked in a synchronous ReadFile() on the stdin pipe holds that pipe's file-object lock.
Any other call on the same handle then waits until the read returns, which happens only when the app quits.
GetFileType(stdin) is such a call, and the C runtime start-up code of many native DLLs makes it
(numpy/OpenBLAS, onnxruntime, cv2, ...). So the first `import numpy` on a worker thread hung forever, and so
did child processes like ffmpeg that inherit stdin. Here we never block on the pipe. We poll it with
PeekNamedPipe, which returns at once and fails with ERROR_BROKEN_PIPE once the parent has closed its end.
"""
from __future__ import annotations

import os
import sys
import time


def wait_for_stdin_eof(poll: float = 0.5) -> None:
    """Return when the parent closes our stdin pipe (or stdin is unusable)."""
    if os.name != "nt":
        try:
            while sys.stdin.buffer.read1(4096) if hasattr(sys.stdin.buffer, "read1") else sys.stdin.buffer.read(1):
                pass
        except Exception:
            pass
        return
    import ctypes
    import msvcrt
    from ctypes import wintypes

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    peek = k32.PeekNamedPipe
    peek.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p,
                     ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
    peek.restype = wintypes.BOOL
    try:
        h = msvcrt.get_osfhandle(sys.stdin.fileno())
    except (OSError, ValueError, AttributeError):
        return
    avail = wintypes.DWORD(0)
    buf = ctypes.create_string_buffer(4096)
    read = wintypes.DWORD(0)
    rf = k32.ReadFile
    rf.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
    rf.restype = wintypes.BOOL
    while True:
        if not peek(h, None, 0, None, ctypes.byref(avail), None):
            return  # ERROR_BROKEN_PIPE (parent closed it) or any other failure
        if avail.value:
            # Drain what is there (never more than is available, so this does not block).
            if not rf(h, buf, min(avail.value, len(buf)), ctypes.byref(read), None):
                return
            continue
        time.sleep(poll)


def install() -> None:
    """Wrap tracer_engine.server._watch_stdin: first wait for EOF without blocking on the pipe, then run the
    engine's own watcher. Its read now returns EOF at once, so it goes straight to its shutdown sequence."""
    from tracer_engine import server

    if getattr(server, "STDIN_WATCH_NONBLOCKING", False):
        return  # the engine already has a non-blocking watcher
    original = server._watch_stdin
    if getattr(original, "_tracer_shim", False):
        return

    def _watch_stdin(*args, **kwargs):
        wait_for_stdin_eof()
        return original(*args, **kwargs)

    _watch_stdin._tracer_shim = True  # type: ignore[attr-defined]
    server._watch_stdin = _watch_stdin
