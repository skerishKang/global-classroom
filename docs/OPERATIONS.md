# Global Classroom 운영 권한

이 문서는 `skerishKang/global-classroom`의 제품 개발·이슈·배포 운영 기준입니다.

## Source of truth

```text
PRODUCT = Global Classroom / AI Interview Interpreter
CANONICAL_SOURCE_REPOSITORY = skerishKang/global-classroom
PRODUCT_ISSUE_TRACKER = skerishKang/global-classroom/issues
PRODUCTION_HOST = Cloudflare Pages (https://classroom.padiem.net) + API server
CURRENT_SOURCE_MIGRATION = NO
CURRENT_BI_NUMBER_ASSIGNMENT = NO
```

Global Classroom의 코드, UI/UX, Interview runtime, 서버 함수(`netlify/functions/`), 제품별 테스트와 제품별 운영 이슈는 이 저장소가 권한을 가집니다.

`skerishKang/ai-revenue-lab`에는 Global Classroom 제품 이슈를 중복 생성하지 않습니다. Padiem 공용 플랫폼과 연결되는 작업은 해당 중앙 이슈를 cross-reference할 수 있지만, Global Classroom 제품 구현 이슈의 원본은 이 저장소에 둡니다.

## 현재 이슈 상태

```text
ACTIVE_PRODUCT_ISSUES=#84,#85
OPEN_DEFERRED_ISSUE=#20
```

- #20 — **DEFERRED / FUTURE**. Google Drive·Docs·Classroom 연동은 로그인과 별개로 유지합니다.
- #21~#24 — Interview 초기 UX/runtime tracker와 child issues 완료.
- #53 — final voice translation guarantee 완료.
- #58/#59 — normal voice resilience와 Interview empty-state visual 완료.
- #62/#70/#78/#80 — Interview 답변 생성, source 언어 답변 + 자동 번역, 직접 입력/의미 있는 설명 지원, 짧은 구어체 답변 완료.
- #63 — 새 utterance의 opposite translation 자동 선택 완료.
- #72/#74 — 답변 기본 접힘, 스마트 자동 스크롤 완료.
- #76 — 저장된 대화 자동 제목·요약 완료.
- #82 — 이미지 업로드·붙여넣기·화면 캡처·카메라 이미지의 Interview 연결 완료.
- #66 — 완료. Drive/Docs/Classroom export의 blocking alert를 actionable result surface로 교체하고 Drive/Docs destination link를 명확히 노출.
- #84 — **OPEN/P1**, Production 최종 번역 504/모델 대체 지연 및 한도/시간 제한 검증.
- #85 — **OPEN/P1**, `/api/detect-language` 구형 모델/404·500 오류 및 잘못된 fallback 수정 필요.

새 제품 작업은 stale tracker 순서가 아니라 **현재 Production 증거, 사용자 문제 또는 owner의 명시적 제품 요구**에서 focused issue를 새로 만든 뒤 진행합니다. 완료된 이슈를 진행 중인 roadmap처럼 재사용하지 않습니다.

## AI 모델/폴백 authority

[**MODEL_ROUTES.md**](MODEL_ROUTES.md)가 현재 활성 기능별 모델 이름·순서, 출처 소스 파일, 구형 언어 감지 모델의 분리 및 향후 변경 기준을 소유합니다.

- 최종 번역 및 추천 답변은 **동일한 승인된 7개 모델 순서**(GPT-OSS 20B → GPT-OSS 120B → Qwen 3.8 27B → Gemma 4 26B A4B → Gemma 4 31B → Gemini 3.5 Flash-Lite → Gemini 3.1 Flash-Lite)를 사용합니다.
- 음성 Live/이미지 인식/TTS/히스토리 요약은 **각 기능의 별도 라우트**입니다. 구형 언어 감지에 등록된 Llama 70B/8B나 Gemini 2.0을 7개 최종 번역 모델 구성으로 잘못 설명하지 않습니다.
- **CURRENT**: `/api/detect-language`는 아직 레거시 모델과 404 처리 결함이 남아 있고, `/api/translate`도 504 지연이 확인됐습니다. **TARGET**: #85는 감지 경로 현대화, #84는 시간제한·모델 대체 안정성 복구입니다.
- 모델 설정 변경은 이 문서를 먼저 정합화하고, 런타임 코드는 **별도 focused Issue/PR + exact-head E2E + exact-main Production 검증** 후 반영합니다. **문서나 이슈의 모델 나열을 Production 변경으로 오인하지 않습니다.**

## Padiem shared-platform boundary

로그인은 PADIEM 인증을 쓰며 Google 계정은 로그인한 회원이 Drive·Docs·Classroom에 연결할 때만 사용합니다.

