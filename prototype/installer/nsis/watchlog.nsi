; WatchLog site agent - NSIS installer.
; Built by tools/build_windows_release.ps1.

Unicode true

!define APPNAME "WatchLog"
!define APPVERSION "0.2.0"
!define PUBLISHER "WatchLog"
!define TASKNAME "WatchLog Agent"
!ifndef PUBLISHER_URL
  !define PUBLISHER_URL "https://watchlog.example"
!endif
!define ARPKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\WatchLog"

Name "${APPNAME}"
!ifndef OUTFILE
  !define OUTFILE "WatchLog-Setup.exe"
!endif
OutFile "${OUTFILE}"
RequestExecutionLevel admin
InstallDir "$PROGRAMFILES64\WatchLog"
SetCompressor /SOLID lzma
!ifdef ICON
  Icon "${ICON}"
  UninstallIcon "${ICON}"
!endif

!include "MUI2.nsh"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Install ${APPNAME}"
!define MUI_WELCOMEPAGE_TEXT "This installs the WatchLog agent on this PC.$\r$\n$\r$\nWatchLog connects to the CCTV recorder you already operate and reports validated activity. The recorder is not exposed to the public internet. Recorded video stays on the recorder; WatchLog sends only the event data and incident stills used by enabled product features.$\r$\n$\r$\nYou will need the recorder admin login and your one-time WatchLog setup code."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TEXT "WatchLog is installed and configured to run in the background.$\r$\n$\r$\nThe agent log is at C:\ProgramData\WatchLog\agent.log."
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

VIProductVersion "0.2.0.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "CompanyName" "${PUBLISHER}"
VIAddVersionKey "FileVersion" "${APPVERSION}"
VIAddVersionKey "FileDescription" "WatchLog site agent installer"
VIAddVersionKey "LegalCopyright" "${PUBLISHER}"

Section "Install"
  SetOutPath "$INSTDIR"

  File "watchlog-agent.exe"
  File "run-agent.cmd"
  File "register-service.ps1"
  File "READ ME FIRST.txt"

  IfFileExists "$INSTDIR\watchlog.ini" +2 0
    File "/oname=watchlog.ini" "watchlog.defaults.ini"

  IfFileExists "yolov8n.onnx" 0 +2
    File "yolov8n.onnx"

  WriteRegStr HKLM "${ARPKEY}" "DisplayName" "WatchLog Agent"
  WriteRegStr HKLM "${ARPKEY}" "DisplayVersion" "${APPVERSION}"
  WriteRegStr HKLM "${ARPKEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKLM "${ARPKEY}" "URLInfoAbout" "${PUBLISHER_URL}"
  WriteRegStr HKLM "${ARPKEY}" "DisplayIcon" "$INSTDIR\watchlog-agent.exe"
  WriteRegStr HKLM "${ARPKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${ARPKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD HKLM "${ARPKEY}" "NoModify" 1
  WriteRegDWORD HKLM "${ARPKEY}" "NoRepair" 1
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; On a real install, run the interactive recorder setup wizard. A disposable
  ; Windows CI runner sets WATCHLOG_INSTALLER_CI=1 to skip only this hardware-
  ; dependent interaction. File installation, startup-task registration and
  ; uninstall remain real in the smoke test.
  ReadEnvStr $2 "WATCHLOG_INSTALLER_CI"
  StrCmp $2 "1" skip_setup
    DetailPrint "Finding your recorder and linking this site..."
    ExecWait '"$INSTDIR\watchlog-agent.exe" --setup' $0
    DetailPrint "Setup wizard exited with code $0"
    IntCmp $0 0 setup_ok
      MessageBox MB_ICONSTOP "WatchLog setup did not complete. Installer exit code: $0"
      Abort
    setup_ok:
  skip_setup:

  DetailPrint "Setting WatchLog to run in the background and start on boot..."
  ExecWait 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$INSTDIR\register-service.ps1" -InstallDir "$INSTDIR"' $1
  DetailPrint "Service registration exited with code $1"
  IntCmp $1 0 service_ok
    MessageBox MB_ICONSTOP "WatchLog background service registration failed. Exit code: $1"
    Abort
  service_ok:
SectionEnd

Section "Uninstall"
  ExecWait 'schtasks.exe /End /TN "${TASKNAME}"'
  ExecWait 'schtasks.exe /Delete /TN "${TASKNAME}" /F'

  Delete "$INSTDIR\watchlog-agent.exe"
  Delete "$INSTDIR\run-agent.cmd"
  Delete "$INSTDIR\register-service.ps1"
  Delete "$INSTDIR\READ ME FIRST.txt"
  Delete "$INSTDIR\watchlog.ini"
  Delete "$INSTDIR\yolov8n.onnx"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"

  DeleteRegKey HKLM "${ARPKEY}"
  ; ProgramData is deliberately preserved on normal uninstall so reinstalling
  ; does not destroy logs or the local spool. A full data wipe is a separate,
  ; explicit support operation.
SectionEnd
