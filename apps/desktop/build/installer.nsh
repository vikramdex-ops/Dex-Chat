; Dexterity Connect installer additions.
; Hub-off mode lets PCs pass Direct messages to each other when the office hub is down. It
; needs Windows Firewall to let other office PCs reach the app on private and domain networks.
; This succeeds when the installer runs as administrator; otherwise Windows asks the first
; time the app is used in that mode.
!include "FileFunc.nsh"
; what electron-builder's own check for a running app needs (it leaves them out when customCheckAppRunning is defined)
!include "getProcessInfo.nsh"
Var pid
Var dexAppDir

; The office hub the IT Support service is tied to (elevated control, docs/HELP-DESK.md). Every
; install for all users installs the service for this hub. The fingerprint is the hub certificate's
; SHA-256, as the hub's admin console shows it. Change both here if the hub moves or gets a new
; certificate; Build-Release.ps1 prints them so each release says which hub it carries.
!define DEX_SUPPORT_HUB "192.168.0.12:47900"
!define DEX_SUPPORT_FP "A8:0E:E8:27:38:BB:38:05:28:4A:D9:98:7B:51:16:58:81:98:4A:77:8E:40:B2:E4:23:C3:C2:92:D7:2E:28:27"

; Closing the app before its files are replaced. electron-builder closes every program whose path
; begins with the app's folder, and "C:\Program Files\Dexterity Connect" is also how the paths of
; "...\Dexterity Connect Hub" and the IT Support service begin: updating the app on the hub's PC
; stopped the office hub (21 December 2026). Its check runs here with the folder ending in "\", so
; it finds this app's own programs only.
; The setup then runs the old version's uninstaller, and in versions up to 0.1.26122118 that has the
; same fault. This variable makes its PowerShell test say no, so it looks for the app by its exact
; name instead; everything in the app's folder is closed by then. dexUninstallerDone clears it.
; Tested by apps/desktop/build/update-test.ps1 with a hub installed.
!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  StrCpy $dexAppDir $INSTDIR
  StrCpy $INSTDIR "$dexAppDir\"
  !insertmacro _CHECK_APP_RUNNING
  StrCpy $INSTDIR $dexAppDir
  !ifndef BUILD_UNINSTALLER
    System::Call 'kernel32::SetEnvironmentVariable(t "PSExecutionPolicyPreference", t "Restricted")'
  !endif
!macroend
!macro dexUninstallerDone
  System::Call 'kernel32::SetEnvironmentVariable(t "PSExecutionPolicyPreference", p 0)'
!macroend