### 실시간 강의 공유 설치 순서

**API 서버를 먼저 설치해야 함**. 기존 서버를 교체하기 전 새 `server.mjs`의 `--preflight`와 설정 점검을 실행하고, 교체 후 `/healthz`와 일반 API를 확인합니다. 그다음 화면과 Pages 함수를 함께 올립니다. 이전 서버만으로는 새 공유방을 열 수 없습니다. 되돌릴 때는 화면과 함수를 먼저 되돌립니다.

- 브라우저는 같은 출처의 `GET /api/live-room`으로 연결합니다. 중간 통로는 웹소켓 업그레이드와 101 응답을 그대로 통과시켜야 합니다. 기존 `GC_API_ORIGIN`과 `GC_PROXY_SECRET`을 사용하며 일반 API 요청과 서명을 섞지 않습니다. 쿠키나 서명 머리글, 방의 내용은 로그에 남기지 않습니다.
- 단일 API 프로세스 메모리에서만 운영합니다. 여러 프로세스에 연결을 나누면 같은 번호로도 서로 만나지 못합니다. 연결 확인은 약 25초마다 하므로 중간 통로의 유휴 제한에 여유를 둡니다. 참가자 100명(방장 포함), 문장당 2,000자이며 최근 200개만 재연결에 사용합니다.
- 연결만 끊긴 방장은 10분 이내에 돌아올 수 있습니다. 서버를 재시작하면 대화와 발언 승인은 복구되지 않습니다. 같은 계정과 유효한 방장 증표(12시간)가 있는 열린 탭이 같은 번호로 방을 다시 만듭니다. 복구 직후 마이크는 제한되며 학생은 자동 재입장합니다. 새로고침하거나 탭을 닫으면 증표가 사라집니다.
- 수업 전 회원 두 명과 손님 한 명으로 번호 발급·입장, 양방향 문장, 손들기와 승인, 종료를 확인합니다. 영상은 브라우저끼리 연결하므로 네트워크에서 영상이 막혀도 자막은 별도로 확인합니다.

구체적인 cross-product 로그인, 반복 OAuth, entitlement 또는 유지비 문제가 실제로 발생하면 #20을 fresh-read하고 그 시점의 Padiem 공용 기능을 다시 검증한 뒤 가장 작은 연계 범위를 결정합니다.

다음은 계속 금지합니다.

```text
SECOND_PADIEM_IDENTITY_AUTHORITY=NO
SECOND_GOOGLE_CONNECTOR_AUTHORITY=NO
DIRECT_B62_COOKIE_REUSE_AS_PRODUCT_AUTHORITY=NO
RAW_GOOGLE_TOKEN_IN_BROWSER_AS_SHARED_AUTHORITY=NO
SOURCE_COPY_INTO_AI_REVENUE_LAB=NO
DUPLICATE_PRODUCT_ISSUES_IN_AI_REVENUE_LAB=NO
```

Padiem Chat/Claw의 공용 계정·connector 구현과 Global Classroom 제품 코드는 서로 다른 source authority를 유지합니다.

## Google Workspace

현재 제품의 기존 Google OAuth 및 Drive/Docs/Classroom integration은 동작 중인 제품 기능이며 그대로 유지합니다. Padiem shared Google connector로의 전환은 현재 목표나 일정이 아니라 #20에 보류된 미래 선택지입니다.

향후 실제 전환 필요가 생길 경우 원칙:

- Padiem account identity와 Google Workspace grant를 구분합니다.
- Drive/Docs/Classroom 권한은 connector capability입니다.
- shared connector가 준비되기 전까지 기존 기능을 임의 제거하지 않습니다.
- 새 Global Classroom 전용 공용-token authority를 추가하지 않습니다.
- Production cutover는 별도 이슈와 E2E 증거를 요구합니다.

## 사용 한도 임시 해제 스위치

서버 환경변수 `GC_LIMITS_OPEN`이 정확히 `1`일 때만 서버 사용 한도를 건너뜁니다(버스트·분당 한도와 공용 체험 기기·세션 누적). 값이 없거나 다른 값이면 지금 동작이 그대로 유지됩니다. 스위치가 켜진 인스턴스에서는 `limits_open` 로그가 처음 한 번만 남습니다. 입력 크기 한도와 허용 모델 목록은 입력 검사이므로 스위치와 무관합니다. 파일 전사(`/api/transcribe-file`)의 플랫폼 선언 한도는 서버 코드 밖에서 걸리므로 이 스위치로 풀리지 않습니다.

끄는 법: 환경변수를 지우고 다시 배포합니다.

