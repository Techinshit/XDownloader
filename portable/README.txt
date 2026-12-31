XDownloader 포터블 빌드
=======================

같은 저장소에서 "설치가 필요 없는" 실행 폴더를 만드는 개발용 도구입니다.
일반 사용자는 이 폴더를 건드릴 필요가 없고, 만들어진 결과물만 받아 쓰면 됩니다.

■ 만드는 방법 (개발자)
  node portable/build.mjs

  결과: portable/dist/XDownloader-<버전>-<target>/ 와 같은 이름의 .zip
        (.zip.sha256 체크섬 파일도 함께 생성됩니다)
  실행: 만들어진 폴더의 XDownloader.command (macOS) / XDownloader.sh (Linux) /
        XDownloader.bat (Windows)

■ 옵션
  --target <key>     대상 플랫폼 (기본: 현재 컴퓨터)
                     darwin-arm64, darwin-x64, linux-x64, linux-arm64, win32-x64
  --no-node          Node 런타임을 넣지 않음 (시스템 Node.js 사용)
  --no-tools         yt-dlp/ffmpeg/ffprobe 를 넣지 않음 (방송 저장 기능 비활성)
  --no-zip           ZIP 없이 폴더만 생성
  --skip-build       앱을 다시 빌드하지 않고 기존 .output 사용
  --node-version vX  넣을 Node.js 버전 (기본: 빌드에 쓰는 Node 버전)

  예) node portable/build.mjs --target win32-x64 --no-zip

■ 결과물 구조
  XDownloader-<버전>-<target>/
    app/          Nitro node-server 빌드 (.output)
    runtime/      대상 OS용 Node.js 런타임
    bin/          yt-dlp, ffmpeg, ffprobe
    licenses/     동봉 바이너리 라이선스
    launcher/     시작 도우미 (포트 확인, 브라우저 열기, 오류 안내)
    XDownloader.command|sh|bat
    LICENSE       XDownloader 라이선스 (PolyForm Noncommercial 1.0.0)
    THIRD_PARTY_NOTICES.txt  오픈소스 패키지 고지
    README.txt    사용자용 안내

■ 동작 방식
  1. XDL_NITRO_PRESET=node-server 로 npm run build 실행
     (vite.config.ts 가 이 값을 읽어 Vercel 대신 자립 실행 서버를 만듭니다)
  2. .output 을 app/ 으로 복사
  3. nodejs.org 에서 대상 OS용 Node.js 런타임 다운로드
  4. yt-dlp 공식 바이너리, ffmpeg-static 정적 빌드 다운로드
  5. 실행 스크립트와 README 생성 후 ZIP 압축

  다운로드 파일은 portable/.cache 에 캐시되므로 두 번째 빌드부터는 빠릅니다.
  dist/ 와 .cache/ 는 git에 커밋되지 않습니다.

■ GitHub Actions 자동 빌드
package.json 버전을 올려 main에 푸시하면 다음과 같이 자동으로 배포됩니다.
- "Auto version tag" 워크플로가 v<버전> 태그를 생성
- 새 태그가 만들어졌을 때만 "Portable build" 워크플로가 실행되어
  darwin-arm64, darwin-x64, linux-x64, linux-arm64, win32-x64 ZIP을 만듭니다
- 만들어진 ZIP과 .sha256 체크섬이 해당 GitHub Release 자산으로 첨부됩니다
- 수동 실행: Actions → Portable build → Run workflow
  (태그를 비우면 빌드만 하고 릴리즈에는 올리지 않습니다)

■ 주의
  - macOS/Windows 에서는 코드 서명이 없어 첫 실행 시 경고가 나올 수 있습니다.
    (README.txt 에 우회 방법을 적어 두었습니다)
  - ffmpeg 정적 빌드는 GPL 라이선스입니다. licenses/ 폴더를 함께 배포하세요.
  - 다른 OS용으로 빌드(--target)할 수는 있지만, 실행 검증은 해당 OS에서 해야 합니다.
