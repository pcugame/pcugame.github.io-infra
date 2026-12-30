# 업로드 검증 후보 비교

**먼저 실험할 범위는 DOCX·XLSX·PPTX와 ODT·ODS·ODP의 ZIP 구조 검사다.**
현재 [문서 검증기](../../apps/api/src/modules/asset-upload/material-validation.ts)는 이 여섯 형식의 파일을
앞 절반만 남겨도 모두 통과시켰다. zip.js로 각 항목을 끝까지 읽었을 때는 정상본 6개만 통과했다.
아래 결과는 후보를 고르기 위한 소규모 실험이다. 운영 서버의 문서 허용 기준은 그대로다.

## 문서 28건

Node.js 26.15.1에서 한국어 텍스트와 LibreOffice 26.8.3.1로 생성한 문서를 사용했다.
정상본 12개, 절반만 보존한 파일 10개, 마지막 512바이트를 뺀 파일 3개,
확장자를 다른 구형 Office 형식으로 바꾼 파일 3개를 같은 바이트로 비교했다.

| 대상 | 현재 결과 | 후보를 적용한 결과 |
|---|---|---|
| OOXML·ODF | 정상 6개와 절반만 남은 6개 모두 허용 | zip.js는 정상 6개를 읽고 잘린 6개를 거부 |
| DOC·XLS·PPT | 정상 3개 허용. 확장자를 바꾸거나 절반으로 줄인 6개 거부. 마지막 섹터가 없는 XLS 1개 허용 | ole2는 정상 3개를 읽고 변형 9개를 거부. cfbf는 마지막 섹터가 없어도 세 형식을 모두 식별 |
| PDF | 정상본과 앞 절반 모두 허용 | PDF.js는 정상본의 첫 페이지를 읽고 잘린 파일에서 오류 반환 |
| TXT·RTF | 두 정상본 모두 허용 | file-type은 RTF를 식별. TXT의 형식은 미확정 |

- [file-type 22.0.2](https://github.com/sindresorhus/file-type)과 [@file-type/cfbf 0.2.2](https://github.com/Borewit/file-type-cfbf)는
  형식 추정에 유용하다. 파일 끝까지 읽을 수 있는지는 따로 확인해야 한다.
  TXT·Markdown은 기존의 UTF-8·EUC-KR·BOM이 있는 UTF-16 검사도 필요하다.
- [@christophervr/ole2 0.19.0](https://github.com/ChristopherVR/ole2)의
  `parseOle2(bytes, { expect })`로 확장자별 형식을 지정했다. 현행 UTF-16 표식 검색을 대체할 후보다.
  [지원 범위](https://christophervr.github.io/ole2/limitations)와 실제 구버전 Office 문서, 암호화 문서의 처리 기준을 먼저 확인한다.
- [PDF.js 6.2.108](https://mozilla.github.io/pdf.js/api/draft/module-pdfjsLib.html)는 저장소에 이미 있는 버전을 사용했다.
  `stopAtErrors`를 켜고 첫 페이지의 `getOperatorList()`까지 실행했다. 뒤쪽 페이지 손상이나 위험한 콘텐츠는 이 검사로 판정할 수 없다.

## ZIP 10건

[게임·WebGL 검증기](../../apps/api/src/modules/archive/bounded-zip-validator.ts)의
[테스트 생성기](../../apps/api/src/__tests__/bounded-zip-validator.test.ts)로 만든 작은 ZIP을 비교했다.
[zip.js 2.31.1](https://gildas-lormeau.github.io/zip.js/api/interfaces/ZipReaderConstructorOptions.html)는
`strictness: 'strict'`, `checkOverlappingEntry`, `checkCrc32`를 켰다.
[yauzl 3.4.0](https://github.com/thejoshwolfe/yauzl)은 `lazyEntries`, `validateEntrySizes`, `strictFileNames`를 켰다.
두 후보 모두 항목 내용을 끝까지 읽었으며 별도 전시 정책은 추가하지 않았다.

| 입력 | 현재 GAME / WEBGL | zip.js | yauzl |
|---|---|---|---|
| 무압축, Deflate, 대소문자만 다른 두 이름 | 모두 허용 | 허용 | 허용 |
| CRC 불일치, 로컬 헤더 이름 불일치, 항목 범위 중첩 | 모두 거부 | 거부 | 허용 |
| 심볼릭 링크, 내부 ZIP, 항목당 시험 상한 8바이트 초과 | 모두 거부 | 허용 | 허용 |
| `Build/game.data.gz` | GAME 거부, WEBGL 허용 | 허용 | 허용 |

## 도입 전에 확인할 것

1. 문서 검증 워커에서 기존 MIME 검사에 zip.js 구조 검사를 더해 판정 차이를 기록한다.
   입력 상한 50 MiB와 별도로 항목 수, 압축 해제 후 실제 바이트 수, 실행 시간과 메모리를 제한한다.
   이 실험의 메모리 출력 방식은 작은 고정 샘플 전용이다. 실서비스에서는 출력 스트림을 읽으며 한도를 초과하면 중단한다.
2. 다른 편집기로 저장한 정상 파일, 손상 파일과 암호화 파일을 추가한다. ZIP을 읽어도 필수 문서 항목이나 XML이 깨졌을 수 있다.
   구형 Office에는 ole2를 별도로 비교한다. 도구 오류와 파일 거부를 구분하고 기존에 받은 자료를 소급해서 바꾸지 않는다.
3. 게임·WebGL에는 기존 검증기를 유지한다. 현재는 최대 10 GiB의 파일에 대해 중앙 디렉터리, 항목 수, 압축 해제량과 경로 정책을 제한한다.
   교체 시 이 범위를 스트리밍으로 검증하고 중단 시 자원 회수와 손상 입력별 판정도 비교해야 한다.

원본 일치 확인은 모든 자료에 계속 적용한다. `ATTACHMENT`는 보조 자료를 임의 형식으로 받는 용도다.
문서 판독과 악성코드 검사는 서로 다른 문제이며 이 비교에서는 악성코드 검출률을 측정하지 않았다.
