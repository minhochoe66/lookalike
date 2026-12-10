import "./style.css";
import { Anim, MAP, Msg, RULES, isValidCode, normalizeCode, type Phase, type ResultMsg } from "@lookalike/shared";
import { World } from "./scene/world";
import { Crowd } from "./scene/crowd";
import { Input } from "./input";
import { TouchControls } from "./touch";
import { Game } from "./game";
import { enterLandscapeFullscreen, exitFullscreen, fullscreenSupported, isFullscreen, isLandscape } from "./screen";
import { createRoom, describeJoinError, forget, joinRoom, tryReconnect, type GameRoom, type StateView } from "./net";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} 요소가 없어요`);
  return el as T;
};

const canvas = $<HTMLCanvasElement>("view");
const world = new World(canvas);
const crowd = new Crowd(world.scene);
const input = new Input(canvas);
const touch = new TouchControls(input, (on) => {
  if (on) input.exitLock(); // 터치로 바뀌면 마우스 잠금을 푼다
});
const game = new Game(world, crowd, input, {
  feed: pushFeed,
  result: showResult,
  died: () => pushFeed("탈락했어요. 결과가 나올 때까지 관전할 수 있어요."),
});

if (import.meta.env.DEV) Object.assign(window, { __game: game }); // 개발 중 콘솔 디버깅용

const el = {
  home: $("home"),
  lobby: $("lobby"),
  hud: $("hud"),
  result: $("result"),
  homeError: $("home-error"),
  lobbyCode: $("lobby-code"),
  playerList: $("player-list"),
  playerCount: $("player-count"),
  start: $<HTMLButtonElement>("start"),
  lobbyHint: $("lobby-hint"),
  copyLink: $<HTMLButtonElement>("copy-link"),
  iosTip: $("ios-tip"),
  hudTime: $("hud-time"),
  hudAlive: $("hud-alive"),
  hudBeacons: $("hud-beacons"),
  status: $("hud-status"),
  crosshair: $("crosshair"),
  feed: $("feed"),
  clickToPlay: $("click-to-play"),
  spectate: $("spectate"),
  labels: $("labels"),
  resultTitle: $("result-title"),
  resultList: $("result-list"),
  fsButton: $<HTMLButtonElement>("btn-fullscreen"),
  rotate: $("rotate"),
  rotateFs: $<HTMLButtonElement>("rotate-fs"),
  netBanner: $("net-banner"),
  perf: $("perf"),
};

let room: GameRoom | null = null;
let lastPhase: Phase | "" = "";
let leavingByUser = false;

/** 값이 바뀔 때만 DOM에 쓴다. 프레임마다 같은 글자를 다시 넣으면 모바일에서 레이아웃 계산이 반복돼 끊긴다. */
function setText(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
}
function setVisible(node: HTMLElement, visible: boolean) {
  node.classList.toggle("hidden", !visible); // 값이 같으면 아무것도 바꾸지 않는다
}

// iPhone(Safari)은 브라우저 안에서 전체화면을 지원하지 않는다: 홈 화면에 추가하는 방법을 안내한다
const standalone =
  (navigator as Navigator & { standalone?: boolean }).standalone === true ||
  matchMedia("(display-mode: standalone)").matches ||
  matchMedia("(display-mode: fullscreen)").matches;
const isIOS = /iPhone|iPod|iPad/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
setVisible(el.iosTip, isIOS && !standalone && !fullscreenSupported());
setVisible(el.rotateFs, fullscreenSupported());

/** 터치 기기면 가로 전체화면으로. 반드시 탭 처리기 안에서 다른 비동기 작업보다 먼저 부른다. */
function goLandscape() {
  if (touch.enabled) void enterLandscapeFullscreen();
}

// ─────────────────────────────── 시작 화면 ───────────────────────────────

const nick = $<HTMLInputElement>("nick");
const codeInput = $<HTMLInputElement>("code");
nick.value = loadNick();
const presetCode = new URLSearchParams(location.search).get("room");
if (presetCode) codeInput.value = normalizeCode(presetCode);

$("create").onclick = () => {
  goLandscape();
  enter(() => createRoom(currentNick()));
};
$("join").onclick = () => {
  const code = normalizeCode(codeInput.value);
  if (!isValidCode(code)) {
    el.homeError.textContent = "방 코드 6자리를 확인해 주세요.";
    return;
  }
  goLandscape();
  enter(() => joinRoom(code, currentNick()));
};
codeInput.addEventListener("keydown", (e) => e.key === "Enter" && $("join").click());
nick.addEventListener("keydown", (e) => {
  if (e.key === "Enter") (codeInput.value ? $("join") : $("create")).click();
});

async function enter(connect: () => Promise<GameRoom>) {
  setHomeBusy(true);
  el.homeError.textContent = "";
  (document.activeElement as HTMLElement | null)?.blur?.(); // 모바일 키보드를 내린다
  try {
    bind(await connect());
  } catch (err) {
    el.homeError.textContent = describeJoinError(err);
    exitFullscreen(); // 다시 입력할 수 있게 원래 화면으로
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
  // 잠깐 끊김(앱 전환·화면 꺼짐·망 전환): SDK가 같은 방에 다시 붙는 동안 안내만 띄운다
  r.onDrop(() => {
    setVisible(el.netBanner, true);
    input.releaseHeld();
    touch.releaseAll();
    game.setOnline(false);
  });
  r.onReconnect(() => {
    // 내 캐릭터·진행도는 서버가 재접속 때 알아서 다시 보내 준다 (GameRoom.onReconnect)
    setVisible(el.netBanner, false);
    game.setOnline(true);
  });
  r.onLeave(() => {
    if (room !== r) return;
    room = null;
    game.detach();
    forget();
    input.exitLock();
    input.reset();
    touch.releaseAll();
    exitFullscreen();
    setVisible(el.netBanner, false);
    setPhaseClass("");
    show("home");
    lastPhase = "";
    el.homeError.textContent = leavingByUser ? "" : "방과 연결이 끊겼어요.";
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
  touch.releaseAll();
  el.labels.replaceChildren();
  setPhaseClass(phase);
  if (phase === "lobby") {
    game.resetRound();
    input.exitLock();
    show("lobby");
  } else if (phase === "playing") {
    el.feed.replaceChildren();
    show("hud");
  } else {
    input.exitLock();
    show("result");
  }
}

function setPhaseClass(phase: Phase | "") {
  const b = document.body.classList;
  b.remove("phase-lobby", "phase-playing", "phase-result");
  if (phase) b.add(`phase-${phase}`);
}

function show(which: "home" | "lobby" | "hud" | "result") {
  for (const id of ["home", "lobby", "hud", "result"] as const) setVisible(el[id], id === which);
  if (which === "result") setVisible(el.hud, true);
}

// ─────────────────────────────── 대기실 ───────────────────────────────

function renderLobby(st: StateView) {
  setText(el.lobbyCode, st.code);
  const list = el.playerList;
  list.replaceChildren();
  let connected = 0;
  st.players.forEach((p, sid) => {
    if (p.connected) connected++;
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
  setText(el.playerCount, `${st.players.size}/${RULES.maxPlayers}`);
  const amHost = !!room && st.players.get(room.sessionId)?.host;
  // 서버는 연결된 사람만 세서 시작 여부를 정하므로 똑같이 센다
  const enough = connected >= st.minPlayers;
  setVisible(el.start, !!amHost);
  el.start.disabled = !enough;
  setText(
    el.lobbyHint,
    amHost
      ? enough
        ? "준비되면 시작하세요."
        : `최소 ${st.minPlayers}명이 모여야 시작할 수 있어요. 코드를 공유하세요.`
      : "방장이 시작하기를 기다리는 중이에요.",
  );
  setText(el.copyLink, inviteLabel());
}

el.start.onclick = () => {
  if (!room) return;
  room.send(Msg.Start, {});
  // 클릭이 사용자 동작이라 이때 바로 마우스를 잠그거나 전체화면에 들어갈 수 있다
  if (touch.enabled) goLandscape();
  else input.requestLock();
};

const canShare = typeof navigator.share === "function";
function inviteLabel() {
  return canShare && touch.enabled ? "초대 링크 보내기" : "초대 링크 복사";
}
el.copyLink.onclick = async () => {
  if (!room) return;
  const url = `${location.origin}${location.pathname}?room=${room.roomId}`;
  const btn = el.copyLink;
  if (canShare && touch.enabled) {
    try {
      await navigator.share({ title: "닮은꼴", text: `방 코드 ${room.roomId}`, url });
      return;
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return; // 사용자가 닫음
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    btn.textContent = "복사했어요!";
  } catch {
    window.prompt("이 링크를 복사해서 보내세요", url);
  }
  setTimeout(() => (btn.textContent = inviteLabel()), 1500);
};
$("leave").onclick = () => {
  leavingByUser = true;
  room?.leave(true);
};

// ─────────────────────────────── 게임 화면 ───────────────────────────────

canvas.addEventListener("click", () => {
  if (!touch.enabled && room?.state.phase === "playing" && !input.locked) input.requestLock();
});
el.clickToPlay.onclick = () => input.requestLock();
el.fsButton.onclick = () => void enterLandscapeFullscreen();
el.rotateFs.onclick = () => void enterLandscapeFullscreen();

// 신호탑 표시: 개수만큼 만들어 두고 프레임마다 클래스만 바꾼다
const beaconDots = MAP.beacons.map(() => document.createElement("i"));
const beaconText = document.createElement("span");
el.hudBeacons.append(...beaconDots, beaconText);

function pushFeed(text: string) {
  const feed = el.feed;
  const li = document.createElement("li");
  li.textContent = text;
  feed.prepend(li);
  while (feed.children.length > 5) feed.lastElementChild?.remove();
  setTimeout(() => li.remove(), 6000);
}

function showResult(r: ResultMsg) {
  const reasons = { last: "최후의 1인", beacons: "신호탑 4개 활성화", draw: "남은 플레이어 없음" } as const;
  el.resultTitle.textContent = r.winner ? `${r.winner} 승리! · ${reasons[r.reason]}` : `무승부 · ${reasons[r.reason]}`;
  const list = el.resultList;
  list.replaceChildren();
  for (const p of r.reveal) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    const state = document.createElement("span");
    name.textContent = p.name;
    state.textContent = p.alive ? "생존" : "탈락";
    li.append(name, state);
    if (!p.alive) li.className = "dead";
    list.append(li);
  }
}

let wasRotateShown = false;

function renderHud(now: number) {
  const st = room?.state;
  const phase = st?.phase ?? "";
  const playing = phase === "playing";
  const inGame = playing || phase === "result";

  // 터치 기기에서 세로로 들고 있으면 가로로 돌리라고 안내한다 (게임 중에만)
  const needRotate = touch.enabled && playing && !isLandscape();
  setVisible(el.rotate, needRotate);
  if (needRotate && !wasRotateShown) {
    input.releaseHeld();
    (document.activeElement as HTMLElement | null)?.blur?.();
  }
  wasRotateShown = needRotate;
  setVisible(el.fsButton, touch.enabled && playing && !needRotate && fullscreenSupported() && !isFullscreen());

  touch.sync({
    active: inGame && !needRotate,
    actions: playing && !game.spectating && !!game.myId,
    nearBeacon: playing && !game.spectating && !!game.nearBeacon(),
    cooldown: game.punchCooldownLeft(now) > 0,
  });

  if (!st || !inGame) return;
  const t = st.timeLeft;
  setText(el.hudTime, t > 0 ? `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}` : "인파가 흩어지는 중");
  setText(el.hudAlive, `남은 플레이어 ${st.alivePlayers}명`);
  MAP.beacons.forEach((b, i) => beaconDots[i].classList.toggle("on", game.beacons.includes(b.id)));
  setText(beaconText, `신호탑 ${game.beacons.length}/${MAP.beacons.length}`);

  let status = "";
  if (playing && !game.spectating) {
    const own = game.ownState();
    if (own?.a === Anim.Stunned) status = "기절! NPC를 때렸어요";
    else if (game.nearBeacon()) status = touch.enabled ? "신호탑 버튼을 눌러 활성화" : "E: 신호탑 활성화";
    else if (game.punchCooldownLeft(now) > 0) status = "주먹 준비 중…";
  }
  setText(el.status, status);
  setVisible(el.clickToPlay, !touch.enabled && playing && !input.locked);
  setVisible(el.spectate, playing && game.spectating);
  setVisible(el.crosshair, playing && !game.spectating);

  // 결과 화면: 누가 누구였는지 이름표
  if (phase === "result") {
    const labels = el.labels;
    const items = game.revealLabels();
    while (labels.children.length < items.length) labels.append(document.createElement("div"));
    while (labels.children.length > items.length) labels.lastElementChild?.remove();
    items.forEach((it, i) => {
      const node = labels.children[i] as HTMLElement;
      setText(node, it.name);
      node.className = it.alive ? "" : "dead";
      node.style.transform = `translate3d(${it.x.toFixed(1)}px, ${it.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
    });
  }
}

