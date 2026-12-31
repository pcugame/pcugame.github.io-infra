# Production 배포 절차

일반 운영 배포는 `Deploy Release`를 `master`에서 수동 실행한다. 정확한 source SHA의 검증된 불변 이미지를 사용하고, Web·API·DB migration을 같은 release에서 처리한다. master push에 따른 이미지 빌드는 운영 적용과 별개이다.

운영 서버가 GitHub에 접속해 승인된 요청과 이미지를 가져온다. GitHub 러너는 서버로 SSH·SCP 접속을 하지 않는다. 한국 IP·Tailscale 관리 접속 제한을 유지한다. 첫 설치, 확인 명령, 키 교체, 중단된 요청 판정은 [서버 Pull 작업 설치와 복구](../../server/pull/README.md)를 따른다.

이 브랜치의 release 코드는 Quadlet 전환이 완료된 host와 일반 release의 schema 사전 조건이 충족된 DB를 대상으로 한다. 신규 서버·빈 DB의 초기 설치 절차는 포함하지 않는다. 특정 migration의 최초 전환과 예외 이력은 [기존 전환 기록](manual-release.md)에 분리한다.

## Workflow와 실행 경계

| 이름 | 파일 | 실행과 역할 |
| --- | --- | --- |
| PR Checks | [pr-checks.yml](../../.github/workflows/pr-checks.yml) | master 대상 PR 또는 수동 실행. `verify` 후 `integration` 수행 |
| Build API Release Image | [deploy-api.yml](../../.github/workflows/deploy-api.yml) | master의 지정 경로 push, 수동 실행 또는 재사용 호출. API 이미지 빌드·검증·게시 |
| Deploy Release | [release-api-cutover.yml](../../.github/workflows/release-api-cutover.yml) | master에서 수동 운영 적용. 일반 입력은 `operation=release` |

API build의 push 대상은 `apps/api/**`, `tools/ue-inspector/**`, `.dockerignore`, `packages/contracts/**`, 루트 `package.json`·`package-lock.json`, `server/deploy.sh`·`server/deploy/**`, 해당 build workflow, `.github/release-gates/web-before-api/**`, `server/verify-release-source.mjs`·`server/verify-github-release-boundaries.mjs`이다. Web 또는 문서만 변경된 커밋에는 이 push build가 실행되지 않을 수 있으며, 일반 release가 필요한 이미지를 생성한다.

Deploy Release는 `production` environment와 `production-object-cutover` 동시 실행 그룹을 사용한다. 실행 중인 작업을 자동 취소하지 않는다. control 검사는 `pcugame/pcugame.github.io-infra`, default branch `master`, 실행 ref `refs/heads/master`를 요구한다. 실제 GitHub required checks·review·environment 승인 설정은 저장소의 workflow 파일과 별도로 확인한다. 환경 이름만으로 검토자 승인이 보장되지는 않는다.

`production` 단계에서 실행 번호와 시도 번호, 작업 종류, 필요한 경우 검증한 다이제스트를 요청으로 게시한다. 서버의 `pcu-release.timer`가 약 2분마다 현재 실행 중인 요청만 조회한다. 공개키로 검증한 서버 응답을 받을 때까지 Actions가 실행과 잠금을 유지한다. 10분 안에 서버가 수락하지 않으면 실패한다. 실행 중 취소는 서버의 SQL이나 서비스 전환을 중단하지 못할 수 있으므로 반드시 호스트 영수증을 확인한다.

## 배포 전 조건

