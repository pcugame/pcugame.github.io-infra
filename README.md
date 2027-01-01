<div align="center">

# 배재대학교 게임공학과 졸업작품 전시관

배재대학교 게임공학과 학생들이 만든 게임을 연도별로 만나고 직접 플레이할 수 있는 온라인 전시관입니다.

**[전시관 열기](https://pcugame.github.io/)** · [연도별 전시](https://pcugame.github.io/years) · [내 작품](https://pcugame.github.io/me/projects) · [기여하기](CONTRIBUTING.md) · [라이선스](LICENSE)

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-20232A?style=flat-square&logo=react&logoColor=61DAFB)
![Vite 8](https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white)
![Node.js 26](https://img.shields.io/badge/Node.js-26-287A42?style=flat-square&logo=nodedotjs&logoColor=white)
![Fastify 5](https://img.shields.io/badge/Fastify-5-202020?style=flat-square&logo=fastify&logoColor=white)
![Prisma 7](https://img.shields.io/badge/Prisma-7-2D3748?style=flat-square&logo=prisma&logoColor=white)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![Garage S3](https://img.shields.io/badge/Garage-S3-B45309?style=flat-square)

</div>

---

## 전시관 이용하기

### 게임을 찾고 있다면

[연도별 전시](https://pcugame.github.io/years)에서 졸업 연도를 고르고 전시회에 들어가세요. 작품 페이지에서 개발에 참여한 학생, 지원 플랫폼, 스크린샷과 영상을 확인할 수 있습니다. **게임 실행**에서 **게임 다운로드 (ZIP)**을 선택하면 파일을 받을 수 있습니다. **플레이해보기**가 보이면 브라우저에서 바로 시작할 수 있습니다.

현장에서 투표 행사가 열리면 안내받은 QR 코드나 링크로 접속해 마음에 드는 작품의 포스터를 선택하세요. 추첨이 있는 행사는 같은 화면에서 경품 수령 안내까지 확인할 수 있습니다.

### 졸업작품을 출품한다면

1. Google 계정으로 로그인하고 [내 작품](https://pcugame.github.io/me/projects)에서 **새 작품 제출**을 선택하세요.
2. 전시회와 참여 학생을 확인하고 작품 소개, 지원 플랫폼, 포스터, 플레이 영상, 다운로드용 게임 ZIP을 준비하세요. 브라우저에서도 플레이할 수 있다면 웹 빌드 ZIP을 추가로 올리세요.
3. 전송이 중간에 끊기면 기존 제출 화면으로 돌아가 진행 상태를 확인하세요. 이어 올리기 안내가 나오면 처음에 선택한 것과 같은 파일을 사용하세요.

**처음 제출한 작품은 비공개입니다.** 파일 검사가 끝나도 운영자가 공개하기 전까지는 전시 목록에 나오지 않습니다. 직접 수정할 수 있는 기간이 지났다면 내 작품에서 변경을 요청하세요.

> Mac Safari에서 Google 계정을 선택한 뒤 로그인 화면으로 돌아온다면 다른 브라우저로 시도해 보세요. [로그인 문제의 확인 사항과 진행 상황](https://github.com/pcugame/pcugame.github.io-infra/issues/101)을 참고하세요.

### 전시를 운영한다면

전시회를 만들고 제출을 열어 주세요. 작품마다 포스터가 표시되는지, 영상이 재생되는지, 게임 파일 검사가 끝났는지 확인한 뒤 공개할 수 있습니다. 현장 행사를 준비할 때는 투표와 추첨을 전시회에 연결하고 관람객에게 공유할 QR 코드를 확인하세요.

[연구실에서 임시 포스터 만들기](docs/operations/temporary-posters.md) · [작품 공개 요건](docs/operations/project-publication.md) · [웹 빌드 검토](docs/architecture/upload-validation.md#다중-엔진-빌드-검사) · [외부 서버 연결 승인](docs/unity-webgl/003-approved-connections.md) · [투표·추첨 운영](docs/operations/exhibition-voting.md)

## 개발과 운영에 필요한 문서

| 하려는 일 | 읽어 볼 문서 |
| --- | --- |
| 처음 코드를 수정하기 | [기여 시 지킬 원칙](AGENTS.md) · [시스템 구조](docs/architecture/README.md) · [설계 결정 기록](docs/adr/README.md) |
| 업로드가 멈춘 원인을 찾고 복구하기 | [업로드 운영 가이드](docs/upload-lifecycle-runbook.md) · [파일 검사 기준](docs/architecture/upload-validation.md) |
| 다음 전시 운영자에게 인계하기 | [운영 문서 모음](docs/operations/README.md) · [교원 계정과 관리자 지정](docs/operations/faculty-accounts.md) |
| 서비스를 업데이트하거나 복구하기 | [배포와 복구 절차](docs/operations/deployment.md) · [데이터베이스 변경 원칙](docs/database-migration-policy.md) |

이전 README에 있던 [개발 환경별 설정과 명령](https://github.com/pcugame/pcugame.github.io-infra/blob/31cd515c41eb7be785dce0bca84055d997b11d4d/README.md#개발-환경-구성)과 [외부 연결 검증 기록](https://github.com/pcugame/pcugame.github.io-infra/pull/114)도 참고할 수 있습니다.