// ─────────────────────────────── 성능 정보 (F3, 또는 주소에 ?perf) ───────────────────────────────

if (new URLSearchParams(location.search).has("perf")) setVisible(el.perf, true);
window.addEventListener("keydown", (e) => {
  if (e.code === "F3") {
    e.preventDefault();
    el.perf.classList.toggle("hidden");
  }
});
let fpsFrames = 0;
let fpsTime = 0;
let fps = 0;

// ─────────────────────────────── 메인 루프 ───────────────────────────────

let last = performance.now();
function frame(now: number) {
  const raw = Math.max(0, (now - last) / 1000);
  last = now;
  // 0.25초까지는 그대로 따라잡아서 입력이 빠지지 않게 하고(서버가 입력을 기다리지 않게), 그보다 길면 버린다
  const dt = Math.min(0.25, raw);
  game.update(dt, now);
  world.update(now);
  world.render();
  renderHud(now);
  world.adaptQuality(dt * 1000, Math.min(dt, 0.1));

  fpsFrames++;
  fpsTime += dt;
  if (fpsTime >= 0.5) {
    fps = Math.round(fpsFrames / fpsTime);
    fpsFrames = 0;
    fpsTime = 0;
    if (!el.perf.classList.contains("hidden")) {
      const info = world.renderer.info.render;
      const net = game.netStats();
      el.perf.textContent =
        `FPS ${fps}\n드로우콜 ${info.calls}\n삼각형 ${info.triangles.toLocaleString()}\n` +
        `보이는 캐릭터 ${crowd.visibleCount}\n픽셀 비율 ${world.currentPixelRatio.toFixed(2)}\n` +
        `보간 지연 ${Math.round(net.delay)}ms (흔들림 ${net.jitter.toFixed(1)}ms)\n서버 입력 대기 ${net.queue.toFixed(2)}`;
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// 탭이 다시 보이면 밀린 패치로 보간 시계를 다시 맞춘다
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) game.resyncClock();
});

// 새로고침 직전에 있던 방이 있으면 바로 돌아간다
tryReconnect().then((r) => r && bind(r));
