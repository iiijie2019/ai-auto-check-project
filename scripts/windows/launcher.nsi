Unicode true
RequestExecutionLevel user
SilentInstall silent
AutoCloseWindow true
Name "视频预审"
OutFile "${OUTPUT}"

!include "FileFunc.nsh"
!include "LogicLib.nsh"

Section
  ${GetParameters} $0
  ${If} $0 == "--settings"
  ${OrIf} $0 == "--stop"
  ${OrIf} $0 == "--restart"
    StrCpy $1 $0
  ${Else}
    StrCpy $1 ""
  ${EndIf}
  nsExec::Exec '"$EXEDIR\runtime\node.exe" "$EXEDIR\launch.cjs" $1'
  Pop $2
  ${If} $2 != 0
    SetErrorLevel 1
    ${If} $1 != "--stop"
      SetShellVarContext current
      MessageBox MB_OK|MB_ICONSTOP "视频预审启动失败。可查看日志：$LOCALAPPDATA\VideoReview\startup.log"
    ${EndIf}
  ${EndIf}
SectionEnd
