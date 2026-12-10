@echo off
setlocal
set "ROOT=%~dp0.."
set "EXE=%ROOT%\bin\PTZ-Pro2-Desktop.exe"
set "BUILD=%ROOT%\bin\build.bat"

if not exist "%EXE%" (
    echo [PTZ Pro 2] Desktop companion executable not found. Building now...
    if exist "%BUILD%" (
        call "%BUILD%"
    ) else (
        echo [ERROR] Build script missing: "%BUILD%"
        pause
        exit /b 1
    )
)

if not exist "%EXE%" (
    echo [ERROR] Failed to locate or compile "%EXE%".
    pause
    exit /b 1
)

start "" "%EXE%"
endlocal
exit /b 0
