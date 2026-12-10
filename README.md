# 닮은꼴 (가제)

똑같이 생긴 NPC 인파 속에 숨은 진짜 플레이어를 찾아내는 웹 3D 3인칭 멀티플레이 게임이에요.
방을 만들면 6자리 코드가 생기고, 코드나 초대 링크로 들어와 바로 플레이해요.

- 게임 규칙·최적화 설계: [docs/GAME_SPEC.md](docs/GAME_SPEC.md)
- 규칙 수치(인원, 속도, 쿨다운 등)는 [shared/src/config.ts](shared/src/config.ts) 한 곳에서 바꿔요.

## 구조

| 폴더 | 내용 |
|---|---|
| `shared/` | 서버·클라이언트 공용: 규칙 수치, 맵, 이동·충돌, 메시지 형식 |
| `server/` | Colyseus 게임 서버: 방 코드, NPC AI, 판정. 빌드된 게임 화면도 같은 주소에서 내보내요 |
| `client/` | Three.js + Vite 웹 클라이언트 |

## 친구와 폰으로 플레이하기

Node.js 22 이상이 필요해요.

```bash
npm install
```

게임 화면을 빌드하고 게임 서버를 켜요. 게임 서버가 게임 화면까지 함께 내보내서, 주소 하나로 바로 플레이할 수 있어요.

```bash
npm start
```

- **이 PC**: http://localhost:2567
- **같은 와이파이의 폰**: `http://<PC의 IP>:2567` (PC의 IP는 `ipconfig`의 IPv4 주소). Windows 방화벽이 Node.js를 물어보면 허용해요.
- **멀리 있는 친구**: 임시 공개 주소를 여는 방법은 [docs/REMOTE_PLAY.md](docs/REMOTE_PLAY.md)를 봐요.

한 명이 방을 만들고, 다른 한 명은 6자리 코드나 초대 링크로 들어와요.

## 개발 모드로 실행

코드를 고치면서 바로 확인할 때는 터미널 두 개에서 각각 실행해요.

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

PC를 켜 두지 않아도 되게 하려면 클라우드에 올려요. 배포하기 전에 멀리 있는 친구와 임시로 해 보려면 [docs/REMOTE_PLAY.md](docs/REMOTE_PLAY.md)를 봐요.

`server/Dockerfile`은 게임 화면까지 빌드해 넣어서, 컨테이너 하나가 게임 화면과 게임 서버를 같은 주소로 내보내요. 웹소켓을 지원하는 곳이면 어디든 올릴 수 있어요. 상태 확인 경로는 `/__healthcheck`예요.

### Fly.io (예시)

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

### 게임 화면만 GitHub Pages에 올리기 (선택)

게임 서버가 게임 화면도 내보내므로 꼭 필요하지는 않아요. 화면을 따로 올리려면 아래처럼 해요.

1. 저장소 **Settings → Pages → Source**를 **GitHub Actions**로 바꿔요.
2. **Settings → Secrets and variables → Actions → Variables**에 `VITE_SERVER_URL`(게임 서버 주소, 예: `https://lookalike-server.fly.dev`)을 추가해요. 이 값이 없으면 Pages 주소로 게임 서버를 찾다가 연결에 실패해요.
3. `main`에 푸시하면 `.github/workflows/deploy-pages.yml`이 빌드해서 배포해요.

## 조작

**PC**: 마우스 시점 · WASD 이동 · Shift 달리기 · C 웅크리기 · 클릭 주먹 · E 신호탑 · F3 성능 정보

**모바일 (가로 전체화면)**: 왼쪽 화면을 누르고 끌면 그 자리에 조이스틱이 생겨 이동 · 오른쪽 화면 끌기로 시점 · 주먹 버튼(누른 채 끌면 조준) · 신호탑 버튼(가까이 가면 빛남) · 달리기·웅크리기는 눌러서 켜고 끄기. 주소에 `?perf`를 붙이면 성능 정보를 보여 줘요.

- 방 만들기·참가를 누르면 전체화면으로 바뀌고 가로로 고정돼요(Android Chrome 등).
- iPhone Safari는 브라우저 안 전체화면을 지원하지 않아요. 세로로 들고 있으면 가로로 돌리라는 안내가 나오고, 공유 → **홈 화면에 추가**로 열면 주소창 없이 전체화면으로 실행돼요.
- 개발 모드에서 폰으로 확인하려면 PC와 같은 와이파이에서 `http://<PC의 IP>:5173`을 열어요(개발 서버가 `host: true`로 떠 있어요).
- `http://`로 열면(같은 와이파이) 브라우저가 공유·클립보드를 막아서 초대 링크 버튼이 복사 창을 띄워요. 방 코드를 불러 주면 돼요.