1. task PR의 검토와 필요한 `PR Checks`를 완료하고 `master`에 병합한다. 배포할 정확한 commit SHA를 확인한다.
2. 기존 `production` environment와 배포 설정을 확인한다. release 제어용 `.env`, operator-managed `runtime-env/common.env`·`api.env`·`postgres.env`, DB·백업 공간, Garage·NAS·reverse proxy 구성이 해당 이미지와 호환되어야 한다. runtime env 파일은 literal `KEY=value` 형식이며 shell로 실행하지 않는다.
3. Web·API 변경의 호환성과 서비스 중지 구간을 검토한다. 일반 release는 systemd로 API와 모든 worker를 중지하며, PostgreSQL과 pod는 유지한다. 최초 Quadlet 설치, 기존 generated unit 제거, pod 재생성은 release 스크립트에서 수행하지 않는다.
4. DB 변경은 [migration policy](../database-migration-policy.md)를 따른다. 적용된 SQL·checksum·receipt를 수정하거나 DB 상태 검사를 우회하지 않는다.

일반 release에서 사용하는 GitHub 설정은 다음과 같다. 값은 기존 배포 환경에서 관리하며 문서나 로그에 비밀 값을 기록하지 않는다.

| 설정 | 용도 |
| --- | --- |
| `PAGES_DEPLOY_TOKEN` secret | 외부 Pages 저장소 게시 권한 |
| `VITE_API_BASE_URL`, `VITE_GOOGLE_CLIENT_ID` variables | Web build 설정 |
| `VITE_BASE_PATH`, `VITE_VISIBILITY_CONTROLS_ENABLED` variables | Web build 선택 설정. workflow 기본값은 `/`, `false` |
| `API_TARGET_PLATFORMS` variable | API 이미지 build 대상. 기본값 `linux/amd64` |

배포 계정의 `~/.config/pcu-release/`에서 `app.json`, `receipt.key`와 선택 설정 `smoke-url`을 관리한다. GitHub의 기존 SSH 및 GHCR 배포용 secrets는 새 워크플로에서 참조하지 않는다. 전환과 비상 경로 확인 후 다른 사용처가 없는 기존 전용 키와 토큰을 폐기한다.

서버는 [저장소 전용 GitHub App](../../server/pull/OWNER.md)으로 승인된 실행을 조회하고 서명한 결과를 보고한다. 이미지 build는 `GITHUB_TOKEN`으로 GHCR에 게시하고 빈 Docker 설정으로 익명 다운로드를 검증한다. Pages 검사는 대상 저장소 `pcugame/pcugame.github.io`의 활성 상태, default branch `master`, 토큰의 쓰기 권한을 확인한다. 특정 계정이나 관리자 권한을 요구하는 검사는 없다.

## 일반 release 실행

GitHub Actions에서 **Deploy Release**를 선택하고 다음과 같이 실행한다.

- Branch: `master`
- `operation`: `release`
- `final_api_image`: 비워 둔다.
- `forward_fix_acknowledgement`: 비워 둔다.

[release-inputs.sh](../../server/release-inputs.sh)는 일반 release의 수동 이미지·forward-fix 입력을 거부한다. Source는 workflow를 실행한 정확한 master SHA이며 별도 source 입력은 없다.

일반 release 순서는 preflight → backup/drain → migration → API·worker activation → complete runtime health → Web publication → final smoke이다. Source 검증·이미지 선택과 `production` environment gate를 거친 뒤 Web test·lint·build, SHA 기록과 Pages recovery capture를 준비한다. 서버는 [apply.mjs](../../server/pull/apply.mjs)가 정한 순서로 [release-orchestrate.sh](../../server/release-orchestrate.sh)를 실행한다. [Deploy Release](../../.github/workflows/release-api-cutover.yml)는 상태 서명을 확인한 뒤 웹을 게시하고 서버의 최종 검증까지 기다린다.

### 성공한 CI 재사용

`PR Checks`는 실제 checkout의 commit·Git tree와 API/Web 검사 범위를 `ci-evidence-<run>-<attempt>` artifact로 30일간 보관한다. 배포와 이미지 빌드는 같은 저장소의 성공한 `PR Checks` 실행에서 이 기록을 찾고, 배포 소스와 검증 소스의 Git tree가 정확히 같은지 확인한다. PR merge와 squash merge의 commit SHA가 달라도 전체 파일 내용이 같으면 재사용할 수 있다.

