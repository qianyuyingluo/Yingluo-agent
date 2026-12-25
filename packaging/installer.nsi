Unicode true
!include MUI2.nsh
!define APP "Yingluo Agent Desktop"
!define REG "Software\Microsoft\Windows\CurrentVersion\Uninstall\YingluoAgentDesktop"
Name "Yingluo Agent Desktop"
OutFile "..\Yingluo-Agent-Desktop-Setup-@VER@-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\Yingluo Agent Desktop"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "@VER@.0"
VIAddVersionKey "ProductName" "Yingluo Agent Desktop"
VIAddVersionKey "FileDescription" "Yingluo Agent Desktop Setup"
VIAddVersionKey "FileVersion" "@VER@"
VIAddVersionKey "LegalCopyright" "qianyuyingluo"
!define MUI_ICON "app.ico"
!define MUI_UNICON "app.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\Yingluo Agent.exe"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"
!macro CheckRunning
  System::Call 'kernel32::OpenEventW(i 0x00100000,i 0,w "Local\YingluoDesktop.Show") p.r0'
  StrCmp $0 0 done
  System::Call 'kernel32::CloseHandle(p r0)'
  MessageBox MB_OK|MB_ICONEXCLAMATION "请先关闭 Yingluo Agent Desktop，再重试。$\r$\nPlease quit Yingluo Agent Desktop first." /SD IDOK
  Abort
  done:
!macroend
Section
  !insertmacro CheckRunning
  SetOutPath "$INSTDIR"
  File /r "payload\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Yingluo Agent Desktop.lnk" "$INSTDIR\Yingluo Agent.exe"
  CreateShortcut "$DESKTOP\Yingluo Agent Desktop.lnk" "$INSTDIR\Yingluo Agent.exe"
  WriteRegStr HKCU "${REG}" "DisplayName" "Yingluo Agent Desktop"
  WriteRegStr HKCU "${REG}" "DisplayVersion" "@VER@"
  WriteRegStr HKCU "${REG}" "Publisher" "qianyuyingluo"
  WriteRegStr HKCU "${REG}" "DisplayIcon" "$INSTDIR\Yingluo Agent.exe"
  WriteRegStr HKCU "${REG}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd
Section "Uninstall"
  !insertmacro CheckRunning
  Delete "$SMPROGRAMS\Yingluo Agent Desktop.lnk"
  Delete "$DESKTOP\Yingluo Agent Desktop.lnk"
  DeleteRegKey HKCU "${REG}"
  !include "remove.nsh"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
