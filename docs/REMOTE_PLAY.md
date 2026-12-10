# 멀리 있는 친구와 임시로 플레이하기

정식 배포(README의 배포) 전에, 내 PC에서 돌리는 게임을 임시 공개 주소로 열어 친구와 해 보는 방법이에요.
게임 서버가 게임 화면까지 함께 내보내기 때문에 공개 주소는 **하나**만 열면 돼요.

> **확인 (2026-12-10)**: 방법 A로 공개 주소를 열고, 헤드리스 크롬으로 흉내 낸 폰 두 대가 그 주소로 방 만들기 → 코드로 참가 → 게임 시작까지 되는 것을 확인했어요. 실제 폰 두 대로는 아직 해 보지 않았어요.
> 처음 시도한 데스크톱의 네트워크는 Cloudflare 터널 포트(7844)를 막아서 연결되지 않았어요. 아래 "네트워크가 막힌 것" 항목을 봐요.

친구가 같은 와이파이에 있다면 터널 없이 `http://<PC의 IP>:2567`로 들어오면 돼요(README 참고).

## 방법 A: Cloudflare 임시 터널 (계정 필요 없음)

[cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)를 설치해요. Windows는 `winget install --id Cloudflare.cloudflared`로 설치할 수 있어요. 설치 직후에는 터미널을 새로 열어야 `cloudflared` 명령을 찾아요.

터미널 두 개에서 순서대로 실행해요.

1. 게임 화면을 빌드하고 게임 서버를 켜요. 로그에 `serving game client`가 나오면 준비된 거예요.
   ```bash
   npm start
   ```
2. 터널을 열어요. 로그에 나오는 `https://<무작위>.trycloudflare.com`(이하 **게임 주소**)을 친구에게 보내요.
   ```bash
   cloudflared tunnel --url http://localhost:2567
   ```

둘 다 **게임 주소**를 폰에서 열고, 한 명이 방을 만들고 다른 한 명이 코드나 초대 링크로 참가해요.

### 이렇게 되면 네트워크가 막힌 것

- 2번 로그에 다음 줄이 보이면 그 네트워크에서는 Cloudflare 터널을 쓸 수 없어요. 다른 네트워크(휴대폰 핫스팟 등)를 쓰거나 방법 B로 가요.
  ```
  precheck component="UDP Connectivity" ... status=fail
  precheck component="TCP Connectivity" ... status=fail
  ```
  미리 확인하려면 PowerShell에서 `Test-NetConnection region1.v2.argotunnel.com -Port 7844`를 실행해요. `TcpTestSucceeded : True`면 쓸 수 있어요.
- `quick tunnel provisioning failed with status 429`가 나오면 잠깐 뒤에 다시 실행하면 돼요(요청 횟수 제한).
- 주소로 들어갔을 때 `HTTP 530`이 나오면 터널이 아직 연결되지 않은 거예요. 로그에 `Registered tunnel connection`이 나올 때까지 기다려요.

### 주의

- 터널은 테스트용이라 가끔 끊길 수 있어요. 30초 안에 다시 붙으면 게임이 이어져요.
- 터널을 다시 켜면 주소가 바뀌어요. 친구에게 새 주소를 다시 보내요. (게임 화면을 다시 빌드할 필요는 없어요.)
- 하는 동안 PC가 절전으로 들어가지 않게 해요.
- 주소를 아는 사람은 누구나 접속할 수 있어요. 다 놀았으면 터널을 꺼요(Ctrl+C).

## 방법 B: ngrok (443 포트, 회사·학교 망에서 통과할 가능성이 큼)

무료 계정과 인증 토큰이 필요해요. 공개 주소가 하나여도 되므로 무료 플랜으로 충분해요. 아직 직접 해 보지는 않았어요.

```bash
npm start
```

```bash
ngrok http 2567
```

무료 플랜은 처음 들어올 때 ngrok 안내 페이지가 한 번 나와요. **Visit Site**를 누르면 게임으로 넘어가요.

## 확인용 자동 테스트

로컬에서 모바일 흐름을 확인하려면 `npm run dev:server`, `npm run dev:client`를 켠 뒤 아래 명령을 실행해요. 개발 모드에서만 열리는 디버깅 값을 쓰기 때문에, 빌드해서 띄운 게임 주소(터널)에 대고는 돌릴 수 없어요.

```bash
npm run e2e:mobile -w client
```
