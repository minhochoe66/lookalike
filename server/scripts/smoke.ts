/**
 * 서버 스모크 테스트: 봇 두 명이 방을 만들고 참가해서 한 판을 진행한다.
 * 실행: (서버를 켠 상태에서) npm run smoke -w server
 */
import { Client } from "@colyseus/sdk";
import { MAP, Msg, RULES, ROOM_NAME, encodeIntent, type FeedMsg, type ProgressMsg, type ResultMsg } from "@lookalike/shared";

const url = process.env.SERVER_URL ?? "http://localhost:2567";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = false;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) failed = true;
};

const a = new Client(url);
const b = new Client(url);
const ra = await a.create(ROOM_NAME, { name: "봇" });
check(/^[A-HJKMNP-Z2-9]{6}$/.test(ra.roomId), `방 코드 형식 (${ra.roomId})`);
const rb = await b.joinById(ra.roomId, { name: "봇" });

const youA: string[] = [];
let acks = 0;
let lastAck: number[] = [];
let result = null as ResultMsg | null; // 콜백에서 채워지므로 null로 좁혀지지 않게 단언
let progressA = null as number[] | null; // 콜백에서 채워지므로 null로 좁혀지지 않게 단언
const feedB: FeedMsg[] = [];
for (const r of [ra, rb]) r.onMessage(Msg.Dead, () => {});
ra.onMessage(Msg.Progress, (m: ProgressMsg) => (progressA = m.beacons));
rb.onMessage(Msg.Progress, () => {});
ra.onMessage(Msg.Feed, () => {});
rb.onMessage(Msg.Feed, (m: FeedMsg) => feedB.push(m));
ra.onMessage(Msg.You, (m: { id: string }) => youA.push(m.id));
rb.onMessage(Msg.You, () => {});
ra.onMessage(Msg.Ack, (m: number[]) => {
  acks++;
  lastAck = m;
});
rb.onMessage(Msg.Ack, () => {});
ra.onMessage(Msg.Result, (m: ResultMsg) => (result = m));
rb.onMessage(Msg.Result, () => {});

await wait(300);
const names = [...ra.state.players.values()].map((p) => p.name).sort();
check(names.join(",") === "봇,봇2", `중복 닉네임 처리 (${names})`);

rb.send(Msg.Start); // 방장이 아니므로 무시되어야 한다
await wait(200);
check(ra.state.phase === "lobby", "방장이 아닌 사람의 시작 요청 무시");

ra.send(Msg.Start);
await wait(400);
check(ra.state.phase === "playing", "게임 시작");
check(ra.state.entities.size === 42, `캐릭터 수 = NPC 40 + 플레이어 2 (${ra.state.entities.size})`);
check(youA.length === 1, "내 캐릭터 ID를 개별 메시지로 받음");

const keys = Object.keys((ra.state.entities.get(youA[0]) as any).toJSON()).sort();
check(keys.join(",") === "a,r,x,z", `캐릭터 데이터에 구분 정보 없음 (${keys})`);

try {
  await new Client(url).joinById(ra.roomId, { name: "늦은봇" });
  check(false, "게임 중 입장 차단");
} catch {
  check(true, "게임 중 입장 차단");
}

const me = ra.state.entities.get(youA[0])!;
const x0 = me.x;
for (let i = 0; i < 20; i++) {
  ra.send(Msg.Input, encodeIntent(i, { mx: 1, mz: 0, run: false, crouch: false }));
  await wait(50);
}
await wait(200);
const movedCm = Math.abs(me.x - x0);
check(movedCm > 50, `이동 입력 반영 (${movedCm}cm 이동, 걷기 1초 ≈ 150cm, 충돌 시 줄어듦)`);
check(acks > 10, `위치 보정(ack) 메시지 수신 (${acks}회)`);
check(lastAck.length === 5 && Number.isInteger(lastAck[4]), `ack에 서버 입력 대기 수 포함 (${lastAck[4]})`);

// 서버 틱: 누적 오차 없이 20Hz를 지켜야 클라이언트 입력(정확히 20Hz)이 서버에 쌓이지 않는다
const t0 = ra.state.tick;
const w0 = performance.now();
await wait(3000);
const tickRate = ((ra.state.tick - t0) * 1000) / (performance.now() - w0);
check(Math.abs(tickRate - 20) < 0.5, `서버 틱 속도 ≈ 20Hz (${tickRate.toFixed(2)}Hz)`);