; For everyone who uses this PC (Program Files), by default: the IT Support service needs it, and
; nobody without administrator rights can change the app's files. The setup keeps asking for no
; rights itself (so the app's updater can start it), and asks Windows for them here, once, in a
; first install and in every update alike. /currentuser keeps an install for one person only.
!macro customInit
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/currentuser" $R1
  ${if} ${Errors}
    ; administrator rights this process really has (UAC_IsAdmin also says yes for an administrator's
    ; account running without them, e.g. runas /trustlevel: the setup then removed the install for
    ; one person and could not write to Program Files). As dexUninstallCheck below: start this setup
    ; again with them (Windows asks once); --dex-elevated marks that copy, which never asks again.
    UserInfo::GetAccountType
    Pop $R1
    ${if} $R1 != "Admin"
      ClearErrors
      ${GetOptions} $R0 "--dex-elevated" $R2
      ${if} ${Errors}
        ClearErrors
        ExecShell "runas" "$EXEPATH" "$R0 --dex-elevated"
        ${ifNot} ${Errors}
          SetErrorLevel 0
          Quit
        ${endif}
      ${endif}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Dexterity Connect is installed for everyone who uses this PC, so Windows has to allow it.$\r$\n$\r$\nRun the setup again and click Yes when Windows asks for permission (an administrator may have to sign in)."
      ; an update the person did not allow: open the version they have again
      ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --update-declined'
      ${endif}
      SetErrorLevel 2
      Quit
    ${endIf}
    StrCpy $hasPerMachineInstallation "1"
    StrCpy $hasPerUserInstallation "0"
    !insertmacro setInstallModePerAllUsers
  ${endIf}
!macroend

; the "for everyone / only for me" page: for everyone, unless the setup was started with /currentuser
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "/currentuser" $R1
    ${if} ${Errors}
      StrCpy $isForceMachineInstall "1"
    ${endIf}
  !endif
!macroend

!macro customInstall
  !insertmacro dexUninstallerDone
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Dexterity Connect (office network)"'
  nsExec::Exec 'netsh advfirewall firewall add rule name="Dexterity Connect (office network)" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" enable=yes profile=private,domain'
  ; The IT Support service, installed (or updated) with the app for everyone, tied to the office hub
  ; above. /SUPPORTHUB=host:port and /SUPPORTFP=AA:BB:... tie it to another hub; /NOSUPPORT leaves
  ; it out. The service copies itself to Program Files; removing the app leaves it in place.
  ${GetParameters} $R4
  ClearErrors
  ${GetOptions} $R4 "/NOSUPPORT" $R5
  ${if} ${Errors}
  ${andIf} $installMode == "all"
    StrCpy $R5 "${DEX_SUPPORT_HUB}"
    StrCpy $R6 "${DEX_SUPPORT_FP}"
    ClearErrors
    ${GetOptions} $R4 "/SUPPORTHUB=" $R7
    ${ifNot} ${Errors}
      StrCpy $R5 $R7
    ${endif}
    ClearErrors
    ${GetOptions} $R4 "/SUPPORTFP=" $R7
    ${ifNot} ${Errors}
      StrCpy $R6 $R7
    ${endif}
    nsExec::ExecToLog '"$INSTDIR\resources\support\DexSupport.exe" --install --hub "$R5" --fingerprint "$R6"'
    Pop $R7
    DetailPrint "IT Support service setup finished with code $R7"
  ${endif}
!macroend

!macro customUnInstall
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Dexterity Connect (office network)"'
  ; Explorer's Send to shortcut (docs/SEND-TO.md): each person's app makes its own, so removing the
  ; app takes it out of every profile this uninstaller can reach. An update keeps them.
  ${ifNot} ${isUpdated}
    Delete "$APPDATA\Microsoft\Windows\SendTo\Dexterity Connect.lnk"
    FindFirst $R7 $R8 "$PROFILE\..\*"
    ${DoWhile} $R8 != ""
      ${if} $R8 != "."
      ${andIf} $R8 != ".."
        Delete "$PROFILE\..\$R8\AppData\Roaming\Microsoft\Windows\SendTo\Dexterity Connect.lnk"
      ${endIf}
      FindNext $R7 $R8
    ${Loop}
    FindClose $R7
  ${endIf}
!macroend

; Replacing the version already on this PC. electron-builder runs the old version's uninstaller first
; and, by default, stops with "Failed to uninstall old application files ...: 2" when it fails. That
; is what happens when the app was installed for all users (Program Files, HKLM) and the update
; runs with the person's ordinary rights, as the in-app updater starts it. Instead: start this
; setup again with administrator rights (Windows asks once) and carry on there; if it already has
; them, or the person said no, say what to do in plain words (even in a silent update: someone is
; waiting for it), and open the app again so nobody is
; left without it. Tested by apps/desktop/build/update-test.ps1.
!macro dexUninstallCheck
  ${if} $R0 != 0
    !insertmacro dexUninstallerDone
    DetailPrint "The old version's uninstaller stopped with code $R0."
    UserInfo::GetAccountType
    Pop $R1
    ${GetParameters} $R2
    ; --dex-elevated marks the copy started with administrator rights: it never asks again
    ClearErrors
    ${GetOptions} $R2 "--dex-elevated" $R3
    ${if} ${Errors}
    ${andIf} $R1 != "Admin"
      ClearErrors
      ExecShell "runas" "$EXEPATH" "$R2 --dex-elevated"
      ${ifNot} ${Errors}
        SetErrorLevel 0
        Quit
      ${endif}
    ${endif}
    MessageBox MB_OK|MB_ICONEXCLAMATION "Dexterity Connect could not replace the version already on this PC (code $R0).$\r$\n$\r$\nIt was installed for everyone who uses this PC, so Windows has to allow the update. Close Dexterity Connect (right-click its icon by the clock, Quit), then run the setup again and click Yes when Windows asks for permission.$\r$\n$\r$\nThe version you have keeps working until then."
    ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --update-declined'
    ${endif}
    SetErrorLevel 2
    Quit
  ${endif}
!macroend
!macro customUnInstallCheck
  !insertmacro dexUninstallCheck
!macroend
!macro customUnInstallCheckCurrentUser
  !insertmacro dexUninstallCheck
!macroend
