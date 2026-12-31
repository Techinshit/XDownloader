X 미디어 다운로더

■ 원클릭 실행 (Windows / macOS / Linux)
- Windows: start-windows.bat 더블클릭
- macOS: start-mac.command 더블클릭
- Linux: start-linux.sh 더블클릭(파일 관리자에서 "실행" 선택) 또는 터미널에서 ./start-linux.sh
  (실행 권한이 없으면: chmod +x start-linux.sh scripts/launch-unix.sh)

- 처음 실행할 때 필요한 것이 없으면 먼저 동의를 묻고 자동으로 설치합니다. (인터넷 필요)
  - Node.js 22 이상: macOS는 Homebrew(있으면) 또는 nodejs.org 공식 배포본(무결성 확인 후
    ~/.local/share/xdl/node 에 설치), Windows는 winget, Linux는 공식 배포본을 자동 설치.
    설치를 원하지 않으면 n을 입력하면 되고, 직접 설치 안내가 나옵니다.
  - 앱 패키지(node_modules): npm install 자동 실행.
  - Broadcast용 yt-dlp/ffmpeg: macOS Homebrew, Windows winget, Linux apt/dnf/pacman/zypper로
    자동 설치. 설치를 건너뛰어도 일반 게시물 기능은 그대로 쓸 수 있습니다.
  - 동의 없이 자동 설치하려면: npm start -- --yes (또는 -y)
- GitHub에 새 버전이 나오면 실행할 때 새 버전 안내가 나오고, 동의하면 바로 내려받아
  패키지 변경분을 설치한 뒤 새 버전으로 실행합니다.
  - 업데이트 확인/적용을 건너뛰려면: npm start -- --no-update
- 서버가 준비되면 기본 브라우저로 http://127.0.0.1:8080 을 자동으로 엽니다.
- 실행 중에는 터미널 창을 닫지 마세요. 종료하려면 그 창에서 Ctrl+C를 누르거나 창을 닫습니다.
- 이미 실행 중일 때 다시 실행하면 새 서버를 띄우지 않고 브라우저만 엽니다.
- 포트 8080을 다른 프로그램이 쓰고 있으면 안내를 보여주고 종료됩니다.
- macOS에서 "확인되지 않은 개발자" 경고가 나오면 start-mac.command를 우클릭 → 열기.
- Linux 파일 관리자에서 더블클릭이 편집기로 열리면 터미널에서 ./start-linux.sh 를 실행하세요.

■ 직접 실행
1. Node.js 22 이상이 필요합니다.
2. 이 폴더에서:
   npm install
   npm run dev
   (또는 npm start — 첫 실행 시 동의를 묻고 패키지 자동 설치, 브라우저 열기까지 한 번에)
3. 브라우저에서 http://127.0.0.1:8080 을 엽니다.

■ 제거 및 의존성 정리
프로그램을 더 이상 사용하지 않으면 서버 창을 먼저 닫은 뒤 아래 파일을 실행하세요.
- Windows: uninstall-windows.bat 더블클릭
- macOS: uninstall-mac.command 더블클릭
- Linux: ./uninstall-linux.sh 실행
실행하면 아래 항목을 각각 물어보고, y를 입력한 항목만 제거합니다.
- 앱 폴더의 node_modules와 빌드 캐시(.vercel, .tanstack 등), Broadcast 임시 파일
- 런처가 ~/.local/share/xdl/node 에 설치한 Node.js/npm (macOS/Linux)
- 패키지 관리자(Homebrew/winget/apt/dnf/pacman/zypper)로 설치된 Node.js/npm, yt-dlp, ffmpeg
  * 시스템 전체에 설치된 Node.js, yt-dlp, ffmpeg는 다른 프로그램이 함께 사용할 수 있으니
    해당 항목은 다른 프로그램에서도 쓰지 않는지 확인한 뒤 선택하세요.
