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

## 배포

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

마우스 시점 · WASD 이동 · Shift 달리기 · C 웅크리기 · 클릭 주먹 · E 신호탑 · F3 성능 정보
