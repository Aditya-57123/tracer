"""Engine entry point, used by both the frozen build (PyInstaller script) and `tauri dev` (debug shell).

It runs `tracer_engine.server.main()` after swapping in the non-blocking stdin watcher from stdin_watch.py.
A blocking read on the stdin pipe deadlocks native-DLL loads on Windows (see stdin_watch.py).
"""
import sys

import stdin_watch

stdin_watch.install()

from tracer_engine.server import main  # noqa: E402

sys.exit(main())