- 브라우저에 저장된 쿠키/최근 링크 기록은 브라우저의 사이트 데이터에서 직접 삭제해야 합니다.
  (http://127.0.0.1:8080)
- 프로그램 폴더 자체는 자동 삭제하지 않으므로, 정리가 끝나면 폴더를 직접 삭제하세요.

■ 포터블(설치 불필요) 빌드
이 폴더를 직접 실행하지 않고, Node.js·yt-dlp·ffmpeg를 모두 안에 담은 실행 폴더를
만들어 배포할 수 있습니다. (개발자용)
- 만들기: node portable/build.mjs  (또는 npm run portable)
- 결과: portable/dist/XDownloader-<버전>-<플랫폼>/ 와 같은 이름의 .zip
- 사용자는 압축을 풀고 XDownloader.command(macOS) / XDownloader.sh(Linux) /
  XDownloader.bat(Windows)만 실행하면 됩니다. npm·Node 설치가 필요 없습니다.
- 자세한 옵션은 portable/README.txt 를 참고하세요.

■ 모바일 앱 (Android)
- 같은 기능을 안드로이드 앱으로도 쓸 수 있습니다. 소스와 빌드 방법은 mobile/ 폴더를 참고하세요.
- 앱은 Capacitor WebView 기반이며, 사진·영상·움짤을 갤러리의 "XDownloader" 앨범에 저장합니다.
- X 앱에서 공유 → XDownloader로 링크를 바로 보내거나, 여러 링크를 한 번에 넣을 수 있습니다.
- 민감 게시물 쿠키와 WEBP/WEBM 변환, 취소·재시도·제3자 라이선스 고지를 지원하고,
  Broadcast는 모바일에서 제외됩니다.
- 빌드: Actions → Android APK build (또는 mobile 폴더에서 npm run android:debug)
- 결과물: 릴리즈에 첨부되는 XDownloader-<버전>-android.apk (release keystore 서명)

■ 라이선스
- XDownloader 자체 코드: PolyForm Noncommercial License 1.0.0 (LICENSE)
  비상업적 용도로만 사용·수정·배포할 수 있습니다. 상업적 이용은 허용되지 않습니다.
- 번들로 함께 배포되는 Node.js, yt-dlp, ffmpeg, 오픈소스 패키지 등은 각자의
  라이선스를 따르며, 포터블 빌드의 licenses/ 폴더와 THIRD_PARTY_NOTICES.txt에
  관련 고지를 포함합니다.
- Required Notice: Copyright 2026 Techinshit (https://github.com/Techinshit)

■ 사용법
- 게시물 링크를 넣고 찾기를 누른 뒤 저장(또는 모두 저장)합니다.
  - 여러 링크를 줄바꿈으로 구분해 한 번에 조회할 수 있고, 클립보드 붙여넣기 버튼도 있습니다.
  - "이미지를 WEBP로", "영상·움짤을 WEBM으로" 체크박스로 저장 형식을 고릅니다. (기본: 둘 다 켜짐)
  - 체크를 끄면 원본(JPG/PNG/MP4) 그대로 저장됩니다.
  - WEBM 변환은 브라우저(WASM)에서 처리되며 영상 길이에 따라 시간이 걸립니다.
    변환에 실패하면 원본 MP4로 저장됩니다.
  - 다운로드·변환 중 진행률이 표시되고, 취소·다시 시도할 수 있습니다.
  - 파일 이름 형식(작성자/날짜/게시물 ID)을 고르고, 저장 폴더를 직접 선택할 수 있습니다.
  - 쿠키 영역의 "저장된 쿠키 삭제" 버튼으로 브라우저에 저장된 쿠키를 지울 수 있습니다.
- 성인·민감 글은 x.com 쿠키의 auth_token, ct0를 넣어야 합니다.
  "성인·민감 게시물 쿠키"를 펼친 뒤 auth_token=…; ct0=… 를 붙여넣거나,
  Get cookies.txt 등으로 내보낸 .txt/.json 파일을 선택하거나 쿠키 영역으로 끌어다 놓으세요.
  (파일을 끌고 오면 패널이 자동으로 펼쳐지고, 선택한 텍스트를 끌어다 놓아도 됩니다.
   브라우저 쿠키 DB 파일(.sqlite)은 지원하지 않습니다.)
  그 값은 로그인 세션입니다. 남에게 보내지 마세요.
- Broadcast(라이브·다시보기) 링크(x.com/i/broadcasts/…)를 넣으면 서버 대기열에 추가됩니다.
  - 서버에 yt-dlp와 ffmpeg가 필요합니다.
    macOS: brew install yt-dlp ffmpeg
    Windows: winget install yt-dlp.yt-dlp Gyan.FFmpeg
    Linux: 예) sudo apt install ffmpeg yt-dlp (배포판에 따라 패키지 이름이 다를 수 있음)
    설치되어 있지 않으면 원클릭 실행 시 설치 동의를 묻고 자동으로 설치합니다.
    거절하거나 자동 설치에 실패해도 일반 게시물 기능은 그대로 쓸 수 있습니다.
  - 한 번에 하나씩 순서대로 받고, 진행률·속도·남은 시간이 표시됩니다. 취소·지우기 가능.
  - 완료되면 "저장" 버튼으로 내려받습니다. 파일은 임시 폴더에 보관되고 2시간 뒤 자동 정리됩니다.
  - "영상·움짤을 WEBM으로" 체크 시 서버 ffmpeg(VP9+Opus)로 변환하고, 실패하면 MP4로 제공합니다.
  - 라이브 방송은 종료될 때까지 계속 받으며 취소하면 중단됩니다. 시작 전 방송은 시작 후 추가하세요.
  - 대기열은 서버 메모리에 있어 서버를 재시작하면 초기화됩니다.
