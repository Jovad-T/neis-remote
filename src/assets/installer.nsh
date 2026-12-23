; Auto-close running GyomuON.exe processes silently before install/reinstall/uninstall.
; NOTE: Never pass /T (tree kill) here — when launched from inside GyomuON.exe via auto-update,
; /T kills this installer itself. All Electron subprocesses share the exact same image name, so /F /IM is sufficient.
!macro customCheckAppRunning
  DetailPrint "Closing running ${PRODUCT_NAME}..."
  nsExec::ExecToLog `"$SYSDIR\taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}"`
  Pop $0
  Sleep 600
!macroend
