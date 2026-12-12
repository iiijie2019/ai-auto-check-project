@echo off
setlocal DisableDelayedExpansion
pushd "%~dp0" || goto failed
if not exist "runtime\node.exe" (
  echo Missing runtime\node.exe. Extract the entire package before starting.
  goto failed
)
"runtime\node.exe" "launch.cjs" --console
if not "%ERRORLEVEL%"=="0" goto failed
popd
exit /b 0

:failed
echo Video Review could not start. See the error above.
pause
exit /b 1
