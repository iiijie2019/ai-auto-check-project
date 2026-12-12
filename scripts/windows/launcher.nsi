Unicode true
RequestExecutionLevel user
SilentInstall silent
AutoCloseWindow true
Name "视频预审"
OutFile "${OUTPUT}"
Icon "VideoReview.ico"

!include "FileFunc.nsh"
!include "LogicLib.nsh"

Var DataDir
Var Port

Section
  SetShellVarContext current
  SetOutPath "$EXEDIR"
  StrCpy $DataDir "$LOCALAPPDATA\VideoReview"
  IfFileExists "$EXEDIR\portable.flag" 0 +2
    StrCpy $DataDir "$EXEDIR\userdata"

  ${GetParameters} $0
  ${If} $0 == "--settings"
  ${OrIf} $0 == "--stop"
  ${OrIf} $0 == "--restart"
    StrCpy $1 $0
  ${Else}
    StrCpy $1 "--open"
  ${EndIf}

  StrCpy $3 "$EXEDIR\runtime\node.exe"
  IfFileExists "$3" 0 missing
  StrCpy $3 "$EXEDIR\launch.cjs"
  IfFileExists "$3" 0 missing
  nsExec::ExecToStack '"$EXEDIR\runtime\node.exe" "$EXEDIR\launch.cjs" $1'
  Pop $2
  Pop $3
  ${If} $2 != 0
    StrCpy $3 "启动器返回 $2。$\r$\n$3"
    Goto failed
  ${EndIf}
  ${If} $1 == "--stop"
    Goto done
  ${EndIf}
  IntOp $Port $3 + 0
  ${If} $Port < 1024
  ${OrIf} $Port > 65535
    StrCpy $3 "未收到有效的服务端口。$\r$\n$3"
    Goto failed
  ${EndIf}
  StrCpy $4 "http://127.0.0.1:$Port/video-review/"
  ${If} $1 == "--settings"
    StrCpy $4 "$4#settings"
  ${EndIf}
  ClearErrors
  ExecShell "open" "$4"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONEXCLAMATION "视频预审服务已启动。请手动访问 $4"
  ${EndIf}
  Goto done

  missing:
  StrCpy $3 "找不到文件 $3"
  failed:
  SetErrorLevel 1
  ${If} $1 != "--stop"
    MessageBox MB_OK|MB_ICONSTOP "$3$\r$\n$\r$\n可直接运行 $EXEDIR\Start.cmd 查看报错。$\r$\n日志位于 $DataDir\startup.log"
  ${EndIf}
  done:
SectionEnd
