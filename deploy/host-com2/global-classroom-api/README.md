# Global Classroom API 서버 설치

화면은 Cloudflare Pages, AI 함수는 이 서버가 맡는다.

```text
브라우저 → Pages(/api/* 프록시, 서명) → 터널 → 127.0.0.1:8796 → netlify/functions 의 공통 코드
```

- 서버는 `127.0.0.1:8796`만 연다. 8788~8790은 다른 서비스가 쓴다.
- Pages가 `GC_PROXY_SECRET`으로 서명한 요청만 받는다. 서명은 시각·메서드·경로·사용자 IP·주소를 묶고 5분 뒤 만료된다. 두 서버의 시계가 5분 넘게 어긋나면 모든 요청이 403이 된다.
- 체험 횟수는 `/var/lib/global-classroom-api/trial-usage.sqlite`에 저장한다. 재시작·재설치·되돌림 뒤에도 남는다.
- 파일 전사의 60초 2회 제한은 메모리에 두므로 재시작하면 새로 센다.

## 환경변수

| 위치 | 이름 | 설명 |
| --- | --- | --- |
| Pages | `GC_API_ORIGIN` | `https://<GC_API_HOST>` (경로 없이) |
| Pages | `GC_PROXY_SECRET` | 32자 이상. 서버와 같은 값 |
| Pages | `GC_AUTH_CLIENT_PRIVATE_JWK`, `GC_AUTH_CLIENT_KID`, `GC_AUTH_STATE_KEY`, `GC_SESSION_KEY`, `GC_ADMIN_SUBS`(선택) | 로그인. 설명은 저장소 README |
| Pages 빌드 | `VITE_GOOGLE_CLIENT_ID`, `VITE_SENTRY_DSN`(선택) | 화면 빌드 때 들어간다. Google 클라이언트 ID는 공개 값이라 `scripts/build-pages.mjs`에 있다 |
| 서버 `.env` | `GC_PROXY_SECRET` | Pages와 같은 값 |
| 서버 `.env` | `GEMINI_API_KEY`, `GROQ_API_KEY` | AI 키 |
| 서버 `.env` | `GEMINI_API_KEY_ACCOUNT_1`, `GEMINI_API_KEY_ACCOUNT_2` | 선택. 전사 화면의 계정별 키 |
| 서버 `.env` | `GC_LIMITS_OPEN` | 선택. 정확히 `1`이면 앱 사용 한도 해제 |
| 서버 `.env` | `GC_FEEDBACK_SECRET` | 선택. 32자 이상이면 설정 창의 의견 보내기를 켜고 운영센터로 전달한다. 없으면 이 기능만 꺼진다 |

값은 저장소·로그·명령 출력에 남기지 않는다.

## 시험 회원(페르소나) 키

시험 회원은 전용 키로 로그인한다. 키 원문은 어디에도 남지 않고, API 서버의 SQLite 표에는 SHA-256 해시와 앞 8자만 있다. 발급 도구는 같은 DB 파일(`GC_TRIAL_DB`)만 있으면 되고, 서버는 켜지 않는다.

DB 파일 주인과 같은 사용자(서비스 사용자)로 실행한다. root 로 돌리면 파일 주인이 바뀌어 서비스가 쓰지 못할 수 있기에 도구가 거절한다.

```bash
cd /opt/padiem/global-classroom-api
sudo -u global-classroom-api env GC_TRIAL_DB=/var/lib/global-classroom-api/trial-usage.sqlite \
  node server.mjs --persona-key issue --handle test-member-1 --name "Test member" --out /tmp/test-member-1.key
sudo -u global-classroom-api env GC_TRIAL_DB=/var/lib/global-classroom-api/trial-usage.sqlite \
  node server.mjs --persona-key list
sudo -u global-classroom-api env GC_TRIAL_DB=/var/lib/global-classroom-api/trial-usage.sqlite \
  node server.mjs --persona-key revoke --id pk_...
```

- `issue` 는 키를 `--out` 파일에만 쓰고(새 파일, 0600, 이미 있으면 거절), 화면에는 id·handle·앞 8자만 낸다. 한 handle 에 살아 있는 키는 하나뿐이다.
- `revoke` 로 끊으면 다음 확인에서 그 세션은 바로 로그아웃된다. 같은 handle 로 다시 발급하면 같은 계정(subject)을 쓴다.
- 키 파일은 필요할 때만 들고, 다 쓰면 지운다.

## 처음 설치

root로, `main`을 받은 폴더에서 실행한다. 필요한 것: `/usr/local/bin/node` 22.13 이상, `npm`, `git`, `curl`, `flock`.

```bash
# 1) 빌드·설치 (서비스는 켜지 않는다)
bash deploy/host-com2/global-classroom-api/install.sh             # 미리 보기
bash deploy/host-com2/global-classroom-api/install.sh --apply

# 2) 값 넣기 (0600 유지)
nano /opt/padiem/global-classroom-api/.env

# 3) 서비스 시작과 확인
systemctl enable --now global-classroom-api.service
curl -s http://127.0.0.1:8796/healthz                              # {"ok":true}
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8796/api/transcribe-accounts   # 403

# 4) 터널: tunnel-ingress.example.yml 의 한 항목을 기존 설정에 더하고 검사한 뒤 다시 읽힌다
```

값이 빠지면 서비스가 시작되지 않는다. `journalctl -u global-classroom-api`에 이름별 준비 여부(1/0)만 남는다.

그다음 Pages 프로젝트에 `GC_API_ORIGIN`, `GC_PROXY_SECRET`을 넣고 다시 배포한다. 터널 앞의 봇 차단·접근 인증이 HTML을 돌려주면 화면에는 502 `upstream_invalid_response`로 보인다.

## 자동 설치

10분마다 `main`을 확인하고 **승인 표시가 있는 커밋만** 설치한다. 승인은 그 커밋 하나에만 유효하다.

```bash
install -m 0755 deploy/host-com2/global-classroom-api/autodeploy.sh /usr/local/sbin/global-classroom-api-autodeploy
install -m 0644 deploy/host-com2/global-classroom-api/global-classroom-api-autodeploy.{service,timer} /etc/systemd/system/
systemctl daemon-reload

# 시작점: 처음 설치한 main 커밋
install -d /var/lib/global-classroom-api-autodeploy
printf '{"installed_sha":"%s"}\n' "$(git rev-parse HEAD)" > /var/lib/global-classroom-api-autodeploy/state.json

systemctl enable --now global-classroom-api-autodeploy.timer
```

```bash
global-classroom-api-autodeploy approve <40자 SHA>
global-classroom-api-autodeploy status
journalctl -u global-classroom-api-autodeploy.service -n 50 --no-pager
```

- 순서: 잠금 → 승인 확인 → 백업(최근 5개) → 빌드·설치 → 재시작 → 확인(`/healthz` 200, 서명 없는 요청 403, 60초 관찰). 빌드하는 동안에는 이전 버전이 계속 돈다.
- 확인에 실패하면 백업으로 되돌리고 같은 커밋은 다시 시도하지 않는다. `.env`와 체험 횟수는 건드리지 않는다.
- 서버와 무관한 화면 변경은 기록만 남긴다.
- 잠금 파일 `/run/lock/padiem-com2-deploy.lock`은 이 호스트의 다른 배포와 함께 쓴다.
- `autodeploy.sh`를 고치면 `/usr/local/sbin` 사본도 다시 설치한다.
- 멈추기: `systemctl disable --now global-classroom-api-autodeploy.timer`
