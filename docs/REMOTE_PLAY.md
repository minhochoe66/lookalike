# 멀리 있는 친구와 임시로 플레이하기 (진행 중 메모)

정식 배포(README의 GitHub Pages + 게임 서버) 전에, 내 PC에서 돌리는 게임을 임시 공개 주소로 열어 친구와 해 보는 방법이에요.

> **상태 (2026-12-10)**: 아직 끝까지 확인하지 못했어요. 처음 시도한 데스크톱의 네트워크가 Cloudflare 터널 포트(7844, UDP·TCP 모두)를 막아서 연결되지 않았어요. 다른 네트워크(노트북 등)에서 다시 시도할 예정이에요.

## 방법 A: Cloudflare 임시 터널 (계정 필요 없음)

[cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)를 설치해요. Windows는 `winget install --id Cloudflare.cloudflared`로 설치할 수 있어요.

주소가 두 개 필요해요. 게임 서버용 주소 하나, 게임 화면용 주소 하나예요. 아래 4개를 각각 다른 터미널에서 순서대로 실행해요.

1. 게임 서버를 켜요.
   ```bash
   npm start -w server
   ```
2. 게임 서버용 터널을 열어요. 로그에 `https://<무작위>.trycloudflare.com`(이하 **서버 주소**)이 나와요.
   ```bash
   cloudflared tunnel --url http://localhost:2567
   ```
3. 서버 주소를 넣어 게임 화면을 빌드하고 띄워요.
   ```bash
   VITE_SERVER_URL=https://<서버 주소> npm run build
   npm run preview -w client
   ```
   PowerShell에서는 첫 줄 대신 `$env:VITE_SERVER_URL="https://<서버 주소>"; npm run build`로 실행해요.
4. 게임 화면용 터널을 열어요. Vite preview는 모르는 호스트 이름을 막기 때문에 Host 헤더를 localhost로 바꿔서 넘겨요. 로그에 나오는 주소(이하 **게임 주소**)를 친구에게 보내요.
   ```bash
   cloudflared tunnel --url http://localhost:4173 --http-host-header localhost:4173
   ```

둘 다 **게임 주소**를 폰에서 열고, 한 명이 방을 만들고 다른 한 명이 코드로 참가해요.

### 이렇게 되면 네트워크가 막힌 것

- 2번이나 4번 로그에 다음 줄이 보이면 그 네트워크에서는 Cloudflare 터널을 쓸 수 없어요. 다른 네트워크(휴대폰 핫스팟 등)를 쓰거나 방법 B로 가요.
  ```
  precheck component="UDP Connectivity" ... status=fail
  precheck component="TCP Connectivity" ... status=fail
  ```
- `quick tunnel provisioning failed with status 429`가 나오면 잠깐 뒤에 다시 실행하면 돼요(요청 횟수 제한).
- 주소로 들어갔을 때 `HTTP 530`이 나오면 터널이 아직 연결되지 않은 거예요. 로그에 `Registered tunnel connection`이 나올 때까지 기다려요.

### 주의

- 터널은 테스트용이라 가끔 끊길 수 있어요. 30초 안에 다시 붙으면 게임이 이어져요.
- 터널을 다시 켜면 주소가 바뀌어요. 서버 주소가 바뀌면 3번(빌드)부터 다시 해요.
- 하는 동안 PC가 절전으로 들어가지 않게 해요.
- 주소를 아는 사람은 누구나 접속할 수 있어요. 다 놀았으면 터널을 꺼요.

## 방법 B: ngrok (443 포트, 회사·학교 망에서 통과할 가능성이 큼)

무료 계정과 인증 토큰이 필요해요. 무료 플랜은 공개 주소가 하나라서, 게임 화면과 게임 서버를 한 주소로 묶어 주는 작은 중계 서버를 먼저 만들어야 해요. 아직 만들지 않았어요.

## 확인용 자동 테스트

로컬에서 모바일 흐름을 확인하려면 `npm run dev:server`, `npm run dev:client`를 켠 뒤 아래 명령을 실행해요. 개발 모드에서만 열리는 디버깅 값을 쓰기 때문에, 빌드해서 띄운 게임 주소(터널)에 대고는 돌릴 수 없어요.

```bash
npm run e2e:mobile -w client
```
