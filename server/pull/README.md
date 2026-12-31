# 운영 서버에서 배포 요청 가져오기

현재 Quadlet을 운영 중인 `gh-deploy` 계정에 한 번 설치한다. 일반 배포는
[Deploy Release](../../.github/workflows/release-api-cutover.yml)를 `master`에서 수동 실행한다.
[작업별 순서와 복구 조건](../../docs/operations/deployment.md)을 먼저 확인한다.

## 연결과 권한

- 한국 IP와 Tailscale로 제한한 관리 연결을 그대로 둔다. CI에 서버 SSH 키나 네트워크 참여 권한을 주지 않는다.
  공개 저장소의 PR 또는 범용 Actions 작업을 운영 서버에서 실행하지 않는다.
- 서버는 HTTPS로 GitHub API, 공개 제어 저장소, GHCR과 해당 이미지 저장소, 공개 웹·파일에 접근한다.
  Git, Node.js 20 이상, Bash, GNU coreutils, util-linux의 flock, systemd 사용자 관리자와 기존 Podman·Python 3 환경을 쓴다.
  서버에 GitHub CLI나 npm 패키지를 설치할 필요가 없다.
- [공개 API 패키지](https://github.com/users/pcugame/packages/container/package/pcu-graduationproject-v2-api-public)는
  로그인 없이 다이제스트로 가져온다. `ghcr.user`와 `read:packages` 권한은 필요 없다.
  최초 빌드 후 관리자가 **새 패키지**의 Package settings → Change visibility에서 Public을 선택한다.
  [공개 전환은 되돌릴 수 없다](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#configuring-visibility-of-packages-for-your-personal-account).
  과거 이미지가 있는 `pcu-graduationproject-v2-api`는 비공개로 유지한다.
- GitHub API 조회와 [커밋 상태 쓰기](https://docs.github.com/en/rest/commits/statuses)는 이 저장소에만
  설치한 비공개 GitHub App이 담당한다. Actions·Contents 읽기와 Commit statuses 쓰기를 사용한다.
  [설치 토큰](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)은
  메모리에서만 유지하고 만료 전에 갱신한다. 별도의 Pages 쓰기 토큰은 Actions에 둔다.
- 상태 쓰기 권한만으로는 게시를 승인할 수 없다. 호스트 전용 Ed25519 개인키로 저장소, 워크플로,
  실행 번호·시도 번호, SHA, 요청 이름과 결과를 묶어 서명한다. Actions가 [공개키](receipt.pub)로 검증한다.
  이 키는 SSH나 기존 수동 이미지 전송용 GnuPG 키와 별개이다.

## 최초 설치와 교체

관리 연결에서 `sudo -H -u gh-deploy bash`로 전환한다. 아래 명령은 모두 그 계정에서 실행한다.
사용자 관리자가 로그인 종료 뒤에도 살아 있도록 운영자가 설정한 linger와 기존 Quadlet 상태를 확인한다.

```bash
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
loginctl show-user "$USER" -p Linger
systemctl --user is-active gp-postgres.service gp-api.service
umask 077
config="$HOME/.config/pcu-release"
install -d -m 700 "$config"
```

기존 서버의 `receipt.key`를 유지한다. 새 서버이거나 개인키를 분실했을 때만 타이머를 멈춘 상태에서
다음과 같이 새 키를 만들고 **공개키만** `server/pull/receipt.pub`로 검토·교체한다.
새 키를 쓰는 코드가 반영되기 전에 기존 서버의 키를 덮어쓰면 배포할 수 없다.

```bash
( set -C; openssl genpkey -algorithm ed25519 > "$config/receipt.key" )
openssl pkey -in "$config/receipt.key" -pubout
```

[소유자 등록과 앱 가져오기](OWNER.md)를 먼저 완료한다. `app.json`은 `gh-deploy` 소유의 0600 파일로 두고
앱 키, 서명 키, 암호화된 전달 파일을 저장소에 올리지 않는다. 만료된 개인 토큰으로 대체하지 않는다.
교체할 때는 작업과 잠금 상태를 먼저 확인한다. 새 키로 조회·상태 보고를 검증한 뒤 이전 앱 키를 폐기한다.

공개 파일 검사를 별도로 지정하려면 같은 디렉터리의 `smoke-url`에 공개된 HTTPS 객체 주소 한 줄을
권한 0600으로 저장한다. 생략하면 공개 전시회 포스터를 선택한다. 서명 URL과 비공개 파일은 허용하지 않는다.

설치할 코드를 검토하고 40자리 커밋을 지정한다. 아래의 `reviewed`는 검토한 설치 버전과 일치해야 한다.
최초 설치와 이후 리스너 갱신에 같은 명령을 쓴다. 배포 요청이 없는 시간에 진행한다.

```bash
(
  set -eu
  read -rp 'Reviewed commit SHA: ' reviewed
  [[ "$reviewed" =~ ^[0-9a-f]{40}$ ]]
  checkout=$(mktemp -d)
  git -C "$checkout" init -q
  git -C "$checkout" fetch --no-tags --depth=1 https://github.com/pcugame/pcugame.github.io-infra.git "$reviewed"
  git -C "$checkout" checkout --quiet --detach FETCH_HEAD
  test "$(git -C "$checkout" rev-parse HEAD)" = "$reviewed"
  bash "$checkout/server/pull/install.sh" "$reviewed"
)
```

`install.sh`는 입력 SHA의 제어 파일을 `~/.local/share/pcu-release/` 아래에 설치한다.
임시 링크를 통해 키와 요청 조회를 검증한 뒤 `current` 링크를 교체한다.
설치된 리스너는 자동 갱신하지 않는다. `server/pull`의 프로토콜·서명·서비스나
호스트 코드가 변경되면 같은 절차로 다시 설치한다. 이전 설치본은 보존한다. 호환되는 이전 리스너를 다시
설치해도 DB와 실행 중인 앱에는 영향을 주지 않는다. 앱 버전 복구는 별도의 운영 절차를 따른다.

## 확인과 일시 정지

```bash
node "$HOME/.local/share/pcu-release/current/server/pull/host.mjs" check
systemctl --user list-timers pcu-release.timer
journalctl --user -u pcu-release.service -n 40 --no-pager
```

`check`는 키 일치 여부와 요청 조회만 확인한다. `Host key and workflow lookup verified.`로 시작하는
출력이 있어야 성공이다. 출력 없이 종료되면 리스너 경로와 설치 버전을 확인한다.
등록한 앱 ID를 확인한다. 앱 설정이 없거나 권한과 설치 대상이 다르면 조회에 실패한다.
타이머는 매번 설정 파일을 다시 읽는다. 키를 교체한 뒤 서비스를 재시작할 필요가 없다.
`master`에 워크플로가 반영된 뒤 **Deploy Release → check-pull**로 양방향 확인을 한다.
실행별 제어 파일을 가져와 SHA와 공개키를 검사하고 서명한 완료 상태를 보낸다. 서비스 중지,
이미지 설치, DB 작업과 웹 게시는 없다. 패키지 공개 여부는 검증된 빌드의 `release-image.json`에서
가져온 전체 주소를 다음과 같이 확인한다. 실패하면 배포를 중단하고 새 패키지의 공개 설정을 확인한다.

```bash
(
  set -eu
  read -rp 'Verified public image with digest: ' image
  [[ "$image" =~ ^ghcr\.io/pcugame/pcu-graduationproject-v2-api-public@sha256:[0-9a-f]{64}$ ]]
  auth=$(mktemp)
  trap 'rm -f -- "$auth"' EXIT
  printf '%s' '{"auths":{}}' > "$auth"
  podman manifest inspect --authfile "$auth" "$image" >/dev/null
)
```

`systemctl --user stop pcu-release.timer`는 다음 조회를 멈춘다. 실행 중인 서비스를 강제로 종료하지 않는다.
작업이 끝난 뒤 `systemctl --user start pcu-release.timer`로 재개한다. 장기간 중지할 때는
`systemctl --user disable --now pcu-release.timer`를 쓴다.

## 실행 기록과 장애 처리

1. 약 2분 간격으로 현재 실행 중인 수동 `master` 요청만 조회한다. 환경 단계를 통과한 `cutover`가
   요청 게시를 마치고 응답을 기다릴 때만 시작한다. 같은 GitHub 실행의 다시 실행, 이전 실행,
   10분 넘은 요청, 취소·완료된 실행을 새 배포로 소비하지 않는다.
2. Actions 산출물 이름 `pcu-pull-v2-<run_id>-<run_attempt>-<operation>-<digest 또는 none>`에
   공개 가능한 식별자만 둔다. 호스트는 해당 실행의 메타데이터만 읽는다. 압축을 풀거나 원격 명령을
   받지 않는다. 실행별 제어 파일은 GitHub의 해당 `master`에서 직접 가져온다.
3. 호스트와 수동 백업이 `cutover-state/operator-release.lock`을 공유한다. 이미지와 설정 검사 후
   쓰기를 중지하기 전 요청과 브랜치를 다시 확인한다. 요청을 수락하면 Actions가 결과를 기다린다.
   일시적인 통신 장애에는 조회와 같은 서명 결과의 전송만 최대 두 번 더 시도한다.
   진행 중인 SQL이나 서비스 전환은 자동 재시도하지 않는다.
4. 작업 결과는 `/srv/graduationproject_v2/pull-state/<run_id>-<run_attempt>/receipt.json`에
   기록한다. `active`는 실행 중이거나 중단 후 확인이 필요한 시도를 가리킨다. `latest.json`의
   실행 번호와 이전 시도 디렉터리는 중복 실행을 막는다. 완료 통신이 실패해도 호스트 기록을 우선 확인한다.
5. 중단된 경우 타이머를 멈추고 서비스 종료와 잠금 해제를 확인한다. 영수증, 저널, 같은 키의
   `cutover-state/recovery-*/migration-attempted`, DB 이력·실제 스키마, Quadlet·Pages 상태와 백업을
   [실패와 복구 절차](../../docs/operations/deployment.md#실패와-복구)에 따라 대조한다.
   복구가 끝났거나 승인된 forward-fix를 준비한 경우에만 해당 시도의 `active`를 보존용으로 이동한다.
   아래 명령은 실행 키가 다르거나 잠금이 사용 중이면 거부한다. 과거 키로 단계를 재실행하지 않는다.

```bash
(
  set -eu
  cd /srv/graduationproject_v2
  exec 9>cutover-state/operator-release.lock
  flock -n 9
  read -rp 'Reviewed run_id-run_attempt: ' key
  [[ "$key" =~ ^[0-9]+-[0-9]+$ ]]
  test "$(node -p 'JSON.parse(require("node:fs").readFileSync("pull-state/active")).key')" = "$key"
  test ! -e "pull-state/$key/operator-reviewed"
  mv -T pull-state/active "pull-state/$key/operator-reviewed"
)
```

타이머를 재개한 뒤 필요한 작업을 새로 수동 실행한다. `mutation-drained`가 남아 있으면 일반 배포를
거부한다. 수동 전달과 운영자 전용 복구 도구는 [운영 가이드](../../docs/operations/deployment.md)를 따른다.
