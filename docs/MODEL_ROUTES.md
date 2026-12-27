# Global Classroom — AI 모델·라우팅 기준 (canonical)

> **기준 시점:** 2026-10-08 · GitHub `main` `299c8e7830f6e4aa0c5202ca5591f240487c5c38` 소스에서 독립 확인.
> **제품 저장소:** `skerishKang/global-classroom`. 이 문서가 모델 설명의 기준이며 **실제 실행 사실은 최신 코드와 Production 응답으로 재확인**한다.
> **중요:** *현재 구현(AS-IS)*과 *개선 목표(TO-BE)*를 섞어 쓰지 않는다. 문서를 고쳤다는 이유로 Production 모델이 변경되었다고 보고하지 않는다.

## 1. 최종 텍스트 번역과 추천 답변: 승인된 5개 모델

두 엔드포인트의 **현재 실제 폴백 순서**는 다음과 같다.

| 순서 | 공급자 | 정확한 모델 ID | 용도 |
| ---: | --- | --- | --- |
| 1 | Groq | `openai/gpt-oss-20b` | 우선 모델 |
| 2 | Groq | `openai/gpt-oss-120b` | 1차 대체 |
| 3 | Groq | `qwen/qwen3.8-27b` | 2차 대체 |
| 4 | Google | `gemini-3.5-flash-lite` | Groq 소진 시 1차 대체 |
| 5 | Google | `gemini-3.1-flash-lite` | 최종 대체 |

- 사용자가 고른 모델을 먼저 쓰고, 실패하면 정해진 순서로 넘어간다. 고르지 않으면 정해진 순서 그대로.
- **소스 권한:** `netlify/functions/translate.ts`, `netlify/functions/interview-answer.ts`.
- **변경 이력 (owner 지시, 2026-10-12):** `gemma-4-26b-a4b-it`와 `gemma-4-31b-it`를 이 풀에서 제거했다. 변경은 작업 브랜치 `fix/translate-fallback-pool`(base `30903bb`)의 소스이며, **main 병합·Production 배포 전까지 Production의 실제 라우트는 위 5개가 아니라 이전 7개**다.
- **서로 다른 호출:** `/api/translate`는 확정 번역과 답변 번역을 담당하며, `/api/interview-answer`는 추천 답변/맥락별 의견을 생성한다. 두 경로는 모델 목록이 같지만 별도 API 요청이고 할당량·지연도 개별적으로 발생할 수 있다.
- **답변 언어:** 확정 전사의 원문/source 언어로 2문장 안팎의 짧은 구어체 답변을 생성하고, 선택한 번역 대상 언어로 **자동 번역**한다. 답변은 기본 접힘이며 직접 입력·음성·이미지 입력이 동일한 답변 경로를 사용한다.
- 5개 등록은 **5개 모두 실시간으로 호출 가능한 상태라는 보증이 아니다**. 할당량, 404, 429, 지연은 각 시점의 제공자 응답과 실제 Production 계측으로 판단한다.

## 2. 실시간 음성/이미지/히스토리: 기능별 별도 모델

| 기능 | 소스/실제 우선 모델 | 비고 |
| --- | --- | --- |
| Interview authoritative 음성 전사 | `gemini-3.5-transcribe-live` | `hooks/useInterviewLive.ts`; fallback Browser SpeechRecognition / Groq Whisper |
| Interview 실시간 번역 미리보기 | `gemini-3.5-live-translate-preview` | `hooks/useInterviewLive.ts`; **최종 번역과 다른 경로** |
| 이미지/화면/카메라 읽기 | `gemini-3.5-flash-lite` → `gemma-4-31b-it` → `gemma-4-26b-a4b-it` | `netlify/functions/vision.ts`; Google 실패 시 기존 Groq `qwen/qwen3.8-27b` 최후 대체 |
| 저장된 대화 자동 제목·요약 | `gemma-4-31b-it` → `gemma-4-26b-a4b-it` → `gemini-2.5-flash-lite` | `netlify/functions/session-metadata.ts`; 마지막에 Groq `openai/gpt-oss-20b` → `openai/gpt-oss-120b` 대체 |
| 기존 수동 대화 요약 | `gemma-4-31b-it` → `gemma-4-26b-a4b-it` → `gemini-2.5-flash-lite` | `netlify/functions/summarize.ts`; 이후 기존 Groq 대체 |
| Classroom TTS | `gemini-2.5-flash-preview-tts` | `netlify/functions/tts.ts`; 이 기능의 모델을 새 번역 모델과 혼동하지 않는다 |
| Classroom 기타 기본 모델 상수 | `constants.ts`에 일부 `gemini-2.5-*` 설정이 존재 | **번역·답변의 7개 런타임 폴백을 의미하지 않음** |

