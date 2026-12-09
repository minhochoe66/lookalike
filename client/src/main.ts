import "./style.css";
import { Anim, MAP, Msg, isValidCode, normalizeCode, type Phase, type ResultMsg } from "@lookalike/shared";
import { World } from "./scene/world";
import { Crowd } from "./scene/crowd";
import { Input } from "./input";
import { Game } from "./game";
import { createRoom, describeJoinError, forget, joinRoom, tryReconnect, type GameRoom, type StateView } from "./net";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>("view");
const world = new World(canvas);
const crowd = new Crowd(world.scene);
const input = new Input(canvas);
const game = new Game(world, crowd, input, {
  feed: pushFeed,
  result: showResult,
  died: () => pushFeed("탈락했어요. 결과가 나올 때까지 관전할 수 있어요."),
});

if (import.meta.env.DEV) Object.assign(window, { __game: game }); // 개발 중 콘솔 디버깅용

let room: GameRoom | null = null;
let lastPhase: Phase | "" = "";
let leavingByUser = false;

// ─────────────────────────────── 시작 화면 ───────────────────────────────

const nick = $<HTMLInputElement>("nick");
const codeInput = $<HTMLInputElement>("code");
const homeError = $("home-error");
nick.value = loadNick();
const presetCode = new URLSearchParams(location.search).get("room");
if (presetCode) codeInput.value = normalizeCode(presetCode);

$("create").onclick = () => enter(() => createRoom(currentNick()));
$("join").onclick = () => {
  const code = normalizeCode(codeInput.value);
  if (!isValidCode(code)) {
    homeError.textContent = "방 코드 6자리를 확인해 주세요.";
    return;
  }
  enter(() => joinRoom(code, currentNick()));
};
codeInput.addEventListener("keydown", (e) => e.key === "Enter" && $("join").click());
nick.addEventListener("keydown", (e) => {
  if (e.key === "Enter") (codeInput.value ? $("join") : $("create")).click();
});

async function enter(connect: () => Promise<GameRoom>) {
  setHomeBusy(true);
  homeError.textContent = "";
  try {
    bind(await connect());
  } catch (err) {
    homeError.textContent = describeJoinError(err);
  } finally {
    setHomeBusy(false);
  }
}

function setHomeBusy(busy: boolean) {
  for (const id of ["create", "join"]) $<HTMLButtonElement>(id).disabled = busy;
}

function currentNick() {
  const name = nick.value.trim();
  try {
    localStorage.setItem("lookalike:nick", name);
  } catch {
    /* 저장 못 해도 괜찮다 */
  }
  return name;
}

function loadNick() {
  try {
    return localStorage.getItem("lookalike:nick") ?? "";
  } catch {
    return "";
  }
}

// ─────────────────────────────── 방 연결 ───────────────────────────────

function bind(r: GameRoom) {
  room = r;
  leavingByUser = false;
  lastPhase = "";
  game.attach(r);
  r.send(Msg.Sync, {});
  history.replaceState(null, "", `${location.pathname}?room=${r.roomId}`);
  r.onStateChange(() => renderState());
  r.onLeave(() => {
    room = null;
    game.detach();
    forget();
    input.exitLock();
    show("home");
    lastPhase = "";
    homeError.textContent = leavingByUser ? "" : "방과 연결이 끊겼어요.";
    history.replaceState(null, "", location.pathname);
  });
  renderState();
}

function renderState() {
  const st = room?.state;
  if (!st || !st.phase) return;
  if (st.phase !== lastPhase) {
    lastPhase = st.phase;
    onPhase(st.phase);
  }
  if (st.phase === "lobby") renderLobby(st);
}

function onPhase(phase: Phase) {
  input.reset();
  $("labels").replaceChildren();
  if (phase === "lobby") {
    game.resetRound();
    input.exitLock();
    show("lobby");
  } else if (phase === "playing") {
    $("feed").replaceChildren();
    show("hud");
  } else {
    input.exitLock();
    show("result");
  }
}

function show(which: "home" | "lobby" | "hud" | "result") {
  for (const id of ["home", "lobby", "hud", "result"]) $(id).classList.toggle("hidden", id !== which);
  if (which === "result") $("hud").classList.remove("hidden");
}

// ─────────────────────────────── 대기실 ───────────────────────────────

function renderLobby(st: StateView) {
  $("lobby-code").textContent = st.code;
  const list = $("player-list");
  list.replaceChildren();
  st.players.forEach((p, sid) => {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = p.name + (sid === room?.sessionId ? " (나)" : "");
    if (!p.connected) name.className = "off";
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = p.host ? "방장" : p.connected ? "" : "연결 끊김";
    li.append(name, tag);
    list.append(li);
  });
  const amHost = !!room && st.players.get(room.sessionId)?.host;
  const enough = st.players.size >= st.minPlayers;
  const start = $<HTMLButtonElement>("start");
  start.classList.toggle("hidden", !amHost);
  start.disabled = !enough;
  $("lobby-hint").textContent = amHost
    ? enough
      ? "준비되면 시작하세요."
      : `최소 ${st.minPlayers}명이 모여야 시작할 수 있어요. 코드를 공유하세요.`
    : "방장이 시작하기를 기다리는 중이에요.";
}

