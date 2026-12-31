# 배재대학교 게임공학과 졸업작품 전시관에 기여하기

**불편했던 점을 알려 주는 것도 기여입니다.** 화면에서 길을 잃었던 순간, 이해하기 어려운 제출 안내, 특정 브라우저에서만 생기는 문제를 알려 주세요.

- **문제 신고** · [이미 접수된 이슈](https://github.com/pcugame/pcugame.github.io-infra/issues)를 찾아보고, 같은 사례가 없으면 [버그 신고 양식](https://github.com/pcugame/pcugame.github.io-infra/issues/new?template=bug-report.yml)을 작성해 주세요. 어떤 화면에서 무엇을 눌렀는지, 기대한 결과와 실제 결과, 기기와 브라우저를 적어 주시면 재현에 도움이 됩니다.
- **개선 제안** · [새 이슈](https://github.com/pcugame/pcugame.github.io-infra/issues/new)에서 누구에게 어떤 어려움이 있는지 설명해 주세요. 예를 들어 “업로드가 끝났는데 내 작품이 전시 목록에 보이지 않는 이유를 알고 싶어요”처럼 적어도 좋습니다.
- **문서·코드 수정** · 이 저장소를 포크하고 `master`에서 작업 브랜치를 만드세요. 한 가지 문제에 집중해 수정한 뒤 [풀 리퀘스트](https://github.com/pcugame/pcugame.github.io-infra/compare)를 보내 주세요. 바뀐 동작과 확인 방법을 적고, 화면 변경이라면 변경 전후 사진을 첨부해 주세요.

공개 이슈와 풀 리퀘스트에는 학생 개인정보, 미공개 작품 원본, 로그인 정보나 임시 다운로드 링크를 올리지 마세요. 화면을 캡처할 때도 이 정보는 가려 주세요.

## 예시 작품으로 화면 확인하기

Node.js `26.12.1`과 npm을 설치하고 저장소를 내려받은 뒤, 저장소 최상위 폴더에서 실행하세요.

```sh
npm ci
npm run dev:mock --workspace=apps/web
```

터미널에 표시된 주소를 열고 화면 하단의 **Mock 개발 패널**에서 역할을 바꿔 보세요. Google 로그인이나 별도 데이터베이스 없이 예시 작품으로 작업할 수 있습니다. 처음에는 같은 작품을 **소유 학생**과 **다른 학생**으로 각각 열어 수정 버튼이 어떻게 달라지는지 확인해 보세요.

화면을 수정했다면 `npm test --workspace=apps/web`으로 관련 동작을 확인할 수 있습니다. 실제 업로드까지 확인하려면 Docker와 Docker Compose v2를 준비하고 위 개발 서버를 종료한 뒤 `npm run testenv:up`을 실행하세요. [로컬 전시관](http://localhost:5173)에서 확인을 마치면 `npm run testenv:down`으로 데이터를 유지한 채 종료할 수 있습니다.

## API 개발 준비

저장소 최상위에서 아래 두 명령을 실행하면 DB 연결 없이 Prisma 스키마를 검사하고 클라이언트를 생성할 수 있습니다.

```sh
npm exec --workspace=apps/api -- prisma validate
npm run db:generate --workspace=apps/api
```

로컬 DB에 연결할 때는 `apps/api/.env`에 개발용 `DATABASE_URL`과 필요한 설정을 넣으세요. 마이그레이션처럼 실제 DB를 사용하는 명령에는 연결 설정이 필요합니다. `npm run dev --workspace=apps/api`는 공유 계약과 Prisma Client를 준비한 뒤 이 파일을 읽어 API를 시작합니다. 계정 정보와 연결 문자열은 커밋하지 마세요.

[기여 시 지킬 원칙](AGENTS.md) · [전시관 소개로 돌아가기](README.md)
