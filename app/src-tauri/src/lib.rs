//! Tracer desktop shell.
//!
//! Starts the Python engine as a child process, waits for its `TRACER_READY {json}` line on stdout,
//! and exposes `{url, token}` to the UI through the `engine_info` command.
//!
//! Lifetime of the engine (details in engine.rs):
//! * its stdin is a pipe we hold; the engine exits when it reads EOF (app quit or app crash);
//! * on `RunEvent::Exit` we close stdin, wait briefly, then kill it;
//! * on Windows it is also placed in a Job Object with KILL_ON_JOB_CLOSE, so the OS kills it if
//!   the app dies without cleaning up. SILENT_BREAKAWAY_OK keeps programs the engine launches
//!   (e.g. "Open with Windows") out of the job so they survive Tracer closing;
//! * if it dies mid-session it is restarted (same token, same port if free) and `engine-ready` is emitted again.
//!
//! Only one Tracer runs at a time: a second launch focuses the existing window. Window size, position and
//! maximised state are remembered between runs.

mod engine;

use engine::EngineState;
use tauri::{Manager, RunEvent};
use tauri_plugin_window_state::StateFlags;

#[tauri::command]
fn engine_info(state: tauri::State<'_, EngineState>) -> Result<engine::EngineInfo, String> {
    state.info()
}

/// After `engine-failed`: start the engine again (fresh restart budget). No-op while starting or running.
#[tauri::command]
fn restart_engine(app: tauri::AppHandle) -> Result<(), String> {
    engine::restart(&app)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // Must be the first plugin: a second launch exits here, before it starts another engine.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(EngineState::default())
        .invoke_handler(tauri::generate_handler![engine_info, restart_engine])
        .setup(|app| {
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("engine-start".into())
                .spawn(move || engine::start(handle))?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Tracer");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            app_handle.state::<EngineState>().stop();
        }
    });
}
