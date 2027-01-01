# 포스터가 없는 작품의 임시 이미지 만들기

작품 관리에서 기존 작품을 열고 **파일 → 임시 포스터 생성 요청 내려받기**를 선택한다. 운영자와 관리자에게 저장된 포스터와 진행 중인 변경이 없을 때 보인다. 실패한 포스터 업로드가 남아 있으면 해당 업로드부터 복구한다. 요청 파일에는 형식 버전, 작품 번호, 저장된 작품명만 들어 있다. 비공개 작품명도 있으므로 요청과 결과는 운영자 전용 폴더에 둔다.

## 연구실 PC 준비

Linux x86-64, Vulkan 지원 드라이버, Python 3.13과 venv, 한글 글꼴을 사용한다. 웹·API 서버에는 설치할 것이 없다. 빈 사용자 디렉터리에서 다음 명령을 실행한다. 네트워크가 제한된 연구실에서는 접속 가능한 PC에서 같은 파일을 받아 복사하고 연구실에서 해시를 다시 확인한다.

```sh
umask 077
mkdir -p runtime inbox posters
cd runtime
curl -fL -o vulkan.zip https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1352-400a530/sd-master-400a530-bin-Linux-Ubuntu-24.04-x86_64-vulkan.zip
curl -fL -o model.safetensors https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5/resolve/451f4fe16113bff5a5d2269ed5ad43b0592e9a14/v1-5-pruned-emaonly.safetensors
sha256sum -c <<'SUMS'
62a5d3f3913ec80cda499c2d2bd52e6d2e49eff6aa021dfbb2a5aa2bb8193d61  vulkan.zip
6ce0161689b3853acaa03779ec93eafe75a02f4ced659bee03f50797806fa2fa  model.safetensors
SUMS
# 두 파일이 모두 OK일 때 진행
unzip -q vulkan.zip -d bin
chmod u+x bin/sd-cli
cd ..
python3 -m venv venv
venv/bin/python -m pip install --only-binary=:all: 'Pillow==12.2.0'
LD_LIBRARY_PATH="$PWD/runtime/bin" runtime/bin/sd-cli --list-devices
```

오프라인에서는 같은 Python·플랫폼용 Pillow wheel을 받아 PyPI 배포 SHA-256과 대조한 뒤 `venv/bin/pip install --no-index /경로/pillow-*.whl`로 설치한다. 시험에 사용한 CPython 3.13 manylinux2014 x86-64 wheel의 SHA-256은 `03f6fab9219220f041c74aeaa2939ff0062bd5c364ba9ce037197f4c6d498cd9`이다.

권장 글꼴은 Black Han Sans(SIL OFL 1.1)이다. 고정 커밋 `d50d12f162efc7bde4ce60f64b03949c56c9f317`에서 받아 `runtime`에 복사하고 해시를 확인한 뒤, `OFL.txt`를 글꼴과 함께 보관한다.

```sh
curl -fL -o runtime/BlackHanSans-Regular.ttf https://raw.githubusercontent.com/google/fonts/d50d12f162efc7bde4ce60f64b03949c56c9f317/ofl/blackhansans/BlackHanSans-Regular.ttf
curl -fL -o runtime/OFL.txt https://raw.githubusercontent.com/google/fonts/d50d12f162efc7bde4ce60f64b03949c56c9f317/ofl/blackhansans/OFL.txt
sha256sum -c <<'SUMS'
31960809284026681774a8e52dc19ebcad26cf69b0ad9d560f288296fbb52739  runtime/BlackHanSans-Regular.ttf
c324192c8b3a988bae45a9a7e4ac1258b684739003bda114e0523423440457c9  runtime/OFL.txt
SUMS
```

Black Han Sans에 없는 글자가 있으면 `--font`로 Pretendard를 지정한다. 저장소에서 `npm ci` 후 설치된 pretendard 패키지의 `dist/public/static/Pretendard-Bold.otf`와 `dist/LICENSE.txt`를 runtime에 복사한다. 글꼴 SHA-256은 `2e91915fab54df71cc9598ebf608b2bdb54c6fe3c066ac61dff0bc44fca71cc7`이다.

