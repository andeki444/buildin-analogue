@echo off
cd /d "%~dp0"
if not exist node_modules\next\dist\bin\next (
  call npm.cmd ci
  if errorlevel 1 goto failed
)
node scripts\local.mjs %*
if not errorlevel 1 exit /b 0
:failed
pause
exit /b 1