$("start").onclick = () => {
  if (!room) return;
  room.send(Msg.Start, {});
  input.requestLock(); // 클릭이 사용자 동작이라 이때 바로 마우스를 잠글 수 있다
};
$("copy-link").onclick = async () => {
  if (!room) return;
  const url = `${location.origin}${location.pathname}?room=${room.roomId}`;
  const btn = $<HTMLButtonElement>("copy-link");
  try {
    await navigator.clipboard.writeText(url);
    btn.textContent = "복사했어요!";
  } catch {
    window.prompt("이 링크를 복사해서 보내세요", url);
  }
  setTimeout(() => (btn.textContent = "초대 링크 복사"), 1500);
};
$("leave").onclick = () => {
  leavingByUser = true;
  room?.leave(true);
};

// ─────────────────────────────── 게임 화면 ───────────────────────────────

canvas.addEventListener("click", () => {
  if (room?.state.phase === "playing" && !input.locked) input.requestLock();
});
$("click-to-play").onclick = () => input.requestLock();

function pushFeed(text: string) {
  const feed = $("feed");
  const li = document.createElement("li");
  li.textContent = text;
  feed.prepend(li);
  while (feed.children.length > 5) feed.lastElementChild?.remove();
  setTimeout(() => li.remove(), 6000);
}

function showResult(r: ResultMsg) {
  const reasons = { last: "최후의 1인", beacons: "신호탑 4개 활성화", draw: "남은 플레이어 없음" } as const;
  $("result-title").textContent = r.winner ? `${r.winner} 승리! · ${reasons[r.reason]}` : `무승부 · ${reasons[r.reason]}`;
  const list = $("result-list");
  list.replaceChildren();
  for (const p of r.reveal) {
    const li = document.createElement("li");
    li.innerHTML = `<span></span><span></span>`;
    (li.children[0] as HTMLElement).textContent = p.name;
    (li.children[1] as HTMLElement).textContent = p.alive ? "생존" : "탈락";
    if (!p.alive) li.className = "dead";
    list.append(li);
  }
}

function renderHud(now: number) {
  const st = room?.state;
  if (!st || st.phase === "lobby") return;
  const t = st.timeLeft;
  $("hud-time").textContent = t > 0 ? `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}` : "인파가 흩어지는 중";
  $("hud-alive").textContent = `남은 플레이어 ${st.alivePlayers}명`;

  const dots = MAP.beacons.map((b) => `<i class="${game.beacons.includes(b.id) ? "on" : ""}"></i>`).join("");
  $("hud-beacons").innerHTML = `${dots}<span>&nbsp;신호탑 ${game.beacons.length}/${MAP.beacons.length}</span>`;

  const playing = st.phase === "playing";
  let status = "";
  if (playing && !game.spectating) {
    const own = game.ownState();
    if (own?.a === Anim.Stunned) status = "기절! NPC를 때렸어요";
    else if (game.nearBeacon()) status = "E: 신호탑 활성화";
    else if (game.punchCooldownLeft(now) > 0) status = "주먹 준비 중…";
  }
  $("hud-status").textContent = status;
  $("click-to-play").classList.toggle("hidden", !playing || input.locked);
  $("spectate").classList.toggle("hidden", !(playing && game.spectating));
  $("crosshair").classList.toggle("hidden", !playing || game.spectating);

  // 결과 화면: 누가 누구였는지 이름표
  const labels = $("labels");
  if (st.phase === "result") {
    const items = game.revealLabels();
    while (labels.children.length < items.length) labels.append(document.createElement("div"));
    while (labels.children.length > items.length) labels.lastElementChild?.remove();
    items.forEach((it, i) => {
      const el = labels.children[i] as HTMLElement;
      el.textContent = it.name;
      el.className = it.alive ? "" : "dead";
      el.style.left = `${it.x}px`;
      el.style.top = `${it.y}px`;
    });
  }
}

// ─────────────────────────────── 성능 정보 (F3) ───────────────────────────────

const perf = $("perf");
window.addEventListener("keydown", (e) => {
  if (e.code === "F3") {
    e.preventDefault();
    perf.classList.toggle("hidden");
  }
});
let fpsFrames = 0;
let fpsTime = 0;
let fps = 0;

// ─────────────────────────────── 메인 루프 ───────────────────────────────

let last = performance.now();
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  game.update(dt, now);
  world.update(now);
  world.render();
  renderHud(now);
  world.adaptQuality(dt * 1000, dt);

  fpsFrames++;
  fpsTime += dt;
  if (fpsTime >= 0.5) {
    fps = Math.round(fpsFrames / fpsTime);
    fpsFrames = 0;
    fpsTime = 0;
    if (!perf.classList.contains("hidden")) {
      const info = world.renderer.info.render;
      perf.textContent =
        `FPS ${fps}\n드로우콜 ${info.calls}\n삼각형 ${info.triangles.toLocaleString()}\n` +
        `보이는 캐릭터 ${crowd.visibleCount}\n픽셀 비율 ${world.currentPixelRatio.toFixed(2)}`;
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// 새로고침 직전에 있던 방이 있으면 바로 돌아간다
tryReconnect().then((r) => r && bind(r));