추론 엔진은 MIT, Pillow는 MIT-CMU, Black Han Sans와 Pretendard는 SIL OFL 1.1이다. SD 1.5 가중치는 CreativeML Open RAIL-M의 사용 조건과 재배포 고지를 따른다. 버전이 고정된 압축 파일, 모델, wheel, 글꼴과 라이선스를 함께 보관하면 오프라인에서 복구할 수 있다. [엔진 릴리스](https://github.com/leejet/stable-diffusion.cpp/releases/tag/master-1352-400a530) · [모델 카드](https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5/tree/451f4fe16113bff5a5d2269ed5ad43b0592e9a14) · [가중치 라이선스](https://huggingface.co/spaces/CompVis/stable-diffusion-license/blob/main/license.txt) · [Pillow 배포 파일](https://pypi.org/project/pillow/12.2.0/#files) · [Black Han Sans](https://github.com/google/fonts/tree/d50d12f162efc7bde4ce60f64b03949c56c9f317/ofl/blackhansans) · [글꼴 라이선스](https://github.com/orioncactus/pretendard/blob/main/LICENSE)

시험 환경은 GTX 1660 6,144 MiB, 시작 시 여유 5,732 MiB, 호스트 RAM 31 GiB였다. SD 1.5를 512×768, 18단계, 배치 1로 실행해 30~39초가 걸렸다. 약 0.26초 간격으로 관측한 GPU 전체 사용량의 최댓값은 2,458 MiB였다. Vulkan VRAM 예산은 4.5 GiB이며 다른 작업의 GPU 점유량과 드라이버에 따라 실행 시간이 달라진다. 모델·실행 파일·wheel에 약 4.2 GiB와 출력 공간이 필요하다. 같은 GPU를 사용하는 모든 요청은 같은 출력 디렉터리를 사용한다.

## 요청 처리와 교체

요청 JSON을 inbox에 넣는다. `REPO`에는 이 저장소의 절대 경로를 지정한다. GPU 목록에서 Vulkan0가 연구실 전용 GPU인지 확인한 뒤 실행한다.

```sh
LD_LIBRARY_PATH="$PWD/runtime/bin" venv/bin/python "$REPO/tools/temporary-posters/generate.py" \
  inbox/*.json --output posters --model runtime/model.safetensors \
  --sd-cli runtime/bin/sd-cli --font runtime/BlackHanSans-Regular.ttf
```

생성기는 작품별 배경을 고정된 프롬프트와 시드로 그린 뒤 이미지 안에는 작품 제목만 합성한다. ‘임시 포스터’ 같은 표시 문구는 이미지에 넣지 않는다. 작품 설명이나 학생 원본은 모델에 전달하지 않는다. 여러 요청은 한 GPU에서 차례로 처리한다. 결과를 원본 크기와 전시 카드 미리보기에서 확인한다. 작품 수정 화면을 새로 열어 학생 포스터가 도착했는지 확인한 뒤, 여전히 비어 있으면 **포스터 파일 선택 → 미리보기 → 저장**으로 반영한다. 공개 범위는 기존 작품 설정을 따르며 연구실 도구는 서버에 접속하지 않는다. 학생 포스터가 들어오면 기존 파일 교체 절차로 선택한다. 전시 카드에 키보드 포커스를 주거나 `i` 아이콘에 마우스를 올리면 “임시로 생성한 포스터입니다.”가 표시된다. 이 표시를 유지하려면 접두사를 포함한 원본 파일명 그대로 업로드해야 한다.

같은 요청을 다시 실행하면 기존 PNG를 캐시로 보존하고 다시 생성하지 않는다. GPU 부족·손상된 요청·시간 초과는 해당 요청의 실패로 표시한다. 원인을 해결한 뒤 같은 명령을 실행한다. 작품명을 수정했다면 저장 후 요청을 새로 받는다. 이미 ‘임시 포스터’ 문구가 찍힌 v1 PNG는 새 파일명으로 다시 생성해 수동으로 교체하고, 기존 파일은 삭제하지 않고 보존한다. 손상된 출력, 모델·폰트 교체 등으로 다시 만들어야 할 때는 실행 종료 후 해당 PNG를 비공개 백업 폴더로 옮기고 재실행한다. 사용을 중단하려면 생성기 실행을 끝내고 로컬 요청·결과를 보관 정책에 따라 정리한다. 이미 등록한 파일은 작품 수정 화면에서 교체한다.
