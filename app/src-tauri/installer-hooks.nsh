; Tracer NSIS hooks (tauri.conf.json > bundle > windows > nsis > installerHooks).
;
; The per-user install folder is $LOCALAPPDATA\Tracer, which is also the engine's data folder
; (tracer.db, thumbs\, settings.json, rules.json, jobs.json, logs\). The names do not clash. The uninstaller
; removes only the files it installed, so the user's index stays unless they tick "Delete the application data".

; Stop an tracer-engine.exe still running from this install whose Tracer window is gone (an orphan from a crash),
; so its files can be replaced or removed. An engine whose tracer.exe is still running is left alone. Tauri's
; own check right after this hook asks the user to close Tracer, which then stops its engine.
!macro TRACER_STOP_ORPHAN_ENGINE
  Push $0
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter \"Name='tracer-engine.exe'\" | Where-Object { $$_.ExecutablePath -like '$INSTDIR\engine\*' -and -not (Get-Process -Id $$_.ParentProcessId -ErrorAction SilentlyContinue | Where-Object { $$_.ProcessName -eq 'tracer' }) } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
  Pop $0
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro TRACER_STOP_ORPHAN_ENGINE
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro TRACER_STOP_ORPHAN_ENGINE
!macroend

; "Delete the application data" ticked (and not an update): also remove the index, thumbnails, settings and
; logs that the engine keeps in $LOCALAPPDATA\Tracer. Only known names are deleted, never the whole folder.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    SetShellVarContext current
    Delete "$LOCALAPPDATA\Tracer\tracer.db"
    Delete "$LOCALAPPDATA\Tracer\tracer.db-wal"
    Delete "$LOCALAPPDATA\Tracer\tracer.db-shm"
    Delete "$LOCALAPPDATA\Tracer\settings.json"
    Delete "$LOCALAPPDATA\Tracer\settings.json.tmp"
    Delete "$LOCALAPPDATA\Tracer\rules.json"
    Delete "$LOCALAPPDATA\Tracer\jobs.json"
    RMDir /r "$LOCALAPPDATA\Tracer\thumbs"
    RMDir /r "$LOCALAPPDATA\Tracer\logs"
    RMDir "$LOCALAPPDATA\Tracer"
  ${EndIf}
!macroend