각 경로의 모델/정책은 동일하지 않다. **위 5개 모델은 최종 텍스트 번역·답변의 라우트**이며, Live, Vision, TTS, 히스토리의 모델까지 그 5개로 일괄 교체하는 지시가 아니다.

## 3. 언어 자동 감지: 승인 카탈로그의 저지연 부분집합

[#85](https://github.com/skerishKang/global-classroom/issues/85)에서 `netlify/functions/detect-language.ts`의 레거시 감지 전용 라우트를 폐기하고, 승인된 카탈로그의 **저지연 부분집합**으로 교체했다.

```text
/api/detect-language (구현된 후보 순서):
  Gemini 3.5 Flash-Lite   (gemini-3.5-flash-lite)
  → Gemini 3.1 Flash-Lite (gemini-3.1-flash-lite)
```

- **폐기된 라우트:** `gemini-2.5-flash-lite`, `gemini-2.0-flash`, `llama-3.3-70b-versatile`, `llama-3.1-8b-instant`. 이들은 승인 카탈로그가 아니었고, 70B는 Production에서 **404 model_not_found**를 반환했다.
- **실패 처리 수정:** 429만 다음 후보로 진행하고 나머지 오류에서는 멈추던 `break`를 제거했다. 이제 **404 / 429 / 5xx / timeout / 사용 불가 응답이 모두 다음 후보로 폴백**한다.
- **잘못된 `en` 성공 제거:** 지원하지 않는 코드, 깨진 JSON, confidence 누락은 **모델 실패**로 처리한다. 이전 구현은 이런 응답도 `code: "en"` 200으로 반환해 잘못된 언어를 성공처럼 보고했다.
- **지연 상한:** 후보별 Google 클라이언트 timeout 10초(기존 #36 기준의 최소값) + 총 예산 18초. 후보가 둘이라 최악값은 약 20초로, #84에서 관측된 504 임계 아래에 머문다.
- Live 전사의 언어 메타데이터와 Browser SpeechRecognition/Groq Whisper fallback의 `/api/detect-language` 호출은 계속 구별한다.
- 감지 전용 텍스트 휴리스틱 경로는 이번 범위에 넣지 않았다(#85에서 선택 사항).
- **반영 상태:** 이 문서와 소스는 #85 PR로 함께 병합된다. Production은 **main 병합 → Netlify 자동 배포** 시점부터 위 두 후보를 사용하며, 그 전까지는 폐기된 4개 라우트가 그대로 동작한다.

## 4. 장애·우선순위 및 검증 게이트

- [#84](https://github.com/skerishKang/global-classroom/issues/84): 최종 번역/답변에서 **30.64초 HTTP 504**, 다른 기술 질문에서 **20.43초 GPT-OSS 120B 성공**이 관측됨. 429·5xx·모델 응답 지연 중 어떤 경로가 병목인지 계측하고 **모델별/전체 요청 시간 상한, 제한된 재시도, 합리적인 fallback**을 검증해야 한다.
- [#85](https://github.com/skerishKang/global-classroom/issues/85): **언어 자동 감지 404/500 및 레거시 모델** 현대화. #84와 증상은 관련 있지만 서로 다른 엔드포인트다.
- 저장된 대화의 백그라운드 제목·요약도 동일 Google/Groq 할당량을 쓴다. 실시간 인터뷰의 지연에 영향이 있는지는 **측정 전 추정**이며, 실제 영향 검증 및 필요한 스케줄링은 #84 범위에 둔다.
- **변경 보류:** 문서·이슈를 먼저 정합화한다. 런타임 소스의 모델 교체/재정렬, 제공자 계정 변경, PR merge·Production 배포는 별도 구현·검증 없이 선언하지 않는다.
- **실행 전후 검증:** `main` fresh-read → 모델 ID/폴백 순서 소스 확인 → 성공·404·429·5xx·timeout unit → 정확한 head CI 및 desktop/mobile E2E → Netlify `commit_ref`가 merge SHA와 일치하는지 검증 → 실제 API 응답 시간/모델명 확인.
