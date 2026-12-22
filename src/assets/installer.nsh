; Auto-close running GyomuON process silently before install/reinstall/uninstall
!macro customCheckAppRunning
  DetailPrint "Closing running ${PRODUCT_NAME}..."
  nsExec::ExecToLog `"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"`
  Pop $0
  Sleep 600
!macroend
