# 저장소 소유자가 할 일

공개 이미지를 처음 발행할 때와 결과 보고용 앱을 처음 등록할 때 `pcugame` 소유자 계정이 필요하다.
계정 비밀번호, 로그인 세션, 개인 액세스 토큰, 앱 개인키 원문은 운영자와 공유하지 않는다.
두 작업 모두 운영 중인 앱을 재시작하거나 데이터베이스를 변경하지 않는다.

## 1. 새 컨테이너 패키지만 공개

1. [새 패키지](https://github.com/users/pcugame/packages/container/package/pcu-graduationproject-v2-api-public)의 이름이
   **`pcu-graduationproject-v2-api-public`**인지 확인한다. 마지막의 `-public`까지 확인한다.
   기존 `pcu-graduationproject-v2-api`의 과거 버전과 공개 범위는 그대로 둔다.
2. [이미지 빌드](https://github.com/pcugame/pcugame.github.io-infra/actions/workflows/deploy-api.yml)가 성공했고
   새 패키지의 다이제스트가 해당 빌드와 일치하는지 확인한다. 빌드 실패 시 공개하지 않는다.
3. **Package settings → Danger Zone → Change visibility → Public**을 선택하고 이름을 입력해 확인한다.
   [GitHub에서 공개 전환을 되돌릴 수 없다](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#configuring-visibility-of-packages-for-your-personal-account).
   패키지 전체를 누구나 내려받을 수 있게 된다. 쓰기 권한은 추가하지 않는다.

## 2. 배포 결과 보고용 GitHub App 등록

소유자 PC에 Node.js 20.19 이상과 GnuPG가 필요하다. 서버 관리 권한은 필요 없다.
등록 전 운영자에게 수신 키의 지문 `82D0 ACF0 5FE7 5116 8C49 045F 8506 31C2 6A57 FF9E`를 확인한다.
키가 만료됐거나 지문이 다르면 등록을 중지하고 수신 키를 먼저 검토한다.

1. 검토한 소스의 최상위 폴더에서 다음 명령을 실행하고 터미널을 열어 둔다.

   ```sh
   node server/pull/register-app.mjs
   ```

2. 같은 PC에서 `pcugame` 계정으로 GitHub에 로그인하고 터미널에 표시된
   `http://127.0.0.1:47831/register`를 연다. 등록 페이지는 로컬에서만 한 시간 동안 열린다.
3. **GitHub에서 앱 등록 시작 → Create GitHub App**을 선택한다.
   [GitHub App 등록 절차](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)로
   비공개 앱을 만든다. Actions와 Contents 읽기, Commit statuses 쓰기 및 기본 Metadata 읽기만 허용한다.
   웹훅, 패키지 권한, 코드 쓰기, 사용자 권한은 필요 없다.
4. **Only select repositories**에서 **pcugame.github.io-infra** 하나만 선택하고 **Install**을 누른다.
   화면이 자동으로 열리지 않으면 터미널에 표시된 설치 링크를 쓴다.
5. 작업 폴더에 생성된 **`pcu-app.json.asc`**만 기존의 비공개 전달 경로로 운영자에게 보낸다.
   명령은 GitHub가 발급한 앱 ID와 개인키를 서버 공개키로 암호화한다. 파일을 저장소나 공개 이슈에 올리지 않는다.
   운영자가 정상 동작을 확인한 뒤 전달용 파일을 지운다.

이미 등록한 앱이 있으면 중복 생성하지 않는다. 등록 도중 오류가 났다면
[GitHub App 설정](https://github.com/settings/apps)에서 기존 등록과 설치 상태를 먼저 확인한다.
이 도구는 이미 존재하는 전달 파일을 덮어쓰지 않는다.

## 운영자 확인

1. 운영 서버에 검토한 소스와 암호화된 파일을 비공개로 전달한다. `gh-deploy` 계정에서
   저장소 루트를 기준으로 다음을 실행한다. 암호 해제에는 기존 수동 이미지 전송용 키를 사용한다.

   ```sh
   node server/pull/import-app.mjs < /비공개경로/pcu-app.json.asc
   ```

   잘못된 수신 키, 중지된 앱, 다른 소유자, 전체 저장소 설치, 과도한 권한, 조회 실패 시 중단한다.
   검사가 성공하면 `~/.config/pcu-release/app.json`에 권한 0600으로 저장한다.
   기존 파일이 있으면 중단한다. 교체 시 타이머와 작업 상태를 확인하고 이전 파일을 안전하게 보관한다.
2. 공개 패키지의 고정 다이제스트에 대해 사용자 인증 없이 이미지와 소스 커밋을 확인한다.
   두 조건을 확인한 뒤 [리스너 교체와 검증](README.md)을 진행한다. 기존 개인 토큰은
   새 리스너가 `check-pull`에 성공한 뒤 폐기한다. Pages 게시 권한은 독립적으로 관리한다.
