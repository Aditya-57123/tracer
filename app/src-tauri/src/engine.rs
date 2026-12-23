//! Engine child process: launch, handshake, logging, supervision, shutdown.
//!
//! * One supervisor thread per session starts the engine and waits for `TRACER_READY {json}` on its stdout.
//! * No ready line within `READY_TIMEOUT` (5 min: the first start after an upgrade migrates the index,
//!   ~15 s per 200k files): the engine is stopped and counted as a failure. The UI keeps its splash meanwhile.
//! * The engine's stderr is copied to the log; its last lines are kept so a start-up error (e.g. "data folder
//!   is not writable", exit code 1 or 2) reaches the UI in `engine-failed` without pointless restarts.
//! * If the engine dies (before or after it was ready), it is restarted up to `MAX_RESTARTS` times.
//!   The restart reuses the session token and asks for the same port first, so an open UI keeps working.
//!   `engine-restarting` is emitted first, then `engine-ready` again (the port may differ if the old one was taken).
//! * When the restarts are used up, status becomes `Failed` and `engine-failed` is emitted. The UI can call
//!   `restart_engine` to try again.
//! * `engine.pid` (next to the logs) records the running engine. An engine left over from a crashed session
//!   that the Job Object did not catch (same exe path) is stopped before a new one starts, so two engines
//!   never share the data dir.

use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc;
use std::collections::VecDeque;
use std::process::ChildStderr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

const READY_PREFIX: &str = "TRACER_READY ";
const LOG_MAX_BYTES: u64 = 5 * 1024 * 1024;
/// Normal starts take ~10–35 s. The first start after install is slow (Defender scans ~1,700 new files), and the
/// first start after an upgrade migrates the index first (~15 s per 200k files).
const READY_TIMEOUT: Duration = Duration::from_secs(300);
/// Exit codes the engine uses for configuration errors (bad arguments, unusable data folder): no restart.
const CONFIG_ERROR_CODES: [i32; 2] = [1, 2];
const STDERR_TAIL: usize = 6;
const MAX_RESTARTS: u32 = 2;

#[derive(Clone, Serialize)]
pub struct EngineInfo {
    pub url: String,
    pub token: String,
}

#[derive(Deserialize)]
struct ReadyLine {
    port: u16,
    #[serde(default)]
    version: Option<String>,
}

#[derive(Default)]
enum Status {
    #[default]
    Starting,
    Ready(EngineInfo),
    Failed(String),
}

/// The engine process of the current attempt.
struct Running {
    child: Child,
    stdin: Option<ChildStdin>,
    #[cfg(windows)]
    _job: Option<job::Job>, // closing it kills anything still in the job
}

#[derive(Default)]
pub struct EngineState {
    status: Mutex<Status>,
    running: Mutex<Option<Running>>,
    token: Mutex<Option<String>>,
    shutting_down: AtomicBool,
    supervising: AtomicBool,
    restarts: AtomicU32,
}

impl EngineState {
    /// `Ok(info)` once ready; `Err("starting")` while starting (the UI retries); `Err("engine failed: …")` on failure.
    pub fn info(&self) -> Result<EngineInfo, String> {
        match &*self.status.lock().unwrap() {
            Status::Starting => Err("starting".into()),
            Status::Ready(info) => Ok(info.clone()),
            Status::Failed(reason) => Err(format!("engine failed: {reason}")),
        }
    }

    fn set(&self, s: Status) {
        *self.status.lock().unwrap() = s;
    }

    fn token(&self) -> String {
        self.token.lock().unwrap().get_or_insert_with(new_token).clone()
    }

    /// App exit: no more restarts; close stdin (engine exits on EOF), give it a moment, then kill it.
    pub fn stop(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        let running = self.running.lock().unwrap().take();
        if let Some(r) = running {
            stop_running(r, Duration::from_millis(1500));
        }
        remove_pid_file();
    }
}

fn stop_running(mut r: Running, grace: Duration) {
    drop(r.stdin.take());
    let deadline = Instant::now() + grace;
    loop {
        match r.child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = r.child.kill();
                let _ = r.child.wait();
                break;
            }
        }
    }
    // `r` (and its Job Object) drops here.
}

