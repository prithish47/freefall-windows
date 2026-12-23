@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
if not exist "%~dp0app\dist\index.html" (
    echo The React interface has not been built. Run npm.cmd ci and npm.cmd run build in the app folder.
    pause
    exit /b 1
)
if not exist "%~dp0app\node_modules\electron\dist\electron.exe" (
    echo The desktop runtime is missing. Run npm.cmd ci and npm.cmd run setup in the app folder.
    pause
    exit /b 1
)
start "Freefall" /D "%~dp0app" "%~dp0app\node_modules\electron\dist\electron.exe" "%~dp0app"
exit /b %ERRORLEVEL%
