; Hooks for Tauri's NSIS installer (bundle > windows > nsis > installerHooks).

; Uninstall: if ResmonX replaces Task Manager (IFEO Debugger on taskmgr.exe,
; see src/monitor/taskmgr.rs), remove that value, or Ctrl+Shift+Esc would run
; a missing program. Not on updates: the updater runs the old uninstaller with
; /UPDATE and the path stays the same. The install is per user, so deleting
; from HKLM needs elevation: try directly, then reg.exe with a UAC prompt.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    SetRegView 64
    ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe" "Debugger"
    ; StrCmp ignores case; the value is exactly what taskmgr.rs writes
    ${If} $0 == '"$INSTDIR\${MAINBINARYNAME}.exe" --tab processes'
      DeleteRegValue HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe" "Debugger"
      ClearErrors
      ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe" "Debugger"
      ${IfNot} ${Errors}
        ExecShellWait "runas" "$SYSDIR\reg.exe" 'delete "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe" /v Debugger /f /reg:64' SW_HIDE
      ${EndIf}
    ${EndIf}
    SetRegView lastused
  ${EndIf}
!macroend
