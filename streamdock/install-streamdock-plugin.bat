@echo off
setlocal enabledelayedexpansion

title Logitech PTZ Pro 2 - Stream Dock Plugin Installer

echo ====================================================================
echo   Logitech PTZ Pro 2 - Mirabox / HotSpot Stream Dock Plugin Setup
echo ====================================================================
echo.

set "PLUGIN_ID=com.logitech.ptzpro2.sdPlugin"
set "SOURCE_DIR=%~dp0%PLUGIN_ID%"
set "PLUGINS_ROOT=%APPDATA%\HotSpot\StreamDock\plugins"
set "TARGET_DIR=%PLUGINS_ROOT%\%PLUGIN_ID%"

if not exist "%SOURCE_DIR%\manifest.json" (
    echo [ERROR] Plugin source folder not found:
    echo         "%SOURCE_DIR%"
    echo.
    echo Make sure you extracted the entire ZIP before running this script.
    echo.
    pause
    exit /b 1
)

if not exist "%PLUGINS_ROOT%" (
    echo [INFO] Stream Dock plugins folder not found yet:
    echo        "%PLUGINS_ROOT%"
    if exist "%APPDATA%\HotSpot\StreamDock" (
        echo [INFO] Creating plugins directory...
        mkdir "%PLUGINS_ROOT%"
    ) else (
        echo [WARN] HotSpot Stream Dock does not appear to be installed in %%APPDATA%%.
        echo        Creating "%PLUGINS_ROOT%" anyway so it is ready when installed.
        mkdir "%PLUGINS_ROOT%"
    )
)

echo [1/3] Checking for older installation...
if exist "%TARGET_DIR%" (
    echo       Removing previous copy at "%TARGET_DIR%"...
    rmdir /s /q "%TARGET_DIR%"
    if exist "%TARGET_DIR%" (
        echo.
        echo [ERROR] Could not remove old plugin folder. Stream Dock may be locking files.
        echo         Close Stream Dock completely from the system tray and re-run this script.
        echo.
        pause
        exit /b 1
    )
)

echo [2/3] Installing fresh plugin files...
xcopy "%SOURCE_DIR%" "%TARGET_DIR%\" /E /I /Y /Q >nul
if errorlevel 1 (
    echo.
    echo [ERROR] Failed to copy plugin files into "%TARGET_DIR%".
    echo.
    pause
    exit /b 1
)

echo [3/3] Verifying installation...
set "VERIFY_OK=1"
for %%F in (
    "manifest.json"
    "plugin.html"
    "plugin.js"
    "pi.html"
    "pi.js"
    "icons\category.png"
    "icons\preset.png"
    "icons\preset_active.png"
    "icons\move.png"
    "icons\action.png"
    "icons\action_on.png"
) do (
    if not exist "%TARGET_DIR%\%%~F" (
        echo [ERROR] Missing installed file: %%~F
        set "VERIFY_OK=0"
    )
)

if "%VERIFY_OK%"=="0" (
    echo.
    echo [ERROR] Installation verification failed.
    echo.
    pause
    exit /b 1
)

echo.
echo [SUCCESS] Logitech PTZ Pro 2 plugin installed cleanly!
echo           Location: "%TARGET_DIR%"
echo.
echo Next Steps:
echo   1. Restart HotSpot / Mirabox Stream Dock so it loads the new plugin.
echo   2. Open the "Logitech PTZ Pro 2" category in the right-hand actions list.
echo   3. Drag "PTZ Preset Hotkey", "PTZ Manual Control", or "PTZ Quick Action"
echo      onto any key.
echo   4. Paste your API Key from the PTZ Web Control Panel (Stream Dock ^& API tab)
echo      and click "Test Connection ^& Sync Presets".
echo.

set "SD_RUNNING=0"
tasklist /FI "IMAGENAME eq StreamDock.exe" 2>nul | find /I "StreamDock.exe" >nul
if not errorlevel 1 set "SD_RUNNING=1"

if "%SD_RUNNING%"=="1" (
    echo Stream Dock is currently running.
    choice /C YN /N /M "Would you like to restart Stream Dock now? [Y/N]: "
    if errorlevel 2 (
        echo.
        echo Please restart Stream Dock manually from the system tray when ready.
    ) else (
        set "SD_EXE="
        for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "(Get-Process -Name StreamDock -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Path)" 2^>nul`) do (
            set "SD_EXE=%%P"
        )
        echo Closing Stream Dock...
        taskkill /IM StreamDock.exe /F >nul 2>&1
        timeout /t 2 /nobreak >nul
        if defined SD_EXE (
            echo Relaunching "!SD_EXE!"...
            start "" "!SD_EXE!"
            echo Stream Dock restarted!
        ) else (
            echo Stream Dock closed. Please reopen Stream Dock from your Start Menu or Desktop.
        )
    )
)

echo.
pause
exit /b 0
