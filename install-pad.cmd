@echo off
setlocal
set "ROOT=%~dp0"
set "ADB_VENDOR_KEYS=%ROOT%.android-home\adbkey"
set "USERPROFILE=%ROOT%.android-home"
set "HOME=%USERPROFILE%"
set "APK=%ROOT%dsh-remote-pad-debug.apk"

if not exist "%APK%" (
  echo [ERROR] APK not found: %APK%
  exit /b 1
)

where adb >nul 2>nul
if errorlevel 1 (
  if exist "C:\Users\86178\AndroidDev\android-sdk\platform-tools\adb.exe" (
    set "ADB=C:\Users\86178\AndroidDev\android-sdk\platform-tools\adb.exe"
  ) else (
    echo [ERROR] adb not found. Install Android platform-tools or add it to PATH.
    exit /b 1
  )
) else (
  set "ADB=adb"
)

echo === devices ===
"%ADB%" devices -l
echo.

for /f "tokens=2" %%s in ('"%ADB%" devices ^| findstr /r /c:"\tdevice$"') do (
  echo Installing on %%s ...
  "%ADB%" -s %%s install -r "%APK%"
  if errorlevel 1 (
    echo [FAILED] install failed
    exit /b 1
  )
  echo [OK] installed. Open "DSH 遥控器" on the Pad.
  exit /b 0
)

echo [BLOCKED] No authorized device.
echo.
echo Do ONE of these:
echo   1^) USB: unlock Pad -^> Settings -^> Developer options -^> Revoke USB debugging authorizations
echo      -^> replug USB -^> tap "Allow" + "Always allow". Then run this script again.
echo   2^) Wireless: Pad -^> Developer options -^> Wireless debugging -^> Pair device with pairing code.
echo      Then run:  adb pair ^<ip:port^> ^<code^>    then:  adb connect ^<ip:port^>
echo   3^) Manual: copy dsh-remote-pad-debug.apk to the Pad and tap it in Files (allow unknown apps).
exit /b 2