API 검증 기록이 있으면 이미지 빌드 전의 중복 `verify:api-release`와 해당 의존성 설치를 생략한다. Web 검증 기록이 있으면 배포 전 Web test·lint를 생략한다. 검사하지 않은 영역, 실패·진행 중인 실행, 만료된 artifact, 다른 소스의 결과는 재사용하지 않고 기존 검사를 수행한다. 조회 오류는 배포를 중단한다. 기존 CI 실행에 기록이 없으면 최초 한 번은 기존 검사 경로를 사용한다.

배포용 이미지·Web 산출물 생성, 불변 이미지 검증, DB 백업, 운영 health·smoke 검사는 계속 수행한다. 재사용한 CI run ID와 검사 범위는 workflow summary에 기록한다.

### 이미지 선택과 사전 검증

[resolve-release-image.mjs](../../server/resolve-release-image.mjs)는 같은 SHA의 성공한 master build에서 `verified-api-release-<SHA>` artifact를 찾는다. manifest 보관 기간은 30일이다. 사용 가능한 결과가 없으면 기존 build workflow를 호출하여 같은 소스를 빌드한다.

이미지는 `ghcr.io/pcugame/pcu-graduationproject-v2-api-public@sha256:<digest>`로 선택한다. build가 게시하는 `latest` tag는 배포 입력이 아니다. build와 서버 사전 검사에서 OCI revision label, digest와 필요한 runtime·release CLI 구성을 검증한다. API·worker·migration에는 같은 release 이미지를 사용한다. 서버는 점검 정지 전에 빈 레지스트리 인증 파일로 공개 이미지를 한 번만 가져온다. 이전 비공개 패키지는 이미 설치된 Quadlet을 대조할 때만 허용한다. 새 요청은 공개 패키지 전용 `pcu-pull-v2` 형식을 사용하므로 배포 전에 리스너도 갱신한다. 이후에는 같은 로컬 이미지의 digest와 source를 재검사한다. 배포 스크립트와 Quadlet 후보는 `${DEPLOY_DIR}/pull-state/<run_id>-<run_attempt>/controls/server/`에 두고 운영 설정과 백업은 기존 경로에 유지한다.

Web의 test·lint·build와 Pages 접근 검사를 수행한다. 서버의 `preflight`는 공개 파일 smoke 대상 준비·검증, 이미지·DB 호환성 검사와 IP 차단 상태 점검을 수행한다. 다음 `backup` 단계에서 온라인 DB snapshot·격리 복원 검증을 수행한다. 호환성 검사가 실패하면 일반 release를 계속 진행하지 않는다.

### 백업과 쓰기 중지

[release-db-snapshot.sh](../../server/release-db-snapshot.sh)는 온라인 PostgreSQL custom-format dump를 생성하고 checksum·archive 검사·격리 PostgreSQL 복원 시험 결과를 보존한다. 온라인 snapshot은 이후 쓰기를 동결하지 않으므로 다음 백업을 대체하지 않는다.

이전 Pages 소스와 실행 중인 앱의 복구 정보를 보관한 후 [deploy.sh](../../server/deploy.sh)의 `drain`으로 API·모든 worker를 중지하고 실제 중지 상태를 확인한다. PostgreSQL은 이 단계에서 유지한다. 이어 `pg_dump -Fc`로 쓰기가 중지된 DB를 추가 백업하고 SHA-256을 기록한다. 백업은 서버 `${DEPLOY_DIR}/backups`에 보관한다. DB dump에는 Garage 객체의 파일 내용이 포함되지 않는다.

### 빌드 검토 스키마 사전 검증

일반 배포 중 온라인 백업을 복원한 직후에 검토용 마이그레이션을 예행한다. 별도 `snapshot` 작업은 백업과 복원 검증만 수행한다. 운영 DB 접속 정보와 백업 볼륨은 예행 SQL을 생성하는 이미지에 전달하지 않는다. 검증한 이미지가 네트워크 없이 적용 이력만 읽어 두 마이그레이션 파일을 선택하고, 격리된 PostgreSQL의 `snapshot_restore` 데이터베이스에서만 SQL을 실행한다.

