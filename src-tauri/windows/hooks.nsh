; Hooks for Tauri's NSIS installer (bundle > windows > nsis > installerHooks).

; Uninstall: if ResmonX replaces Task Manager (IFEO Debugger on taskmgr.exe,
; see src/monitor/taskmgr.rs), undo it, or Ctrl+Shift+Esc would run a missing
; program; another tool's value saved in ResmonXPrevious goes back. Not on
; updates: the updater runs the old uninstaller with /UPDATE and the path stays
; the same. The install is per user, so writing HKLM needs elevation: try
; directly, then let the app do it (--restore-taskmgr) with a UAC prompt.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    SetRegView 64
    ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe" "Debugger"
    ; StrCmp ignores case; the value is exactly what taskmgr.rs writes
    ${If} $0 == '"$INSTDIR\${MAINBINARYNAME}.exe" --tab processes'
      ClearErrors
      ReadRegStr $1 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe" "ResmonXPrevious"
      ${If} ${Errors}
        DeleteRegValue HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe" "Debugger"
      ${Else}
        WriteRegStr HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe" "Debugger" $1
        DeleteRegValue HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe" "ResmonXPrevious"
      ${EndIf}
      ReadRegStr $1 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe" "Debugger"
      ${If} $1 == $0
        ExecShellWait "runas" "$INSTDIR\${MAINBINARYNAME}.exe" "--restore-taskmgr" SW_HIDE
      ${EndIf}
    ${EndIf}
    SetRegView lastused
  ${EndIf}
!macroend
