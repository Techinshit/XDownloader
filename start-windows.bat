@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"
set "XDL_NODE_INSTALL_TRIED="

:node_detect
set "NODE_EXE="
for /f "delims=" %%I in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%I"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE if exist "%APPDATA%\nvm\current\node.exe" set "NODE_EXE=%APPDATA%\nvm\current\node.exe"
if not defined NODE_EXE if defined NVM_SYMLINK if exist "%NVM_SYMLINK%\node.exe" set "NODE_EXE=%NVM_SYMLINK%\node.exe"
if not defined NODE_EXE if defined NVM_HOME if exist "%NVM_HOME%\node.exe" set "NODE_EXE=%NVM_HOME%\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Volta\bin\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Volta\bin\node.exe"
if not defined NODE_EXE if exist "%USERPROFILE%\scoop\shims\node.exe" set "NODE_EXE=%USERPROFILE%\scoop\shims\node.exe"

if not defined NODE_EXE goto :node_missing
call :node_is_supported "%NODE_EXE%"
if not errorlevel 1 goto :node_ready
echo.
echo 설치된 Node.js가 22 버전 미만입니다: "%NODE_EXE%"
set "NODE_EXE="

:node_missing
echo.
echo Node.js 22 이상이 필요합니다.
if defined XDL_NODE_INSTALL_TRIED goto :node_manual
where winget >nul 2>nul
if errorlevel 1 goto :node_manual

set "ANSWER="
set /p "ANSWER=winget으로 Node.js LTS를 지금 설치할까요? [Y/n] "
if /i "%ANSWER%"=="n" goto :node_manual
if /i "%ANSWER%"=="no" goto :node_manual
if /i "%ANSWER%"=="아니오" goto :node_manual
if /i "%ANSWER%"=="아니요" goto :node_manual

echo.
echo winget으로 Node.js LTS를 설치합니다. 몇 분 걸릴 수 있습니다.
winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
set "XDL_NODE_INSTALL_TRIED=1"
goto :node_detect

:node_manual
echo.
echo Node.js 22 이상이 필요합니다.
echo https://nodejs.org/ko/download 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요.
set "ANSWER="
set /p "ANSWER=Node.js 설치 페이지를 브라우저로 열까요? [Y/n] "
if /i "%ANSWER%"=="n" goto :node_fail
if /i "%ANSWER%"=="no" goto :node_fail
if /i "%ANSWER%"=="아니오" goto :node_fail
if /i "%ANSWER%"=="아니요" goto :node_fail
start "" "https://nodejs.org/ko/download"

:node_fail
echo.
pause
exit /b 1

:node_ready
"%NODE_EXE%" "%~dp0scripts\launch.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" if not "%EXIT_CODE%"=="130" (
  echo.
  echo 오류로 종료되었습니다. 위 메시지를 확인해 주세요.
  pause
)
exit /b %EXIT_CODE%

:node_is_supported
"%~1" -e "process.exit(Number(process.versions.node.split('.')[0])>=22?0:1)" >nul 2>nul
exit /b %ERRORLEVEL%
