@echo off
setlocal
set "BIN_DIR=%~dp0"
set "ROOT_DIR=%BIN_DIR%.."
set "CSC=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"

if not exist "%CSC%" (
    set "CSC=C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)

if not exist "%CSC%" (
    echo [ERROR] Could not find .NET 4.x C# compiler ^(csc.exe^).
    exit /b 1
)

echo [1/2] Compiling bin\ptz-cli.exe ...
"%CSC%" /nologo /optimize+ /warn:4 /warnaserror+ /platform:anycpu /target:exe /out:"%BIN_DIR%ptz-cli.exe" "%BIN_DIR%ptz-cli.cs"
if errorlevel 1 (
    echo [ERROR] Failed to compile ptz-cli.exe
    exit /b 1
)
echo [OK]  Compiled "%BIN_DIR%ptz-cli.exe"

echo [2/2] Compiling bin\PTZ-Pro2-Desktop.exe ...
"%CSC%" /nologo /optimize+ /warn:4 /warnaserror+ /platform:anycpu /target:winexe /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll /out:"%BIN_DIR%PTZ-Pro2-Desktop.exe" "%ROOT_DIR%\desktop\ptz-tray.cs"
if errorlevel 1 (
    echo [ERROR] Failed to compile PTZ-Pro2-Desktop.exe
    exit /b 1
)
echo [OK]  Compiled "%BIN_DIR%PTZ-Pro2-Desktop.exe"

echo.
echo [DONE] Both native PTZ Pro 2 executables built cleanly with zero warnings.
endlocal
exit /b 0
