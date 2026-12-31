XDownloader Mobile (Android)

Capacitor + React로 만든 안드로이드 앱입니다. 데스크톱 버전(XDownloader)과는 별도로
mobile/ 폴더에서 관리합니다.

■ 지원 기능
- 게시물 링크 → 사진·영상·움짤 목록 → 기기 갤러리의 "XDownloader" 앨범에 저장
- X 앱에서 공유 → XDownloader로 링크 전달 (Android 공유 시트)
- 여러 링크를 줄바꿈으로 구분해 한 번에 조회 (링크별로 카드가 표시됨)
- 민감/성인 게시물: x.com 쿠키(auth_token, ct0)를 넣으면 앱 안에서만 저장해 조회
  (CapacitorHttp 네이티브 요청이라 CORS 없이 동작하고, 쿠키는 WebView에 남지 않음)
- WEBP 변환: 사진은 기기 캔버스로 즉시 변환 (빠름)
- WEBM 변환: 동봉된 FFmpeg.wasm(단일 스레드)을 앱 안에서 실행 (큰 영상은 느림)
- 다운로드·변환 진행률 표시, 개별 취소, 실패 시 다시 시도
- 최근 링크 기록, 클립보드 붙여넣기, 쿠키 삭제 버튼
- 앱 하단에서 프로젝트 라이선스와 제3자 라이선스 고지 확인
- 미지원: Broadcast(라이브/다시보기) — 안드로이드에서 yt-dlp 외부 프로세스를
  실행할 수 없어 의도적으로 제외했습니다.

■ 구조
mobile/
  src/
    App.tsx              화면(입력, 옵션, 쿠키, 결과 카드, 저장 진행률)
    lib/http.ts          CapacitorHttp(앱) / fetch(개발 브라우저) 공용 요청
    lib/tweet.ts         fxtwitter·vxtwitter 응답 파싱
    lib/xsession.ts      쿠키 파싱(Netscape/JSON/key=value) + GraphQL 조회
    lib/resolve.ts       링크 정규화(t.co, /i/) + 공개/세션 조회 오케스트레이션
    lib/convert.ts       WEBP(캔버스) · WEBM(FFmpeg.wasm) 변환
    lib/save.ts          다운로드 → 변환 → 갤러리 저장 (취소 시그널 지원)
    lib/links.ts         여러 링크 추출
    lib/share.ts         Android 공유 시트로 받은 텍스트 읽기
  android/app/src/main/java/com/techinshit/xdownloader/
    ShareReceiverPlugin.java  ACTION_SEND 공유 텍스트 수신 플러그인
  public/ffmpeg/         npm install 시 @ffmpeg/core에서 복사 (git 제외)
  resources/             아이콘·스플래시 SVG 원본
  scripts/
    copy-ffmpeg-core.mjs postinstall: FFmpeg.wasm 코어를 public/ffmpeg로 복사
    render-icons.sh      SVG → PNG 변환 (Chrome/Brave 필요)
  android/               Capacitor 안드로이드 프로젝트 (빌드 산출물은 git 제외)

■ 요구 사항 (개발자용)
- Node.js 24 이상, JDK 21, Android SDK (platform 37, build-tools 37.0.0)
  (Capacitor CLI 9가 Node 24 이상을 요구합니다)

  macOS 예시:
    brew install --cask android-commandlinetools
    brew install openjdk@21
    export JAVA_HOME=/opt/homebrew/opt/openjdk@21
    export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
    sdkmanager "platform-tools" "platforms;android-37.2" "build-tools;37.0.0"

■ 빌드
  cd mobile
  npm install
  npm run sync          # 웹 빌드 + android 프로젝트에 복사
  cd android && ./gradlew assembleDebug
  # 결과: mobile/android/app/build/outputs/apk/debug/app-debug.apk

  또는 한 번에:
  npm run android:debug

기기에 설치:
  adb install -r android/app/build/outputs/apk/debug/app-debug.apk
  (또는 APK 파일을 기기로 복사해 "출처를 알 수 없는 앱 설치" 허용 후 실행)

■ 개발 모드 (브라우저에서 UI 확인)
  npm run dev   # http://localhost:8090
브라우저에서는 Capacitor 플러그인 대신 fetch + <a download> 폴백으로 동작합니다.
쿠키 조회는 브라우저 CORS 때문에 앱(네이티브)에서만 동작합니다.

■ 아이콘/스플래시 다시 만들기
  sh scripts/render-icons.sh
  npx @capacitor/assets generate --android \
    --iconBackgroundColor "#f3efe6" --iconBackgroundColorDark "#f3efe6" \
    --splashBackgroundColor "#f3efe6" --splashBackgroundColorDark "#f3efe6"

■ 빌드 자동화 (GitHub Actions)
.github/workflows/ci.yml
- push/PR마다 웹·모바일 typecheck·lint·test·build 검사
.github/workflows/mobile.yml
- main에 새 버전 태그가 생기면 "Auto version tag"가 검사 통과 후 자동 호출 → APK를 해당 릴리즈에 첨부
- 수동 실행: Actions → Android APK build → Run workflow (태그를 넣으면 그 릴리즈에 첨부)
- 산출물: XDownloader-<mobile/package.json 버전>-android.apk + .sha256
- Release 서명: 저장소 Secrets에 아래 4개가 있으면 release keystore로 서명하고,
  없으면 debug 서명으로 폴백합니다.
  ANDROID_KEYSTORE_BASE64 (keystore 파일 base64)
  ANDROID_KEYSTORE_PASSWORD
  ANDROID_KEY_ALIAS
  ANDROID_KEY_PASSWORD
- 로컬 release 빌드는 같은 이름의 환경변수 또는 mobile/android/keystore.properties
  (storeFile, storePassword, keyAlias, keyPassword)로 서명할 수 있습니다.
  keystore와 비밀번호 파일은 git에 커밋하지 마세요(.gitignore 처리됨).
- 주의: 이전 debug 서명 APK가 설치된 기기에는 release 서명 APK를 덮어쓰기 설치할 수
  없으므로 한 번 삭제 후 새로 설치해야 합니다. 이후 업데이트는 계속 덮어쓰기 가능합니다.

■ 라이선스
- XDownloader 자체 코드: PolyForm Noncommercial License 1.0.0 (저장소 루트 LICENSE)
  비상업적 용도로만 사용·수정·배포할 수 있습니다.
- 앱 하단 "라이선스"에서 전문을 볼 수 있으며, 라이선스 전문이 앱 번들에 포함됩니다.
- 앱 하단 "제3자 고지"에서 THIRD_PARTY_NOTICES.txt 전문(FFmpeg.wasm·Capacitor·
  AndroidX 등)을 볼 수 있으며, 해당 고지 파일도 앱 번들에 포함됩니다.
- Required Notice: Copyright 2026 Techinshit (https://github.com/Techinshit)
- FFmpeg.wasm, Capacitor 등 제3자 구성 요소는 각자의 라이선스를 따릅니다.

■ 참고
- 게시물 조회에 X 웹 클라이언트 공개 bearer 토큰을 사용합니다. 데스크톱 앱과 동일하며
  빌드 시 VITE_X_BEARER_TOKEN 환경변수로 바꿀 수 있습니다.
- FFmpeg.wasm 코어(약 34MB)가 APK에 포함되어 APK 크기가 커집니다.
- 저장 경로는 Android 10+ MediaStore / 외부 미디어 폴더이므로 별도 저장 권한이 필요 없습니다.