- 기존 업로드 인덱스가 보장한 활성 상태에 `AWAITING_REVIEW`를 추가한다. 새 enum 값은 기존 행에 존재할 수 없고 기존 완료 행과 원본 경로는 바꾸지 않는다. 기존 인덱스 교체와 트리거 변경은 두 번째 마이그레이션의 한 트랜잭션 안에서 실행한다.
- 두 변경이 완료되기 전에는 다른 미적용 SQL이나 미해결 실패 이력이 발견되면 중지한다. enum만 커밋된 경우 남은 확장만 예행한다. 이미 둘 다 기록된 경우 재실행하지 않는다.
- 기존 테이블마다 행 수가 유지되고, 검토 테이블이 비어 있고, 기존 파일 토큰의 검토 참조가 비어 있으며 인덱스와 트리거가 검토 상태를 처리하는지 확인한다. `build_review_rehearsal_verified` 또는 `build_review_already_applied` 결과가 없으면 API와 워커를 중단하지 않는다.
- 실패한 경우 백업 디렉터리의 `receipt.json`, `rehearsal-plan.stderr`, `build-review-rehearsal.stderr`를 서버에서 확인한다. 원래 서비스와 검증된 백업은 유지한다. 예행 결과로 운영 DB의 적용 이력을 수동 변경하지 않는다.

### Migration

`migrate` 단계는 먼저 `release-migrate status`를 실행한다. 이어 `release-recovery.mjs mark-migration`으로 `${DEPLOY_DIR}/cutover-state/recovery-${RELEASE_RUN_KEY}/migration-attempted`를 생성하고 파일·디렉터리를 fsync한 후 `release-migrate apply-contract`를 호출한다. `RELEASE_RUN_KEY`는 workflow run ID와 run attempt의 조합이다.

Release 이미지의 CLI가 기존 적용 이력·receipt를 확인하고 최신 migration까지 적용한다. 명령 이름은 `apply-contract`이지만 일반 release에서도 후속 migration 적용에 사용한다. 적용된 이력을 보존한 채 DB에 기록된 migration 경로를 재사용한다.

API 시작과 migration은 별도 작업이다. `deploy.sh up`은 schema 호환성을 검사한 뒤 runtime을 시작하며, 컨테이너의 startup 명령도 migration을 실행하지 않는다. 운영 DB에 임의의 `prisma migrate deploy`를 실행하여 release 검사를 대체하지 않는다.

### API·worker activation과 complete runtime health

`deploy.sh up`은 설치된 Quadlet 정의와 generated unit, 실행 중인 pod·PostgreSQL을 확인한다. topology 변경은 일반 release에서 거부하며, API와 6개 worker의 불변 image digest만 갱신한다. 앱 unit을 중지한 뒤 digest를 반영하고 `daemon-reload`를 요청한다. 이후 PostgreSQL readiness·schema를 검사하고 API를 시작한다. API health 확인 후 GAME·WebGL·VIDEO·IMAGE/PDF·export·project publication worker를 시작한다. 컨테이너 생성·제거·restart policy는 Quadlet/systemd가 소유한다. API port 기본값은 `127.0.0.1:4000`이며 외부 요청은 reverse proxy를 사용한다.

Activation 단계에서 API의 `/api/health` 응답에 `ok:true`가 포함되는지 최대 90초 동안 확인한 뒤 worker를 시작하고, migration 상태와 IP 차단 상태를 재검사한다. 이어 별도 `health` 단계에서 API·모든 worker container의 running 상태, systemd unit의 active 상태, 각 실행 이미지의 OCI source label·digest와 API health를 확인한다. 이 complete runtime health가 통과한 후 Web 게시를 진행한다.

### Web publication과 final smoke

Pages 대상과 쓰기 권한을 다시 검사하고, 준비한 `apps/web/dist`를 `pcugame/pcugame.github.io`의 `master`에 게시한다. `release-sha.txt`에는 같은 release source SHA를 기록하며, `404.html`은 Web post-build에서 생성한다.

