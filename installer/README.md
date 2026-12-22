# Building and running Tracer

Tracer has three parts:

- the **engine**: Python, in `engine/`;
- the **UI**: React + Vite, in `app/src/`;
- the **shell**: Tauri 2 / Rust, in `app/src-tauri/`. It opens the window and starts the engine as a child process.

## Prerequisites (once)

- **Python 3.12** and the engine venv:
  `py -3.12 -m venv engine\.venv`, then `engine\.venv\Scripts\pip install -e "engine[dev]"`.
  The `dev` extra brings in pytest, httpx and PyInstaller.
- **Node 20+**, then run `npm ci` in `app\`.
- **Rust (MSVC)** from rustup, plus the **Visual Studio 2022 Build Tools** with the "Desktop development with C++" workload.
  - If `cargo` isn't on your PATH, add `%USERPROFILE%\.cargo\bin`.
- **WebView2**: already installed on Windows 11. The installer embeds the bootstrapper for older systems.

## Development

```powershell
cd app
npx tauri dev          # or: npm run tauri dev, if package.json has  "tauri": "tauri"
```

`tauri dev` does the following:

1. It runs `npm run dev`, which starts Vite on <http://localhost:1420>.
2. It builds the Rust shell in debug mode and opens the window.
3. The shell then starts the engine:
   `engine\.venv\Scripts\python.exe -m tracer_engine.server --port 0 --token <random>`, with `engine\` as the working directory.
   - To use a different Python, set `TRACER_ENGINE_PYTHON`.

**UI only, in a browser, without Tauri:**

```powershell
engine\.venv\Scripts\python.exe -m tracer_engine.server --port 8770 --token dev   # from engine\
cd app; $env:VITE_TRACER_URL="http://127.0.0.1:8770"; $env:VITE_TRACER_TOKEN="dev"; npm run dev
```

### How the shell and the engine connect

1. The shell creates a random 32-byte token (64 hex characters) for the session and starts the engine:
   - Debug builds: the venv Python running `installer\shim\entry.py`, the same entry point as the frozen build.
     It falls back to `-m tracer_engine.server` if that file is missing.
   - Release builds: `<resources>\engine\tracer-engine.exe --models-dir <resources>\models`. On Windows,
     `<resources>` is the folder holding `tracer.exe`.
   - The engine is started with `CREATE_NO_WINDOW`, so no console window appears.
2. The engine's pipes:
   - **stdin** is piped and held by the shell. The engine exits when stdin reaches EOF.
     The shim watches the pipe without blocking; see "Stdin deadlock" below.
   - **stderr** is appended to `%LOCALAPPDATA%\Tracer\logs\engine.log`. The log rotates to `engine.log.1` at 5 MB.
   - **stdout** is read line by line until `TRACER_READY {"port": N, "version": "…"}`. Later lines are copied to the same log.
3. The `engine_info` command:
   - Before the ready line arrives, it returns the error `"starting"`. The UI shows its loader and retries.
   - Afterwards, it returns `{url: "http://127.0.0.1:N", token}`.
   - After a final failure, it returns `"engine failed: …"`.
4. Supervision (`src-tauri\src\engine.rs`):
   - **Start timeout:** if no ready line arrives within 300 s, the engine is killed and counted as a failure.
     - The log says `engine did not report ready within 300 s`. Each start logs `engine ready on port N … after X s`.
     - Normal starts take 10–35 s. The first start after an upgrade migrates the index first, at ~15 s per
       200k files, and the UI keeps its splash up meanwhile.
   - **stderr** is piped through the shell into `engine.log`, and the shell keeps its last lines.
     - When the engine exits before it is ready with code 1 or 2 (configuration errors such as an unusable
       data folder), the shell does **not** restart it. It emits `engine-failed` with the engine's own error
       line, e.g. `engine exited before it was ready (exit code: 1): tracer-engine: cannot open the index in …`.
     - Exception: code 1 on a restart that asked for the old port means "port taken", so the shell retries on any port.
   - The engine also keeps its own rotating log at `%LOCALAPPDATA%\Tracer\logs\tracer-engine.log`.
   - **Restarts:** if the engine dies, before or after it was ready, the shell restarts it up to 2 times.
     - The restart keeps the session token and asks for the same port, so an open UI keeps working.
       If that port is taken, the next attempt uses any free port.
     - Events: `engine-exited` (with the exit code), then `engine-restarting` (with the reason), then `engine-ready` again.
   - **Final failure:** after 2 restarts the shell emits `engine-failed`. The UI can then call the `restart_engine`
     command to try again with a fresh budget.
   - **Stale engine:** `logs\engine.pid` records the running engine's PID and exe path. At start-up, a process
     still running with that PID and the same exe path is a leftover from a crashed session, and it is stopped
     before a new engine starts. Other processes, such as a dev engine started by hand, are never touched.
5. Shutdown:
   - **On `RunEvent::Exit`:** the shell closes stdin, waits up to 1.5 s, then kills the process. It never restarts during exit.
   - **If the shell crashes:** the engine sits in a Windows Job Object with `KILL_ON_JOB_CLOSE`, so Windows kills it.
     - The job also has `SILENT_BREAKAWAY_OK`. Programs the engine launches ("Open with Windows") are therefore not in the job, and keep running after Tracer closes.
     - In debug, the venv `python.exe` is a small launcher that starts the real interpreter. That child is outside the job, so in dev it stops through stdin EOF instead.
6. Other shell behaviour:
   - **Single instance** (`tauri-plugin-single-instance`): a second launch exits at once and focuses the
     existing window, so it never starts a second engine.
   - **Window size, position and maximised state** are remembered (`tauri-plugin-window-state`, stored in
     `%APPDATA%\ai.batohi.tracer\`).

## Release build (installer)

```powershell
powershell -ExecutionPolicy Bypass -File installer\build_all.ps1
```

| Step | Script | Output |
|---|---|---|
| 1. Freeze the engine | `installer\build_engine.py` (PyInstaller, onedir, console subsystem) | `installer\dist\engine\tracer-engine.exe` (+ `_internal\`, `bin\ffmpeg.exe`, `bin\ffprobe.exe`) |
| 2. CLIP models | `installer\copy_models.py` | `installer\dist\models\models--Qdrant--clip-ViT-B-32-{vision,text}\` |
| 3. App + installer | `npx tauri build --config src-tauri\tauri.release.conf.json` | `app\src-tauri\target\release\bundle\nsis\Tracer_0.1.0_x64-setup.exe` |

Notes on the steps:

- **Step 2** copies the two public fastembed CLIP caches and nothing else. It looks for them in this order:
  1. `--src`
  2. `%TRACER_MODELS%`
  3. `%LOCALAPPDATA%\PhotoVault\models\clip` (an older sister app's model cache, if present)
  4. `%LOCALAPPDATA%\Tracer\models`

  On a fresh machine or in CI, `copy_models.py --download` fetches both models from Hugging Face first.
- **Step 3:** `tauri.release.conf.json` maps `installer/dist/engine/` → `engine/` and `installer/dist/models/` → `models/` in the app's resources.
  - Plain `tauri dev` and `tauri build` don't need those folders.
- The installer is **NSIS, per-user** (`installMode: currentUser`). It needs no admin rights and embeds the WebView2 bootstrapper.

**Options:**
- `-SkipEngine` and `-SkipModels` reuse the existing `dist\` folders.
- `-FfmpegDir <dir>` chooses where `ffmpeg.exe` and `ffprobe.exe` come from. By default they come from `%TRACER_FFMPEG_DIR%` if set, else from `ffmpeg` / `ffprobe` on PATH. Prefer an LGPL build (see the licence notes below).

**Quick compile check of the shell, without making an installer:**
`npx tauri build --debug --no-bundle`, or `cargo check` in `app\src-tauri`.

### Exact steps, run by hand (tested 2026-12-12)

From the repo root, in PowerShell:

```powershell
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
$env:CARGO_BUILD_JOBS = 4                                   # keeps the LTO build's memory use sane
engine\.venv\Scripts\python installer\build_engine.py        # ~12 min (PyInstaller analysis is slow)
engine\.venv\Scripts\python installer\copy_models.py         # ~1 min
cd app; npx tauri build --config src-tauri/tauri.release.conf.json   # ~11 min Rust + NSIS LZMA time
```

The first `tauri build` downloads the NSIS toolchain into `%LOCALAPPDATA%\tauri\` (not a system install).
A cold release build of all Rust dependencies takes much longer (~30–45 min with 4 jobs).

**Outputs and sizes**

| Artefact | Size |
|---|---|
| `installer\dist\engine\` (onedir) | 808 MB, of which `bin\ffmpeg.exe` + `bin\ffprobe.exe` = 460 MB, `_internal\cv2` 132 MB, `onnxruntime` 51 MB |
| `installer\dist\models\` | 608 MB (vision 352 MB + text 256 MB) |
| `app\src-tauri\target\release\tracer.exe` | 4 MB |
| `app\src-tauri\target\release\bundle\nsis\Tracer_0.1.0_x64-setup.exe` | SETUP_SIZE |

**Testing without installing.** On Windows, Tauri's `resource_dir()` is the folder holding the exe. The build
copies the resources to `target\release\engine\` and `target\release\models\`, the same layout NSIS
installs into `$INSTDIR`. So `target\release\tracer.exe` can be run in place. Check
`%LOCALAPPDATA%\Tracer\logs\engine.log` for the `TRACER_READY` line.

**Testing the frozen engine alone** (synthetic data only):

```powershell
installer\dist\engine\tracer-engine.exe --port 0 --token t --data-dir $env:TEMP\tracer-test --models-dir installer\dist\models
```

Then `POST /api/roots {"path": "<a folder of generated test files>"}` and `POST /api/jobs {"type":"all"}`,
both with the header `X-Tracer-Token: t`.

### Gotchas found while building

- **Stdin deadlock (fixed in the frozen build by `installer\shim\stdin_watch.py`).**
  - The symptom: when stdin is a pipe (always, under Tauri), the job hung forever at the AI step, on `import numpy`.
  - The cause: the engine's stdin watcher sat in a blocking `ReadFile` on the stdin pipe. On Windows, a pending
    synchronous read holds the pipe's file-object lock. Any other call on that handle then waits for the read
    to finish. One such call is `GetFileType(stdin)`, which the C runtime of many native DLLs
    (numpy/OpenBLAS, onnxruntime, cv2) makes when it loads. Child processes that inherit stdin, such as
    ffmpeg, hang the same way.
  - The fix: the entry script `installer\shim\entry.py` calls `stdin_watch.install()` before it runs the server.
    The frozen build and `tauri dev` both use that script.
    - `install()` wraps `tracer_engine.server._watch_stdin`. It first waits for EOF by polling the pipe with
      `PeekNamedPipe` every 0.5 s. That call never blocks, and it fails with `ERROR_BROKEN_PIPE` once the app
      closes its end.
    - Then it calls the engine's own watcher, which reads EOF at once and runs its normal shutdown.
  - Running `python -m tracer_engine.server` directly with a piped stdin still has the bug. When `server.py`
    gets a non-blocking watcher of its own, set `STDIN_WATCH_NONBLOCKING = True` there and the shim steps aside.
- **The CLIP cache was stored twice.** On Windows, the HF cache holds real copies in both `blobs\` and
  `snapshots\`. `copy_models.py` now skips `blobs\`: fastembed's offline load reads only `refs\`,
  `snapshots\` and `files_metadata.json`. That cuts the models from 1.2 GB to 608 MB, and CLIP still
  loads offline from the copy.
- **Use a small LGPL ffmpeg.** "Full" builds (e.g. gyan.dev full) are GPLv3 and ~230 MB per exe.
  - Tracer only grabs frames and probes metadata, so an LGPL build from BtbN is enough. It is smaller and keeps
    the installer free of GPL obligations.
  - The Release workflow uses one. Locally, pass it with `-FfmpegDir`.
- **Engine start-up time.** The first start after a build took ~26 s (Defender scans the ~1,700 new files).
  Later starts take ~9 s. The UI shows its loader until then.
- **Upgrades:** see "What the installer does" below.

## What the installer does

- **Where it installs:** per user, into `%LOCALAPPDATA%\Tracer` (Tauri's default for `currentUser` is
  `$LOCALAPPDATA\<productName>`). No admin rights are needed.
  - That is also the engine's data folder: `tracer.db`, `thumbs\`, `settings.json`, `rules.json`, `jobs.json` and `logs\`.
  - The names don't clash with `tracer.exe`, `engine\`, `models\` and `uninstall.exe`.
  - Moving the install elsewhere by default would need a forked NSIS template.
- **Shortcuts:** a Start-menu shortcut always. A desktop shortcut via the checkbox on the finish page.
- **Icons:** `icons\icon.ico` (16–256 px) is used for the installer, the uninstaller, the exe, the taskbar and the window.
- **Hooks** (`app\src-tauri\installer-hooks.nsh`):
  - Before installing and before uninstalling, the hook stops any `tracer-engine.exe` that runs from
    `$INSTDIR\engine\` and whose parent `tracer.exe` is gone. These are orphans; their locked files would
    block the copy. Tauri's own check then asks the user to close a running Tracer.
  - **Uninstall keeps the index**, because the uninstaller removes only the files it installed.
    - If the user ticks "Delete the application data", the hook also deletes `tracer.db*`, `settings.json`,
      `rules.json`, `jobs.json`, `thumbs\` and `logs\` in `%LOCALAPPDATA%\Tracer`.
    - Tauri itself then removes `%APPDATA%\ai.batohi.tracer` and `%LOCALAPPDATA%\ai.batohi.tracer`, which hold the
      WebView2 cache and the window state.
    - The hook deletes only those known names, never the whole folder.
- **Upgrades:** running a newer installer over an existing install is detected through the registry. Tauri's
  "already installed" page then offers two choices:
  - **Uninstall before installing** (the default). This runs the old uninstaller.
    - Its "Delete the application data" box is unticked by default, so the index survives.
    - Ticking it wipes the index, as described above.
  - **Install over it.** Old files that the new build no longer has stay behind. That does no harm.
  - With the same version, the page offers reinstall or uninstall instead.
  - Silent updates (`/UPDATE`) never delete data.

## App icon

The logo (a round brown radar instrument: ticked bezel, three rings, crosshair, a sweep and one target) is drawn
once, in `app\public\favicon.svg` (from `installer\logo-options\round8\1 Sweep apart.svg`). Other candidates
are in `installer\logo-options\round*\`; to switch, copy one over `favicon.svg` and run the commands below. The sidebar shows that file, and the app icon is rendered from it:

```powershell
cd app
node qa\render_logo.mjs ..\installer\icon-source.png   # 1024×1024 PNG, transparent corners
npx tauri icon ..\installer\icon-source.png
```

The second command writes `src-tauri\icons\*`. Delete the `android\` and `ios\` folders it adds.

## Third-party licences

See [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). It is also copied into the installer.

- **FFmpeg** is a separate program; Tracer starts it as a subprocess.
  - Release builds use an **LGPL** build from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds) (`*-win64-lgpl-*.zip`).
  - `build_engine.py` copies that build's `LICENSE.txt` to `engine\bin\FFMPEG-LICENSE.txt`.
  - If you bundle a GPL build (e.g. "full" builds with x264/x265), the installer you hand out carries GPL obligations. Check with `ffmpeg -L`.
- **HEIC/HEIF photos** are decoded with `pi-heif`, which bundles only LGPL libheif/libde265 and no GPL x265 encoder.
- **Python packages** bundled by PyInstaller keep their licences inside `_internal\`.