fn new_token() -> String {
    let mut bytes = [0u8; 32];
    // Random bytes straight from the OS (BCryptGenRandom on Windows).
    getrandom::fill(&mut bytes).expect("OS random generator unavailable");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Strip the `\\?\` verbatim prefix (but keep `\\?\UNC\`), which some tools mis-handle in arguments.
fn plain(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => p.to_path_buf(),
    }
}

/// `%LOCALAPPDATA%\Tracer` (the engine's default data dir).
fn tracer_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|b| PathBuf::from(b).join("Tracer"))
}

fn log_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = tracer_dir()
        .or_else(|| app.path().local_data_dir().ok().map(|d| d.join("Tracer")))?
        .join("logs");
    fs::create_dir_all(&dir).ok()?;
    let path = dir.join("engine.log");
    if fs::metadata(&path).map(|m| m.len() > LOG_MAX_BYTES).unwrap_or(false) {
        let _ = fs::rename(&path, dir.join("engine.log.1"));
    }
    Some(path)
}

fn open_log(path: &Option<PathBuf>) -> Option<File> {
    path.as_ref()
        .and_then(|p| OpenOptions::new().create(true).append(true).open(p).ok())
}

fn log_line(log: &Option<PathBuf>, msg: &str) {
    if let Some(mut f) = open_log(log) {
        let _ = writeln!(f, "[tracer] {msg}");
    }
}

// ------------------------------------------------------------------ pid file (stale engines)

fn pid_file() -> Option<PathBuf> {
    tracer_dir().map(|d| d.join("logs").join("engine.pid"))
}

fn write_pid_file(pid: u32, exe: &Path) {
    if let Some(p) = pid_file() {
        let _ = fs::write(p, format!("{pid}\n{}\n", exe.display()));
    }
}

fn remove_pid_file() {
    if let Some(p) = pid_file() {
        let _ = fs::remove_file(p);
    }
}

/// Stop an engine recorded by a previous session if it is still running from the same exe.
fn stop_stale_engine(log: &Option<PathBuf>) {
    let Some(p) = pid_file() else { return };
    let Ok(text) = fs::read_to_string(&p) else { return };
    let mut lines = text.lines();
    let (Some(pid), Some(exe)) = (lines.next().and_then(|s| s.trim().parse::<u32>().ok()), lines.next()) else {
        let _ = fs::remove_file(&p);
        return;
    };
    #[cfg(windows)]
    match stale::kill_if_image(pid, Path::new(exe.trim())) {
        Ok(true) => log_line(log, &format!("stopped a stale engine (pid {pid}) left by a previous session")),
        Ok(false) => {}
        Err(e) => log_line(log, &format!("could not stop stale engine pid {pid}: {e}")),
    }
    #[cfg(not(windows))]
    let _ = (pid, exe, log);
    let _ = fs::remove_file(&p);
}

// ------------------------------------------------------------------ launching

/// Build the engine command for this build flavour (without --port/--token).
fn engine_command(app: &AppHandle) -> Result<(Command, PathBuf), String> {
    if cfg!(debug_assertions) {
        // Dev: the engine's venv Python, working dir engine/. installer/shim/entry.py runs
        // tracer_engine.server with the non-blocking stdin watcher (see installer/shim/stdin_watch.py).
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let root = manifest.join("..").join("..");
        let engine_dir = root.join("engine");
        let python = std::env::var_os("TRACER_ENGINE_PYTHON")
            .map(PathBuf::from)
            .unwrap_or_else(|| engine_dir.join(".venv").join("Scripts").join("python.exe"));
        if !python.exists() {
            return Err(format!("python not found at {}", python.display()));
        }
        let entry = root.join("installer").join("shim").join("entry.py");
        let mut cmd = Command::new(&python);
        cmd.current_dir(&engine_dir);
        if entry.is_file() {
            cmd.arg(entry);
        } else {
            cmd.args(["-m", "tracer_engine.server"]);
        }
        Ok((cmd, python))
    } else {
        // Release: bundled PyInstaller onedir + CLIP models next to it (resource_dir = the exe's folder).
        let res = plain(&app.path().resource_dir().map_err(|e| e.to_string())?);
        let exe = res.join("engine").join("tracer-engine.exe");
        if !exe.exists() {
            return Err(format!("engine not found at {}", exe.display()));
        }
        let mut cmd = Command::new(&exe);
        cmd.current_dir(res.join("engine")).arg("--models-dir").arg(res.join("models"));
        Ok((cmd, exe))
    }
}

enum Outcome {
    /// Exited (or was stopped) before the ready line. `true` = a configuration error: don't restart.
    NotReady(String, bool),
    /// Was ready (on this port), then exited.
    Exited(String, u16),
    /// The app is quitting.
    Shutdown,
}

/// Entry point (background thread): supervise the engine for the whole session.
pub fn start(app: AppHandle) {
    let state = app.state::<EngineState>();
    if state.supervising.swap(true, Ordering::SeqCst) {
        return; // already supervising
    }
    let log = log_path(&app);
    stop_stale_engine(&log);
    let mut port: u16 = 0;
    loop {
        if state.shutting_down.load(Ordering::SeqCst) {
            break;
        }
        state.set(Status::Starting);
        let outcome = run_once(&app, &state, &log, port);
        let reason = match outcome {
            Outcome::Shutdown => break,
            Outcome::Exited(code, was_port) => {
                log_line(&log, &format!("engine exited: {code}"));
                let _ = app.emit("engine-exited", code.clone());
                port = was_port; // ask for the same port so the UI's URL stays valid
                format!("engine exited ({code})")
            }
            Outcome::NotReady(r, fatal) => {
                // The preferred port may be the problem: let the next attempt pick any free port.
                port = 0;
                if fatal {
                    let reason = format!("{r}; see %LOCALAPPDATA%\\Tracer\\logs\\engine.log");
                    log_line(&log, &format!("not restarting (configuration error): {reason}"));
                    state.set(Status::Failed(reason.clone()));
                    let _ = app.emit("engine-failed", reason);
                    break;
                }
                r
            }
        };
        if state.shutting_down.load(Ordering::SeqCst) {
            break;
        }
        let n = state.restarts.fetch_add(1, Ordering::SeqCst) + 1;
        if n > MAX_RESTARTS {
            let reason = format!("{reason}; see %LOCALAPPDATA%\\Tracer\\logs\\engine.log");
            log_line(&log, &format!("giving up after {MAX_RESTARTS} restarts: {reason}"));
            state.set(Status::Failed(reason.clone()));
            let _ = app.emit("engine-failed", reason);
            break;
        }
        log_line(&log, &format!("restarting engine (attempt {n} of {MAX_RESTARTS}): {reason}"));
        state.set(Status::Starting);
        let _ = app.emit("engine-restarting", reason);
        std::thread::sleep(Duration::from_millis(750));
    }
    state.supervising.store(false, Ordering::SeqCst);
}

/// `restart_engine` command: after a final failure, try again with a fresh restart budget.
pub fn restart(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<EngineState>();
    if !matches!(&*state.status.lock().unwrap(), Status::Failed(_)) {
        return Ok(()); // starting or running: nothing to do
    }
    state.restarts.store(0, Ordering::SeqCst);
    state.set(Status::Starting);
    let handle = app.clone();
    std::thread::Builder::new()
        .name("engine-start".into())
        .spawn(move || start(handle))
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// One engine process: spawn, wait for the ready line (with timeout), then wait for it to exit.
fn run_once(app: &AppHandle, state: &EngineState, log: &Option<PathBuf>, port: u16) -> Outcome {
    let token = state.token();
    if let Some(mut f) = open_log(log) {
        let _ = writeln!(f, "\n=== Tracer {} starting engine (t={}) ===", env!("CARGO_PKG_VERSION"), now_secs());
    }
    let (mut cmd, exe) = match engine_command(app) {
        Ok(c) => c,
        Err(e) => {
            log_line(log, &e);
            return Outcome::NotReady(e, true);
        }
    };
    cmd.args(["--port", &port.to_string(), "--token", &token]);
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let started = Instant::now();
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let msg = format!("could not start engine: {e}");
            log_line(log, &msg);
            return Outcome::NotReady(msg, false);
        }
    };

    #[cfg(windows)]
    let job = match job::Job::kill_on_close() {
        Ok(j) => {
            if let Err(e) = j.assign(&child) {
                log_line(log, &format!("job object assign failed: {e}"));
            }
            Some(j)
        }
        Err(e) => {
            log_line(log, &format!("job object create failed: {e}"));
            None
        }
    };
    write_pid_file(child.id(), &exe);

    let stdout = child.stdout.take();
    let stdin = child.stdin.take();
    // stderr -> log, keeping the last lines for error messages.
    let tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
    let stderr_thread = child.stderr.take().and_then(|err| {
        let (log, tail) = (log.clone(), tail.clone());
        std::thread::Builder::new().name("engine-stderr".into()).spawn(move || read_stderr(err, log, tail)).ok()
    });
    {
        let mut slot = state.running.lock().unwrap();
        let r = Running {
            child,
            stdin,
            #[cfg(windows)]
            _job: job,
        };
        if state.shutting_down.load(Ordering::SeqCst) {
            drop(slot);
            stop_running(r, Duration::from_millis(500));
            return Outcome::Shutdown;
        }
        *slot = Some(r);
    }
    let Some(stdout) = stdout else {
        kill_current(state);
        return Outcome::NotReady("engine stdout unavailable".into(), false);
    };

    // Reader thread: copies stdout to the log, reports the ready port once, ends at EOF (engine gone).
    let (tx, rx) = mpsc::channel::<Result<ReadyLine, String>>();
    let reader_log = log.clone();
    let _ = std::thread::Builder::new()
        .name("engine-stdout".into())
        .spawn(move || read_stdout(stdout, reader_log, tx));

    match rx.recv_timeout(READY_TIMEOUT) {
        Ok(Ok(r)) => {
            let info = EngineInfo { url: format!("http://127.0.0.1:{}", r.port), token };
            log_line(
                log,
                &format!(
                    "engine ready on port {} (version {}) after {:.1} s",
                    r.port,
                    r.version.as_deref().unwrap_or("?"),
                    started.elapsed().as_secs_f32()
                ),
            );
            state.set(Status::Ready(info.clone()));
            let _ = app.emit("engine-ready", info);
            // Wait for the reader to finish (stdout closed = the engine has exited or is exiting).
            while rx.recv().is_ok() {}
            if state.shutting_down.load(Ordering::SeqCst) {
                return Outcome::Shutdown;
            }
            let (code, _) = reap(state);
            Outcome::Exited(with_tail(code, stderr_thread, &tail), r.port)
        }
        Ok(Err(e)) => {
            kill_current(state);
            Outcome::NotReady(e, false)
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
            let msg = format!("engine did not report ready within {} s; stopped it", READY_TIMEOUT.as_secs());
            log_line(log, &msg);
            kill_current(state);
            Outcome::NotReady(msg, false)
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            if state.shutting_down.load(Ordering::SeqCst) {
                return Outcome::Shutdown;
            }
            let (code, raw) = reap(state);
            // Exit 1 also means "cannot listen on the port": with a preferred port (a restart), retry on any port.
            let fatal = port == 0 && raw.map(|c| CONFIG_ERROR_CODES.contains(&c)).unwrap_or(false);
            let msg = with_tail(format!("engine exited before it was ready ({code})"), stderr_thread, &tail);
            log_line(log, &msg);
            Outcome::NotReady(msg, fatal)
        }
    }
}

fn read_stdout(stdout: ChildStdout, log: Option<PathBuf>, tx: mpsc::Sender<Result<ReadyLine, String>>) {
    let mut out_log = open_log(&log);
    let mut ready = false;
    for line in BufReader::new(stdout).lines() {
        let Ok(line) = line else { break };
        if let Some(f) = out_log.as_mut() {
            // The engine's stdout never carries the token (TRACER_READY holds only port + version).
            let _ = writeln!(f, "[stdout] {line}");
        }
        if !ready {
            if let Some(json) = line.trim().strip_prefix(READY_PREFIX) {
                match serde_json::from_str::<ReadyLine>(json) {
                    Ok(r) => {
                        ready = true;
                        let _ = tx.send(Ok(r));
                    }
                    Err(e) => {
                        let _ = tx.send(Err(format!("bad TRACER_READY line: {e}")));
                        return;
                    }
                }
            }
        }
    }
    // Dropping `tx` tells the supervisor that stdout closed.
}

fn read_stderr(stderr: ChildStderr, log: Option<PathBuf>, tail: Arc<Mutex<VecDeque<String>>>) {
    let mut f = open_log(&log);
    for line in BufReader::new(stderr).lines() {
        let Ok(line) = line else { break };
        if let Some(f) = f.as_mut() {
            let _ = writeln!(f, "{line}");
        }
        let t = line.trim();
        if !t.is_empty() {
            let mut q = tail.lock().unwrap();
            if q.len() == STDERR_TAIL {
                q.pop_front();
            }
            q.push_back(t.to_string());
        }
    }
}

/// `msg` plus the engine's last stderr line that looks like an error (waits briefly for stderr to drain).
fn with_tail(msg: String, thread: Option<std::thread::JoinHandle<()>>, tail: &Arc<Mutex<VecDeque<String>>>) -> String {
    if let Some(t) = thread {
        let deadline = Instant::now() + Duration::from_secs(2);
        while !t.is_finished() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    let q = tail.lock().unwrap();
    let pick = q
        .iter()
        .rev()
        .find(|l| {
            let l = l.to_ascii_lowercase();
            l.contains("error") || l.contains("tracer-engine:") || l.contains("cannot") || l.contains("not ")
        })
        .or(q.back());
    match pick {
        Some(line) => {
            let line: String = line.chars().take(300).collect();
            format!("{msg}: {line}")
        }
        None => msg,
    }
}

/// Kill the current attempt's process (if any) right away.
fn kill_current(state: &EngineState) {
    let r = state.running.lock().unwrap().take();
    if let Some(r) = r {
        stop_running(r, Duration::from_millis(0));
    }
    remove_pid_file();
}

/// After stdout closed: collect the exit status (waits up to 3 s) and forget the process.
/// Returns (description, raw exit code).
fn reap(state: &EngineState) -> (String, Option<i32>) {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let polled = match state.running.lock().unwrap().as_mut() {
            Some(r) => r.child.try_wait().ok().flatten(),
            None => return ("stopped".into(), None), // stop() took it
        };
        if let Some(status) = polled {
            state.running.lock().unwrap().take();
            remove_pid_file();
            return (status.to_string(), status.code());
        }
        if Instant::now() >= deadline {
            kill_current(state);
            return ("stdout closed; killed".into(), None);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

// ------------------------------------------------------------------ Windows helpers

#[cfg(windows)]
mod stale {
    use std::os::windows::ffi::OsStringExt;
    use std::path::Path;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject,
        PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE, PROCESS_SYNCHRONIZE,
    };

    /// Terminate `pid` if it is still running from `exe`. Ok(true) if it was killed.
    pub fn kill_if_image(pid: u32, exe: &Path) -> Result<bool, String> {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid);
            if h.is_null() {
                return Ok(false); // gone (or not ours)
            }
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let same = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) != 0 && {
                let image = std::ffi::OsString::from_wide(&buf[..len as usize]);
                image.to_string_lossy().eq_ignore_ascii_case(&exe.to_string_lossy())
            };
            let result = if same {
                if TerminateProcess(h, 1) != 0 {
                    WaitForSingleObject(h, 3000);
                    Ok(true)
                } else {
                    Err(std::io::Error::last_os_error().to_string())
                }
            } else {
                Ok(false)
            };
            CloseHandle(h);
            result
        }
    }
}

#[cfg(windows)]
mod job {
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK,
    };

    /// Owned Job Object handle. When the last handle closes (normal exit or crash), members are killed.
    pub struct Job(HANDLE);

    // The handle is only used through the kernel API, which is thread-safe.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn kill_on_close() -> Result<Self, String> {
            unsafe {
                let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if h.is_null() {
                    return Err(std::io::Error::last_os_error().to_string());
                }
                let job = Job(h);
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags =
                    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
                let ok = SetInformationJobObject(
                    job.0,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const core::ffi::c_void,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if ok == 0 {
                    return Err(std::io::Error::last_os_error().to_string());
                }
                Ok(job)
            }
        }

        pub fn assign(&self, child: &Child) -> Result<(), String> {
            let ok = unsafe { AssignProcessToJobObject(self.0, child.as_raw_handle() as HANDLE) };
            if ok == 0 {
                Err(std::io::Error::last_os_error().to_string())
            } else {
                Ok(())
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}