게시 후 `smoke` 단계는 운영 Web의 `release-sha.txt`가 이번 source SHA인지 최대 5분 동안 확인한다. 이어 complete runtime health를 재확인하고 공개 파일의 GET·HEAD·304·Range·416 응답을 검사한다. 이 smoke는 전체 인증 사용자 경로를 검증하지 않으므로 변경 기능에 필요한 인증된 성공 응답 검증은 별도로 수행한다.

검증을 완료하면 source SHA와 image digest를 실행 로그 및 `${DEPLOY_DIR}/cutover-state/deployed-<SHA>.txt`에 기록한다. Release 완료 기록에는 workflow 실행 링크와 변경 기능 검증 결과도 남긴다.

## Pull 작업이 중단됐을 때

### 온라인 백업만 실행

먼저 [Pull 작업의 실행 기록과 장애 처리](../../server/pull/README.md#실행-기록과-장애-처리)를 확인한다. 진행 중인 배포나 미해결 요청이 없고 백업을 실행하지 않은 경우 기존 관리 PC에서 다음 명령으로 백업할 수 있다.

```sh
node server/operator-snapshot.mjs
```

[백업 명령](../../server/operator-snapshot.mjs)은 관리 PC의 GitHub CLI와 OpenSSH를 사용한다. 기본 접속 대상은 `gameserver`이며 저장소의 SSH 포트 기본값을 사용한다. 필요하면 `node server/operator-snapshot.mjs <사용자@호스트> <포트>`로 지정한다. 관리 계정에는 기존 SSH 호스트 키 등록과 `gh-deploy` 계정으로 명령을 실행할 권한이 필요하다.

GitHub `master`의 백업 스크립트와 서버에 설치된 사본의 SHA-256이 같아야 한다. 서버에서 운영 작업 잠금을 얻고 점검 정지 상태가 아님을 확인한 뒤 온라인 백업과 격리 복원을 한 번 실행한다. DB 덤프는 서버에만 보관한다. 실행 중 연결이 끊기면 백업 디렉터리의 `receipt.json`을 확인한 뒤 재실행 여부를 결정한다.

### 이미지 전달과 서비스 전환

운영자가 승인된 관리 연결을 쓸 수 있고 기존 실행이 **서비스 변경 전**에 끝났다면 `Deploy Release`의 `prepare-transfer`를 선택할 수 있다. 기존 실행에서 서비스 중지나 DB 변경을 시도했다면 먼저 [실패와 복구](#실패와-복구)를 따른다. 새 작업은 동일한 `master` 검사와 `production` 환경을 거쳐 이미지만 준비한다. 서비스와 Pages는 그대로 유지된다.

1. 성공한 실행의 SHA와 이미지 주소를 기록한다. [Skopeo](https://github.com/containers/skopeo/blob/main/docs/skopeo-copy.1.md)로 이미지 목록과 다이제스트를 보존한 뒤 [서버 공개키](../../server/release-receiver.asc)로 암호화한다. `sealed-api-<SHA>-<시도 번호>` 산출물은 하루 보관한다. 실행 번호와 시도 번호를 합친 `<run_id>-<run_attempt>`를 복구 키로 쓴다.
2. 해당 실행에서 받은 `api.oci.gpg`와 같은 SHA의 제어 파일을 운영 서버로 전달한다. [제어 파일 목록](../../server/pull/control.mjs)에 [수신 스크립트](../../server/receive-release-image.sh)를 추가한다. 별도 디렉터리에 풀고 `RELEASE_CONTROL_DIR`를 그 안의 `server` 경로로 지정한다. 배포 계정으로 승인된 실행의 `FINAL_IMAGE`, `RELEASE_SOURCE_SHA`, `DEPLOY_DIR`, `RELEASE_RUN_KEY`를 지정한다. `bash receive-release-image.sh /절대경로/api.oci.gpg`로 이미지를 가져온다. 다이제스트와 소스 SHA가 일치해야 한다. 이 단계에서는 서비스를 중지하지 않는다.
3. 같은 SHA에서 일반 배포와 동일한 설정으로 Web을 빌드하고 SHA를 기록한다. Pages 쓰기 권한 검사와 복구 지점 캡처를 마친다. 다른 배포가 없고 `master`가 그대로인지 확인한다. 파일 전달 작업 종료 후에는 GitHub 동시 실행 잠금이 해제된다. 수동 제어 전 타이머를 중지하고 같은 셸에서 `exec 9>"$DEPLOY_DIR/cutover-state/operator-release.lock"`과 `flock -n 9`로 잠금을 확보한 뒤 미해결 `pull-state/active`가 없는지 확인한다. 완료 후 잠금을 해제하고 타이머를 재개한다.
4. 서버의 배포 셸에서만 `export PULL_API_IMAGE=false`를 지정한다. `bash release-orchestrate.sh`로 `preflight`, `backup`, `migrate`, `activate`, `health`를 순서대로 한 번씩 실행한다. 실패하면 즉시 중단하고 같은 복구 경계를 적용한다. 정상 상태를 확인한 뒤에만 Pages에 해당 빌드를 게시하고 `smoke`로 완료 기록을 남긴다. 검토 활성화가 필요하면 같은 SHA에서 `enable-build-review`를 별도 실행한다.

수신용 GnuPG 키는 배포 계정만 접근하는 `cutover-state/transfer-gnupg`에 있다. 현재 키는 2028년 12월 30일 만료된다. 교체할 때는 서버의 새 전용 디렉터리에서 `gpg --quick-generate-key 'PCU release receiver' rsa3072 encr 2y`로 생성하고 공개키만 `gpg --armor --export <지문>`으로 내보낸다. 관리 연결에서 확인한 지문과 공개키가 일치하는지 검토하고 PR로 갱신한다. 수신 키나 서버 환경 파일을 저장소 또는 산출물에 넣지 않는다.

## 다중 엔진 검토 활성화

첫 배포는 `BUILD_PACKAGE_REVIEW_ENABLED`를 생략하거나 `false`로 유지한다. 일반 배포 성공 후 공개 웹 SHA와 API 상태를 확인하고 같은 `master`에서 `Deploy Release`의 `operation=enable-build-review`를 별도 실행한다. 배포 성공 기록과 현재 이미지가 일치할 때만 `common.env`의 해당 키를 변경하고 워커와 API를 순서대로 재시작한다. 실패 시 같은 이미지에서 원래 설정으로 복구를 시도한다. PostgreSQL과 파일 저장소는 변경하지 않는다.

## Quadlet 전환 전 host 검증

[Quadlet 정의와 runtime env 규약](../../server/quadlet/README.md)을 기준으로 다음 항목을 별도 검증한다. 이번 저장소 정리에서는 production의 `systemctl`·`podman` 상태를 변경하지 않는다.

- 실제 `DATABASE_URL`과 pod의 `AddHost=postgres:127.0.0.1` 연결 및 인증된 API 성공 응답
- PostgreSQL image 최초 pull·컨테이너 생성과 기존 DB volume 사용
- rootless user linger·부팅 시 자동 시작과 실제 pod/container lifecycle
- API·worker drain 중 PostgreSQL 유지, readiness·health·schema·capacity gate 연결

검증과 기존 master/PR/CI/CD 절차를 완료한 뒤 host 전환을 진행한다. Quadlet 미전환 host에서는 release가 사전 검사에서 중단되며 legacy runtime을 자동 변환하지 않는다.

## Snapshot과 forward-fix

Deploy Release의 `operation` 선택지는 `release`, `snapshot`, `forward-fix`, `enable-build-review`, `prepare-transfer`, `check-pull`이다. 모두 `master`에서 실행하며 서버 작업과 암호화된 이미지 전달 준비에는 `production` 환경을 적용한다.

| Operation | 입력과 실행 범위 |
| --- | --- |
| `check-pull` | 서버가 요청과 제어 커밋, 공개키를 확인하고 서명한 결과를 보낸다. 이미지 설치, DB 작업, 서비스 변경, 웹 게시는 없다. |
| `snapshot` | `final_api_image`와 `forward_fix_acknowledgement`를 비워 둔다. DB snapshot과 격리 복원 검증을 수행한다. Migration·runtime activation·Web 게시는 수행하지 않는다. |
| `forward-fix` | `final_api_image`에 허용된 API 저장소의 불변 `@sha256` 이미지를 지정하고 `forward_fix_acknowledgement=I_ACKNOWLEDGE_CONTRACT_FORWARD_FIX`를 입력한다. Artifact 사전 검사, smoke 대상 준비, drain·백업, schema 검사, runtime activation과 최종 runtime·공개 파일 smoke를 수행한다. |

Forward-fix는 migration 적용이나 Web build·게시를 수행하지 않는다. 현재 DB·Web과 수정 이미지의 호환성을 검토하고 기존 승인·검증 절차를 적용한다. 일반 release의 Web SHA 검증까지 수행한 것으로 해석하지 않는다.

## 실패와 복구

서버의 `pull-state/<run_id>-<run_attempt>/receipt.json`과 저널에서 마지막 단계를 확인한다. `active`가 남은 경우 [중단된 요청 판정](../../server/pull/README.md#실행-기록과-장애-처리) 전에는 다시 실행하지 않는다. 이미 수락한 run ID의 GitHub 재실행은 거부한다. 자동 복구 가능 여부는 서버의 영속 `migration-attempted` marker로 판단한다. `assert-pre-migration`은 marker의 부재를 확인하고 해당 실행의 `runtime.json` capture를 읽을 수 있어야 성공한다. Marker가 존재하거나 접근 오류로 부재를 확인할 수 없으면 복구를 허용하지 않는다.

| 복구 조건 | 현재 동작 |
| --- | --- |
| 백업·drain 또는 migration 단계 실패 | 서버에서 `assert-pre-migration` 실행. 통과한 경우에만 서명한 `recoverable` 응답을 전달 |
| Marker 부재와 runtime capture 확인 | Pages 복구·이전 제공 상태 검증 진행. 이번 실행의 게시 결과인지 비교하여 후속 작성자의 변경을 덮지 않음 |
| Pages 복구·검증 성공 | 서버가 같은 시도에서 복구 단계 성공과 다음 대기 단계를 확인한 뒤 `WEB_RECOVERY_VERIFIED=true`로 runtime 복구 요청. 서버에서 marker 부재, capture, Quadlet·환경 정의와 이미지 identity를 다시 확인한 뒤 이전 앱을 systemd로 시작 |
| Marker 존재·확인 오류 또는 capture 확인 실패 | 자동 Pages/runtime 복구 중단. DB 적용 이력·실제 schema·receipt와 로그 확인 필요 |
| Migration 시도 이후 activation·health·Web publication·final smoke 실패 | 이전 binary·Web 자동 복구 없음. DB·Web 호환성을 확인한 수정 release 또는 별도로 판단한 DB·객체 복구 필요 |

복구는 [pages-release-recovery.mjs](../../server/pages-release-recovery.mjs)와 [release-recovery.mjs](../../server/release-recovery.mjs)의 조건을 따른다. 오류가 SQL COMMIT 이후에 발생할 수 있으므로 실패 메시지만으로 DB 미변경을 단정하지 않는다. DB 복원이 필요한 경우 백업 시점 이후 쓰기와 Garage 객체·참조의 복구 범위도 함께 판단한다.

## 관련 자료

- [production release 구조 조사](../history/2026-backend-audit/production-release-audit.md): 조사 기준 구현, 정리 후보와 과거 전환 증빙
- [기존 최초 DB 전환 기록](manual-release.md): 특정 migration의 입력·예외·보존 자료
- [과거 master 통합 기록](README.md): 보존 branch와 migration checksum 예외
- [database migration policy](../database-migration-policy.md): migration 이력과 변경 검증 기준
