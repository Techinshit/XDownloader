@echo off
chcp 65001 >nul
setlocal EnableExtensions
set "ROOT=%~dp0"
cd /d "%ROOT%"

echo XDownloader 제거 도우미
echo 서버가 실행 중이라면 먼저 해당 터미널 창에서 Ctrl+C로 종료해 주세요.
echo.

call :ask "앱 폴더의 npm 패키지(node_modules), 빌드 캐시, Broadcast 임시 파일을 삭제할까요?"
if not "%ANSWER%"=="y" goto :after_local
for %%D in (node_modules .tanstack .vercel .nitro dist build coverage) do (
  if exist "%ROOT%%%D" (
    rmdir /s /q "%ROOT%%%D"
    echo   삭제됨: %ROOT%%%D
  )
)
if exist "%TEMP%\xdl-broadcasts" (
  rmdir /s /q "%TEMP%\xdl-broadcasts"
  echo   삭제됨: %TEMP%\xdl-broadcasts
)
:after_local
echo.

where winget >nul 2>nul
if errorlevel 1 goto :after_winget

call :is_winget_installed OpenJS.NodeJS.LTS
if errorlevel 1 goto :check_ytdlp
call :ask "winget으로 설치된 Node.js/npm을 제거할까요? (다른 프로그램이 쓰고 있다면 n)"
if not "%ANSWER%"=="y" goto :check_ytdlp
winget uninstall --id OpenJS.NodeJS.LTS -e --accept-source-agreements
if errorlevel 1 echo   winget 제거 실패 - 수동으로 제거해 주세요.

:check_ytdlp
call :is_winget_installed yt-dlp.yt-dlp
if errorlevel 1 goto :check_ffmpeg
call :ask "winget으로 설치된 yt-dlp를 제거할까요? (다른 프로그램이 쓰고 있다면 n)"
if not "%ANSWER%"=="y" goto :check_ffmpeg
winget uninstall --id yt-dlp.yt-dlp -e --accept-source-agreements
if errorlevel 1 echo   winget 제거 실패 - 수동으로 제거해 주세요.

:check_ffmpeg
call :is_winget_installed Gyan.FFmpeg
if errorlevel 1 goto :after_winget
call :ask "winget으로 설치된 ffmpeg를 제거할까요? (다른 프로그램이 쓰고 있다면 n)"
if not "%ANSWER%"=="y" goto :after_winget
winget uninstall --id Gyan.FFmpeg -e --accept-source-agreements
if errorlevel 1 echo   winget 제거 실패 - 수동으로 제거해 주세요.

:after_winget
echo.
echo 참고:
echo - 브라우저에 저장된 쿠키/최근 링크 기록은 브라우저의 사이트 데이터에서 직접 삭제해 주세요.
echo   (주소: http://127.0.0.1:8080)
echo - 프로그램 폴더 자체는 자동 삭제하지 않았습니다. 더 이상 필요 없으면 이 폴더를 삭제하세요:
echo   %ROOT%
echo.
echo 제거 도우미가 끝났습니다.
pause
exit /b 0

:is_winget_installed
winget list --id "%~1" -e --accept-source-agreements 2>nul | findstr /i /c:"%~1" >nul
exit /b %ERRORLEVEL%

:ask
set "ANSWER="
set /p "ANSWER=%~1 [y/N] "
if /i "%ANSWER%"=="y" goto :ask_yes
if /i "%ANSWER%"=="yes" goto :ask_yes
if "%ANSWER%"=="네" goto :ask_yes
if "%ANSWER%"=="예" goto :ask_yes
set "ANSWER=n"
exit /b 0
:ask_yes
set "ANSWER=y"
exit /b 0
