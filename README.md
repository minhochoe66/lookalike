# 닮은꼴 (가제)

똑같이 생긴 NPC 인파 속에 숨은 진짜 플레이어를 찾아내는 웹 3D 3인칭 멀티플레이 게임이에요.
방을 만들면 6자리 코드가 생기고, 코드나 초대 링크로 들어와 바로 플레이해요.

- 게임 규칙·최적화 설계: [docs/GAME_SPEC.md](docs/GAME_SPEC.md)
- 규칙 수치(인원, 속도, 쿨다운 등)는 [shared/src/config.ts](shared/src/config.ts) 한 곳에서 바꿔요.

## 구조

| 폴더 | 내용 |
|---|---|
| `shared/` | 서버·클라이언트 공용: 규칙 수치, 맵, 이동·충돌, 메시지 형식 |
| `server/` | Colyseus 게임 서버: 방 코드, NPC AI, 판정 |
| `client/` | Three.js + Vite 웹 클라이언트 |

## 로컬에서 실행

Node.js 22 이상이 필요해요.

```bash
npm install
```

터미널 두 개에서 각각 실행해요.

```bash
npm run dev:server
```

```bash
npm run dev:client
```

브라우저에서 http://localhost:5173 을 열어요. 혼자 테스트하려면 창을 두 개 열거나, 서버를 `MIN_PLAYERS=1`로 띄우면 혼자서도 시작할 수 있어요.

```bash
MIN_PLAYERS=1 npm run dev:server
```

### 테스트

서버를 켠 상태에서 봇 2명으로 한 판을 돌려 주요 규칙을 확인해요.

```bash
npm run smoke -w server
```

서버와 클라이언트를 켠 상태에서, 설치된 크롬으로 폰 세 대(Android·iPhone·PC)를 흉내 내 방 만들기 → 코드로 참가 → 터치 조작 → 결과까지 확인해요. 스크린샷은 `client/e2e/shots/`에 남아요.

```bash
npm run e2e:mobile -w client
```

## 배포

배포하기 전에 멀리 있는 친구와 임시로 해 보려면 [docs/REMOTE_PLAY.md](docs/REMOTE_PLAY.md)를 봐요.

### 클라이언트 → GitHub Pages
1. 저장소 **Settings → Pages → Source**를 **GitHub Actions**로 바꿔요.
2. **Settings → Secrets and variables → Actions → Variables**에 `VITE_SERVER_URL`(게임 서버 주소, 예: `https://lookalike-server.fly.dev`)을 추가해요.
3. `main`에 푸시하면 `.github/workflows/deploy-pages.yml`이 빌드해서 배포해요.

### 게임 서버 → Fly.io (예시)
GitHub Pages는 정적 파일만 올릴 수 있어서 게임 서버는 따로 띄워야 해요.

```bash
cp server/fly.toml.example fly.toml
```

```bash
fly launch --no-deploy --copy-config
```

```bash
fly deploy
```

`server/Dockerfile`과 `fly.toml.example`은 아직 실제 배포로 검증하지 않은 초안이에요.

## 조작

**PC**: 마우스 시점 · WASD 이동 · Shift 달리기 · C 웅크리기 · 클릭 주먹 · E 신호탑 · F3 성능 정보

**모바일 (가로 전체화면)**: 왼쪽 화면을 누르고 끌면 그 자리에 조이스틱이 생겨 이동 · 오른쪽 화면 끌기로 시점 · 주먹 버튼(누른 채 끌면 조준) · 신호탑 버튼(가까이 가면 빛남) · 달리기·웅크리기는 눌러서 켜고 끄기. 주소에 `?perf`를 붙이면 성능 정보를 보여 줘요.

- 방 만들기·참가를 누르면 전체화면으로 바뀌고 가로로 고정돼요(Android Chrome 등).
- iPhone Safari는 브라우저 안 전체화면을 지원하지 않아요. 세로로 들고 있으면 가로로 돌리라는 안내가 나오고, 공유 → **홈 화면에 추가**로 열면 주소창 없이 전체화면으로 실행돼요.
- 휴대폰으로 로컬 서버에 붙으려면 PC와 같은 와이파이에서 `http://<PC의 IP>:5173`을 열어요(개발 서버가 `host: true`로 떠 있어요).