// 조이스틱을 살짝만 민 입력도 정확히 걷기 속도여야 한다 (느린 걸음 = 플레이어라는 단서가 되므로)
const xs = me.x;
const zs = me.z;
for (let i = 0; i < 10; i++) {
  ra.send(Msg.Input, { s: 100 + i, x: 0, z: 30, f: 0 }); // 30% 세기
  await wait(50);
}
await wait(400);
const stepCm = Math.hypot(me.x - xs, me.z - zs);
// 입력 10개 × 7.5cm = 75cm (+ 입력이 끊긴 뒤 이어 걷는 최대 5틱). 30% 세기 그대로면 최대 약 34cm
check(stepCm > 55, `약한 조이스틱 입력도 걷기 속도로 정규화 (${stepCm.toFixed(0)}cm)`);

// 신호탑: 켜는 동작을 끝까지 버텨야 진행도에 들어간다 (도중에 맞으면 무효)
let seq = 200;
const pos = () => ({ x: me.x / 100, z: me.z / 100 }); // 상태는 센티미터
/** 목표 지점까지 달려간다. 장애물에 막히면 옆으로 비켜 걷는다. */
async function goTo(tx: number, tz: number, within: number, timeoutMs: number) {
  const end = performance.now() + timeoutMs;
  let last = pos();
  let lastCheck = performance.now();
  let sidestepUntil = 0;
  let side = 1;
  while (performance.now() < end) {
    const p = pos();
    const dx = tx - p.x;
    const dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d <= within) return true;
    let mx = dx / d;
    let mz = dz / d;
    if (performance.now() < sidestepUntil) [mx, mz] = [-mz * side, mx * side];
    ra.send(Msg.Input, encodeIntent(seq++, { mx, mz, run: true, crouch: false }));
    await wait(50);
    if (performance.now() - lastCheck > 500) {
      if (Math.hypot(p.x - last.x, p.z - last.z) < 0.4 && performance.now() >= sidestepUntil) {
        sidestepUntil = performance.now() + 700;
        side = -side;
      }
      last = p;
      lastCheck = performance.now();
    }
  }
  return false;
}
const start = pos();
const beacon = [...MAP.beacons].sort(
  (p, q) => Math.hypot(p.x - start.x, p.z - start.z) - Math.hypot(q.x - start.x, q.z - start.z),
)[0];
// 맵 가운데 쪽에서 신호탑으로 이어지는 빈 길을 따라 들어간다
const len = Math.hypot(beacon.x, beacon.z);
const reached =
  (await goTo((beacon.x / len) * 15, (beacon.z / len) * 15, 2, 25000)) &&
  (await goTo(beacon.x, beacon.z, 1.4, 15000));
check(reached, `신호탑 ${beacon.id}까지 이동 (${pos().x.toFixed(1)}, ${pos().z.toFixed(1)})`);
await wait(300); // 남은 입력 소진
if (reached) {
  const feedsBefore = feedB.length;
  ra.send(Msg.Interact, {});
  await wait(200);
  check(me.a === 6, `신호탑 켜는 동작 (a=${me.a})`);
  const held = pos();
  for (let i = 0; i < 10; i++) {
    ra.send(Msg.Input, encodeIntent(seq++, { mx: 1, mz: 0, run: false, crouch: false }));
    await wait(50);
  }
  await wait(RULES.beacon.interactSeconds * 1000 - 900);
  check(!progressA?.length && feedB.length === feedsBefore, "켜는 동작이 끝나기 전에는 진행도·알림 없음");
  check(Math.hypot(pos().x - held.x, pos().z - held.z) < 0.01, "켜는 동안 움직일 수 없음");
  await wait(600);
  check(
    progressA?.join() === String(beacon.id),
    `동작을 끝까지 버티면 진행도에 들어감 (${progressA})`,
  );
  const feed = feedB.at(-1);
  check(feed?.kind === "beacon" && feed.count === 1, `상대에게 진행도 알림 (${JSON.stringify(feed)})`);
}

ra.send(Msg.Punch, { yaw: 0 });
await wait(120);
check(me.a === 5 || me.a === 7, `주먹 애니메이션 (a=${me.a})`);

await rb.leave();
await wait(400);
check(ra.state.phase === "result", "상대가 나가면 게임 종료");
check(result?.winner === "봇" && result?.reason === "last", `승자 판정 (${result?.winner}, ${result?.reason})`);
check(result?.reveal.length === 2, "결과 화면에서 정체 공개");

await ra.leave();
console.log(failed ? "\n일부 실패" : "\n모두 통과");
process.exit(failed ? 1 : 0);
