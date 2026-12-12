Unicode true
RequestExecutionLevel user
Name "视频预审"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\VideoReview"
ShowInstDetails nevershow
ShowUninstDetails nevershow
SetCompressor /SOLID lzma

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

!define MUI_ABORTWARNING
!define MUI_ICON "VideoReview.ico"
!define MUI_UNICON "VideoReview.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\VideoReview.exe"
!define MUI_FINISHPAGE_RUN_TEXT "打开视频预审"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ${IfNot} ${IsNativeAMD64}
    MessageBox MB_OK|MB_ICONSTOP "此安装包适用于 x64 版 Windows 10 和 Windows 11。"
    Abort
  ${EndIf}
FunctionEnd

Section "视频预审"
  SetShellVarContext current
  IfFileExists "$INSTDIR\VideoReview.exe" 0 install
  ExecWait '"$INSTDIR\VideoReview.exe" --stop' $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "无法停止已有的视频预审服务，请退出后重试。"
    Abort
  ${EndIf}
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\ffmpeg"
  RMDir /r "$INSTDIR\runtime"

  install:
  SetOutPath "$INSTDIR"
  File /r "${PAYLOAD}/*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\视频预审"
  CreateShortCut "$DESKTOP\视频预审.lnk" "$INSTDIR\VideoReview.exe" "" "$INSTDIR\VideoReview.ico" 0
  CreateShortCut "$SMPROGRAMS\视频预审\打开视频预审.lnk" "$INSTDIR\VideoReview.exe" "" "$INSTDIR\VideoReview.ico" 0
  CreateShortCut "$SMPROGRAMS\视频预审\配置 AI 密钥.lnk" "$INSTDIR\VideoReview.exe" "--settings" "$INSTDIR\VideoReview.ico" 0
  CreateShortCut "$SMPROGRAMS\视频预审\重启预审.lnk" "$INSTDIR\VideoReview.exe" "--restart" "$INSTDIR\VideoReview.ico" 0
  CreateShortCut "$SMPROGRAMS\视频预审\使用说明.lnk" "$INSTDIR\使用说明.txt"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VideoReview" "DisplayName" "视频预审"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VideoReview" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VideoReview" "DisplayIcon" "$INSTDIR\VideoReview.ico"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VideoReview" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VideoReview" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  IfFileExists "$INSTDIR\VideoReview.exe" 0 remove
  ExecWait '"$INSTDIR\VideoReview.exe" --stop' $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "无法停止视频预审服务，请退出后重试。"
    Abort
  ${EndIf}

  remove:
  SetOutPath "$TEMP"
  Delete "$DESKTOP\视频预审.lnk"
  Delete "$SMPROGRAMS\视频预审\打开视频预审.lnk"
  Delete "$SMPROGRAMS\视频预审\配置 AI 密钥.lnk"
  Delete "$SMPROGRAMS\视频预审\重启预审.lnk"
  Delete "$SMPROGRAMS\视频预审\使用说明.lnk"
  RMDir "$SMPROGRAMS\视频预审"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VideoReview"
  Delete "$INSTDIR\VideoReview.exe"
  Delete "$INSTDIR\VideoReview.ico"
  Delete "$INSTDIR\Start.cmd"
  Delete "$INSTDIR\launch.cjs"
  Delete "$INSTDIR\使用说明.txt"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\ffmpeg"
  RMDir /r "$INSTDIR\runtime"
  RMDir "$INSTDIR"
SectionEnd