## Git / PR 운영

제품 변경은 기본적으로:

```text
fresh main
 -> focused branch
 -> implementation
 -> diff check
 -> lint/type check
 -> production build
 -> focused E2E/regression
 -> PR
 -> exact-head review
 -> merge
 -> Pages exact-commit verification
 -> production smoke
```

으로 진행합니다.

새 head에서는 이전 PASS를 자동 carry-over하지 않습니다.

원격 게이트는 `.github/workflows/ci.yml`이 담당합니다(실행 조건·항목·시간·실패 확인 위치는 [`docs/CI.md`](CI.md)). 자동 검사가 실패하면 병합하지 않습니다.

## Production / Cloudflare Pages

화면은 배포용 PC에 로그인된 Wrangler로 올립니다. 저장소에는 배포 토큰이나 배포 워크플로가 없고, 병합만으로는 배포되지 않습니다. 옛 Netlify 주소는 새 주소로 넘기는 규칙만 남아 있습니다.

```text
PR 병합
 -> (API 서버가 바뀌었으면) 병합 커밋 승인 -> API 서버 설치 확인
 -> node scripts/deploy-pages.mjs --commit <병합 SHA> --target main
 -> 확인
```

### 배포 스크립트

```bash
node scripts/deploy-pages.mjs --commit <SHA> --target main                # 운영
node scripts/deploy-pages.mjs --commit <SHA> --target auth-preview        # 미리보기
node scripts/deploy-pages.mjs --commit <SHA> --target main --after-com2   # API 서버 설치를 확인한 뒤
```

처음 한 번, Pages 프로젝트가 있는 계정의 ID를 저장소 밖에 둡니다: 환경변수 `GC_PAGES_ACCOUNT_ID` 또는 파일 `~/.global-classroom/pages-account-id`.

임시 폴더에 커밋을 새로 받아 빌드하고, 올린 뒤 각 주소에서 새 판인지와 `/auth/me`(401 JSON), 없는 `/api` 경로(404 JSON)를 확인합니다. 끝나면 새 배포 id와 이전 배포 id를 출력합니다.

다음 경우에는 배포하지 않고 멈춥니다.

- 커밋이 `origin/main`에 없음. 미리보기도 `main`의 커밋만 올리며 `auth-preview` 브랜치는 쓰지 않습니다.
- 작업 폴더에 커밋하지 않은 변경이 있음
- Wrangler 계정이 Pages 프로젝트의 계정이 아님
- 지금 운영에 배포된 커밋과 비교해 API 서버 빌드에 들어가는 파일이나 패키지가 바뀌었는데 `--after-com2`가 없음. API 서버를 먼저 설치합니다(`deploy/host-com2/global-classroom-api/README.md`).

### 되돌리기

Cloudflare Pages의 배포 목록에서 이전 배포 id로 되돌리거나, 이전 커밋을 스크립트로 다시 올립니다. 원인 커밋을 되돌리는 PR도 함께 올립니다.

Production 완료 보고에는 최소한 다음을 확인합니다.

- merged main SHA
- 스크립트의 주소별 확인 결과
- Pages 운영 배포 id와 source commit
- 핵심 UI/API smoke

업로드 성공만 보고 배포 성공으로 판단하지 않고 exact commit을 확인합니다.

## Secrets / credentials

다음을 GitHub issue, PR, source, terminal report에 출력하지 않습니다.

- API secret
- OAuth client secret
- refresh/access token
- password
- service credential
- private user/company identifiers

공개 가능한 식별자와 비밀값을 구분합니다.

## Repository migration

현재 owner 결정은 **저장소 유지**입니다.

Global Classroom이 거의 완성 단계이므로 지금 `ai-revenue-lab/apps/**`로 source migration하지 않습니다.

향후 migration이 필요할 경우에만 별도 이슈에서 다음을 먼저 결정합니다.

- canonical source revision
- Git history preservation
- CI/build path
- Pages·API 서버 배포 전환
- auth/connector boundary
- old repository role
- rollback

그 전까지:

```text
CANONICAL_SOURCE = skerishKang/global-classroom
AI_REVENUE_LAB_INTERNAL_COPY = NO
```

## BI / Portfolio

현재 Global Classroom은 AI Revenue Lab의 numbered Business로 확정하지 않았습니다.

향후 번호를 부여하더라도 번호는 portfolio identity일 뿐 source migration을 자동 의미하지 않습니다. 별도 저장소를 canonical source로 유지한 채 번호만 부여할 수도 있습니다.

Business 번호 부여는 AI Revenue Lab의 정식 registry 절차를 따릅니다.
