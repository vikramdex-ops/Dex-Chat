; Included by customCheckAppRunning in installer.nsh: electron-builder's two macros that find and
; close the app, with "$INSTDIR\" where it compares paths with "$INSTDIR" (the backslash has to be in
; the command: NSIS drops one at the end of $INSTDIR itself). Without PowerShell: by the exact name.
!macroundef FIND_PROCESS
!macro FIND_PROCESS _FILE _RETURN
  ${if} $IsPowerShellAvailable == 0
    nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "if (@(Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR\', 'CurrentCultureIgnoreCase')}).Count -gt 0) { exit 0 } else { exit 1 }"`
  ${else}
    nsExec::Exec `"$CmdPath" /C tasklist /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${_FILE}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${_FILE}\""`
  ${endIf}
  Pop ${_RETURN}
!macroend
!macroundef KILL_PROCESS
!macro KILL_PROCESS _FILE _FORCE
  Push $0
  StrCpy $0 ""
  ${if} $IsPowerShellAvailable == 0
    ${if} ${_FORCE} == 1
      StrCpy $0 "-Force"
    ${endIf}
    nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR\', 'CurrentCultureIgnoreCase')} | % { Stop-Process -Id $$_.ProcessId $0 }"`
  ${else}
    ${if} ${_FORCE} == 1
      StrCpy $0 "/F"
    ${endIf}
    nsExec::Exec `"$CmdPath" /C taskkill $0 /IM "${_FILE}" /FI "PID ne $pid" /FI "USERNAME eq %USERNAME%"`
  ${endIf}
  Pop $0 ; nsExec's exit code
  Pop $0 ; as it was
!macroend
