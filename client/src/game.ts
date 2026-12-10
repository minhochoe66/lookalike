/**
 * 게임 화면 로직: 서버 상태 보간, 내 캐릭터 예측·보정, 카메라, 캐릭터 렌더링.
 *
 * - 다른 캐릭터: 패치에 실린 서버 틱 번호로 시간을 매기고, 서버 시계를 추정해서 네트워크 흔들림에 맞춘 만큼(80~300ms)
 *   늦게 보간해 그린다. 패치가 도착한 시각을 그대로 쓰면 모바일처럼 흔들리는 네트워크에서 캐릭터가 멈칫거린다.
 * - 내 캐릭터: 서버와 같은 stepBody를 같은 고정 간격으로 돌려 즉시 움직이고,
 *   서버가 보낸 확인값(ack)에서 아직 처리 안 된 입력을 다시 적용해 오차를 바로잡는다.
 *   입력 박자는 서버에 남은 입력 수를 보고 살짝(±6%) 조절해서 입력 지연이 쌓이지 않게 한다.
 * - 카메라: 화면이 바뀔 때(대기실 → 게임 → 관전·결과) 부드럽게 이어지고, 벽·나무에 가리면 앞으로 당겨진다.
 */
import * as THREE from "three";
import {
  Anim,
  DT,
  MAP,
  MAP_HALF,
  Msg,
  RULES,
  TICK_MS,
  canRun,
  decodeIntent,
  dequantPos,
  dequantRot,
  distToSolid,
  encodeIntent,
  isBusy,
  isMoving,
  speedFor,
  stepBody,
  wrapAngle,
  type AckMsg,
  type Body,
  type FeedMsg,
  type Intent,
  type ProgressMsg,
  type ResultMsg,
  type YouMsg,
} from "@lookalike/shared";
import type { Crowd, Pose } from "./scene/crowd";
import type { World } from "./scene/world";
import type { Input } from "./input";
import type { GameRoom } from "./net";

const INTERP_MIN_MS = 80;
const INTERP_MAX_MS = 300;
const MAX_SAMPLES = 12;
const CAM_DIST = 4.2;
const CAM_MIN_DIST = 0.35;
const CAM_RADIUS = 0.2;
const SHOULDER = 0.5;
const EYE = 1.45;
const SPEC_EYE = 1.8;
/** 서버 대기열에 남겨 둘 입력 수. 네트워크가 조금 흔들려도 서버가 입력을 기다리지 않을 만큼만 둔다. */
const QUEUE_TARGET = 1;
/** 신호탑 안내는 서버 판정 반경보다 살짝 안쪽에서만 띄운다(서버 위치가 아주 조금 늦어서 거절되는 일을 막음) */
const BEACON_PROMPT_MARGIN = 0.25;

interface Sample {
  t: number;
  x: number;
  z: number;
  r: number;
  a: number;
}
interface Track {
  samples: Sample[];
  pose: Pose;
  lastX: number;
  lastZ: number;
  fresh: boolean;
}

type CamMode = "orbit" | "self" | "free";

export interface GameEvents {
  feed(text: string): void;
  result(r: ResultMsg): void;
  died(): void;
}

export class Game {
  room: GameRoom | null = null;
  myId: string | null = null;
  spectating = false;
  beacons: number[] = [];
  result: ResultMsg | null = null;
  yaw = 0;
  pitch = 0.22;

  private tracks = new Map<string, Track>();
  private pred: Body = { x: 0, z: 0, rot: 0 };
  private prev: Body = { x: 0, z: 0, rot: 0 };
  private scratch: Body = { x: 0, z: 0, rot: 0 };
  private offX = 0;
  private offZ = 0;
  private pending: { s: number; intent: Intent }[] = [];
  private seq = 0;
  private acc = 0;
  private lastIntent: Intent = { mx: 0, mz: 0, run: false, crouch: false };
  private localAnim: number = Anim.Idle;
  private localAnimUntil = 0;
  private punchReadyAt = 0;
  private serverQueue = QUEUE_TARGET;
  /** 내 캐릭터 예측 위치를 서버 값으로 잡았는지 */
  private predReady = false;
  private newChar = false;
  private online = true;
  private spec = new THREE.Vector3();
  private orbit = 0;
  private tmp: Sample = { t: 0, x: 0, z: 0, r: 0, a: 0 };
  private labelPos = new THREE.Vector3();
  private lastPhase = "";

  // 서버 시계 추정 (보간용)
  private lastTick = -1;
  private clockReady = false;
  /** performance.now() - 서버 시각(틱 × TICK_MS)의 이동 평균 */
  private clockOffset = 0;
  private clockJitter = 0;
  private interpDelay = 100;
  private renderTime = 0;

  // 카메라
  private camMode: CamMode | "" = "";
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private fromPos = new THREE.Vector3();
  private fromLook = new THREE.Vector3();
  private wantPos = new THREE.Vector3();
  private wantLook = new THREE.Vector3();
  private blend = 1;
  private blendDur = 0.5;
  private camDist = CAM_DIST;
  private shoulder = SHOULDER;
  private camSnap = true;

  constructor(
    private world: World,
    private crowd: Crowd,
    private input: Input,
    private events: GameEvents,
  ) {}

  attach(room: GameRoom) {
    this.room = room;
    this.online = true;
    this.clockReady = false;
    this.lastTick = -1;
    this.resetRound();
    room.onStateChange(() => this.onPatch());
    room.onMessage(Msg.You, (m: YouMsg) => this.onYou(m));
    room.onMessage(Msg.Ack, (m: AckMsg) => this.reconcile(m));
    room.onMessage(Msg.Progress, (m: ProgressMsg) => {
      this.beacons = m.beacons;
      this.world.setBeaconsActivated(m.beacons);
    });
    room.onMessage(Msg.Dead, () => {
      if (this.spectating) return; // 재접속하면 한 번 더 올 수 있다
      this.spectating = true;
      const me = this.myId ? this.tracks.get(this.myId)?.pose : undefined;
      this.spec.set(me ? me.x : this.pred.x, 0, me ? me.z : this.pred.z);
      this.events.died();
    });
    room.onMessage(Msg.Feed, (m: FeedMsg) => this.events.feed(feedText(m)));
    room.onMessage(Msg.Result, (m: ResultMsg) => {
      this.result = m;
      this.events.result(m);
    });
  }

  detach() {
    this.room = null;
    this.resetRound();
  }

  /** 새 판을 시작하거나 대기실로 돌아갈 때 */
  resetRound() {
    this.myId = null;
    this.predReady = false;
    this.spectating = false;
    this.beacons = [];
    this.result = null;
    this.tracks.clear();
    this.pending = [];
    this.acc = 0;
    this.localAnimUntil = 0;
    this.punchReadyAt = 0;
    this.serverQueue = QUEUE_TARGET;
    this.lastIntent = { mx: 0, mz: 0, run: false, crouch: false };
    this.world.setBeaconsActivated([]);
  }

  /**
   * 내 캐릭터 지정. 판이 시작될 때와 재접속했을 때 온다.
   * 서버는 이 메시지를 캐릭터가 실린 상태 패치보다 먼저 보내므로, 위치는 패치나 첫 ack가 올 때 잡는다(predReady).
   */
  private onYou(m: YouMsg) {
    const newChar = this.myId !== m.id;
    this.myId = m.id;
    // 같은 캐릭터를 다시 알려 준 것(재접속)이면 관전 상태는 그대로 둔다. 탈락했으면 Dead가 따로 온다.
    if (newChar) this.spectating = false;
    this.predReady = false;
    this.newChar = newChar;
    this.pending = [];
    const e = this.room?.state.entities.get(m.id);
    if (e) this.initPred(dequantPos(e.x), dequantPos(e.z), dequantRot(e.r));
  }

  private initPred(x: number, z: number, rot: number) {
    this.pred = { x, z, rot };
    this.prev = { x, z, rot };
    this.offX = this.offZ = 0;
    if (this.newChar) {
      // 새 판: 캐릭터가 보는 방향 뒤에서 시작한다 (재접속이면 보던 시점을 그대로 둔다)
      this.yaw = rot;
      this.pitch = 0.22;
      this.newChar = false;
    }
    this.predReady = true;
  }

  private onPatch() {
    const st = this.room?.state;
    if (!st) return;
    const tick = st.tick;
    const fresh = tick !== this.lastTick;
    if (fresh) {
      this.lastTick = tick;
      this.syncClock(tick);
    }
    if (this.myId && !this.predReady) {
      const e = st.entities.get(this.myId);
      if (e) this.initPred(dequantPos(e.x), dequantPos(e.z), dequantRot(e.r));
    }
    const t = tick * TICK_MS;
    st.entities.forEach((e, id) => {
      let tr = this.tracks.get(id);
      if (!tr) {
        tr = {
          samples: [],
          pose: { x: 0, z: 0, rot: 0, anim: Anim.Idle, phase: Math.random() * 6, animStart: performance.now() },
          lastX: 0,
          lastZ: 0,
          fresh: true,
        };
        this.tracks.set(id, tr);
      } else if (!fresh) {
        // 같은 틱의 패치: 기록을 늘리지 않고 마지막 기록만 고친다.
        // 판이 끝나는 순간(마지막 주먹 → 결과)에는 틱이 멈춘 채로 쓰러짐·주먹 변화가 오기 때문에 버리면 안 된다.
        const lastS = tr.samples[tr.samples.length - 1];
        if (lastS) {
          lastS.x = dequantPos(e.x);
          lastS.z = dequantPos(e.z);
          lastS.r = dequantRot(e.r);
          lastS.a = e.a;
          return;
        }
      }
      const s = tr.samples.length >= MAX_SAMPLES ? tr.samples.shift()! : ({} as Sample);
      s.t = t;
      s.x = dequantPos(e.x);
      s.z = dequantPos(e.z);
      s.r = dequantRot(e.r);
      s.a = e.a;
      tr.samples.push(s);
    });
    for (const id of this.tracks.keys()) if (!st.entities.has(id)) this.tracks.delete(id);
  }

  /**
   * 패치 도착 시각으로 서버 시계와의 차이·흔들림을 추정한다.
   * 차이는 '가장 빨리 도착한 패치' 기준으로 잡는다: 패치는 최소 지연보다 빨리 올 수 없으므로 더 작은 값이 오면 바로 따르고,
   * 커지는 쪽(경로 변화·시계 오차)으로는 천천히만 움직인다. 그래서 백그라운드에서 돌아와 밀린 패치가 한꺼번에 와도
   * 가장 오래된 패치에 기준이 묶이지 않는다.
   */
  private syncClock(tick: number) {
    const off = performance.now() - tick * TICK_MS;
    if (!this.clockReady || Math.abs(off - this.clockOffset) > 1000) {
      // 처음이거나 오래 멈춰 있었으면 새로 맞춘다
      this.clockReady = true;
      this.clockOffset = off;
      this.clockJitter = 0;
      this.renderTime = 0;
      return;
    }
    const d = off - this.clockOffset;
    if (d < 0) {
      this.clockOffset = off;
    } else {
      this.clockOffset += d * 0.02;
      this.clockJitter += (d - this.clockJitter) * 0.1;
    }
  }

  /**
   * 연결이 잠깐 끊긴 동안에는 입력을 만들지 않는다. SDK가 끊긴 동안 보낸 메시지를 모았다가 재접속 뒤 한꺼번에 보내는데,
   * 그러면 서버 입력 대기열이 가득 차서 한동안 입력이 늦고 위치가 되돌려진다. (서버는 그동안 AI가 대신 조종한다)
   */
  setOnline(online: boolean) {
    this.online = online;
    this.acc = 0;
    this.pending = [];
    this.input.consumePunch();
    this.input.consumeInteract();
  }

  /** 탭이 다시 보일 때: 밀린 패치로 시계를 다시 맞추게 한다 */
  resyncClock() {
    this.clockReady = false;
  }

  // ─────────────────────────── 내 캐릭터 예측 ───────────────────────────

  private isBusyNow(now: number) {
    const own = this.ownState();
    return (own ? isBusy(own.a) : false) || now < this.localAnimUntil;
  }

  private fixedStep(now: number) {
    const room = this.room!;
    // 행동 중(주먹·신호탑·기절)에는 '멈춤'을 보낸다. 서버도 그동안 움직이지 않으니 예측과 결과가 어긋나지 않는다.
    const raw = this.isBusyNow(now)
      ? { mx: 0, mz: 0, run: false, crouch: this.input.crouch }
      : this.input.intent(this.yaw);
    const msg = encodeIntent(this.seq, raw);
    // 서버가 받는 것과 똑같이 풀어서 예측한다 (정수 양자화·방향 정규화까지 같게)
    const intent = decodeIntent(msg)!.intent;
    this.lastIntent = intent;
    this.prev.x = this.pred.x;
    this.prev.z = this.pred.z;
    this.prev.rot = this.pred.rot;
    stepBody(this.pred, intent, speedFor(intent, this.beacons.length), DT);
    this.pending.push({ s: this.seq, intent });
    if (this.pending.length > 60) this.pending.shift();
    room.send(Msg.Input, msg);
    this.seq++;
  }

  private reconcile(m: AckMsg) {
    const [s, x, z, r, q] = m;
    if (typeof q === "number") this.serverQueue += (q - this.serverQueue) * 0.1;
    if (!this.myId || this.spectating) return;
    if (!this.predReady) {
      this.initPred(x, z, r);
      return;
    }
    let n = 0;
    while (n < this.pending.length && this.pending[n].s <= s) n++;
    if (n) this.pending.splice(0, n);
    const b = this.scratch;
    b.x = x;
    b.z = z;
    b.rot = r;
    for (const p of this.pending) stepBody(b, p.intent, speedFor(p.intent, this.beacons.length), DT);
    const dx = b.x - this.pred.x;
    const dz = b.z - this.pred.z;
    if (Math.hypot(dx, dz) > 3) {
      this.pred = { ...b };
      this.prev = { ...b };
      this.offX = this.offZ = 0;
      return;
    }
    // 보정량은 화면에서 바로 튀지 않도록 오프셋으로 흡수했다가 서서히 줄인다
    this.pred.x = b.x;
    this.pred.z = b.z;
    this.pred.rot = b.rot;
    this.prev.x += dx;
    this.prev.z += dz;
    this.offX -= dx;
    this.offZ -= dz;
  }

  private handleActions(now: number) {
    const room = this.room!;
    const busy = this.isBusyNow(now);
    if (this.input.consumePunch() && !busy && now >= this.punchReadyAt) {
      room.send(Msg.Punch, { yaw: this.yaw });
      this.pred.rot = this.prev.rot = wrapAngle(this.yaw);
      this.punchReadyAt = now + RULES.punch.cooldown * 1000;
      this.setLocalAnim(Anim.Punch, now, RULES.punch.duration);
    }
    if (this.input.consumeInteract() && !busy && this.nearBeacon()) {
      room.send(Msg.Interact, {});
      this.setLocalAnim(Anim.Interact, now, RULES.beacon.interactSeconds);
    }
  }

  private setLocalAnim(anim: number, now: number, seconds: number) {
    this.localAnim = anim;
    this.localAnimUntil = now + seconds * 1000;
  }

  /** 아직 활성화하지 않은 신호탑 중 범위 안에 있는 것 */
  nearBeacon() {
    const r = RULES.beacon.radius - BEACON_PROMPT_MARGIN;
    return MAP.beacons.find((b) => !this.beacons.includes(b.id) && Math.hypot(b.x - this.pred.x, b.z - this.pred.z) <= r);
  }

  /** 내 캐릭터 애니메이션은 서버를 기다리지 않고 로컬 입력으로 정한다 (기절·사망은 서버 기준) */
  private ownAnim(now: number): number {
    const own = this.ownState();
    if (own && (own.a === Anim.Stunned || own.a === Anim.Dead)) return own.a;
    if (now < this.localAnimUntil) return this.localAnim;
    const i = this.lastIntent;
    const moving = isMoving(i);
    if (i.crouch) return moving ? Anim.CrouchWalk : Anim.CrouchIdle;
    if (!moving) return Anim.Idle;
    return i.run && canRun(this.beacons.length) ? Anim.Run : Anim.Walk;
  }

  ownState() {
    return this.myId ? this.room?.state.entities.get(this.myId) : undefined;
  }

  punchCooldownLeft(now: number) {
    return Math.max(0, this.punchReadyAt - now) / 1000;
  }

  /** 성능 정보(F3)용 네트워크 상태 */
  netStats() {
    return { delay: this.interpDelay, jitter: this.clockJitter, queue: this.serverQueue };
  }

  // ─────────────────────────────── 프레임 ───────────────────────────────

  /** dt는 초 단위(최대 0.25), now는 performance.now() */
  update(dt: number, now: number) {
    const [lx, ly] = this.input.consumeLook(dt);
    this.yaw = wrapAngle(this.yaw - lx);
    this.pitch = Math.min(1.1, Math.max(-0.45, this.pitch + ly));

    const phase = this.room?.state.phase ?? "";
    if (phase !== this.lastPhase) this.onPhaseChange(phase);

    const mine = !!this.myId && !this.spectating && this.predReady;
    const playingSelf = phase === "playing" && mine;
    // 결과 화면에서도 살아 있던 내 캐릭터는 예측 위치에 그대로 둔다(서버 위치로 바꾸면 살짝 뒤로 튄다)
    const drawSelf = (phase === "playing" || phase === "result") && mine;

    if (playingSelf && this.online) {
      this.handleActions(now);
      // 서버 대기열이 목표보다 길면 입력을 조금 천천히, 짧으면 조금 빨리 보낸다
      const scale = Math.min(1.06, Math.max(0.94, 1 + (QUEUE_TARGET - this.serverQueue) * 0.04));
      this.acc += dt * scale;
      let steps = 0;
      while (this.acc >= DT && steps < 5) {
        this.acc -= DT;
        this.fixedStep(now);
        steps++;
      }
      if (steps === 5) this.acc = 0;
      const decay = Math.exp(-dt * 12);
      this.offX *= decay;
      this.offZ *= decay;
    } else if ((phase === "playing" && this.spectating) || phase === "result") {
      // 관전·결과 화면: 자유 시점으로 둘러본다
      const i = this.input.intent(this.yaw);
      const sp = this.input.runHeld ? 16 : 8;
      const step = Math.min(dt, 0.1);
      this.spec.x = Math.max(-35, Math.min(35, this.spec.x + i.mx * sp * step));
      this.spec.z = Math.max(-35, Math.min(35, this.spec.z + i.mz * sp * step));
    }

    // 보간 시각: 추정한 서버 시각에서 흔들림만큼 늦춘다. 지연값은 천천히 바꿔서 움직임 속도가 튀지 않게 한다.
    const targetDelay = Math.min(INTERP_MAX_MS, Math.max(INTERP_MIN_MS, TICK_MS + 15 + this.clockJitter * 3));
    this.interpDelay += (targetDelay - this.interpDelay) * Math.min(1, dt * 0.5);
    let renderT = now - this.clockOffset - this.interpDelay;
    if (renderT < this.renderTime) renderT = this.renderTime; // 시간이 거꾸로 가지 않게
    this.renderTime = renderT;

    // 내 캐릭터 위치를 먼저 정해서 카메라를 옮긴 뒤, 그 카메라로 화면 밖 캐릭터를 걸러 낸다
    // (지난 프레임 카메라로 거르면 빠르게 돌 때 화면 가장자리 캐릭터가 한 프레임 늦게 나타난다)
    const myTrack = drawSelf ? this.tracks.get(this.myId!) : undefined;
    const selfPose = myTrack ? myTrack.pose : drawSelf ? this.selfFallback : null;
    if (selfPose) {
      const alpha = this.acc / DT;
      selfPose.x = lerp(this.prev.x, this.pred.x, alpha) + this.offX;
      selfPose.z = lerp(this.prev.z, this.pred.z, alpha) + this.offZ;
      selfPose.rot = lerpAngle(this.prev.rot, this.pred.rot, alpha);
      const anim = this.ownAnim(now);
      if (anim !== selfPose.anim) {
        selfPose.anim = anim;
        selfPose.animStart = now;
      }
    }
    this.updateCamera(Math.min(dt, 0.1), phase, playingSelf ? selfPose : null);

    this.crowd.begin(this.world.camera);
    for (const tr of this.tracks.values()) {
      const pose = tr.pose;
      if (tr !== myTrack) {
        if (!tr.samples.length) continue;
        const s = this.sampleAt(tr.samples, renderT);
        pose.x = s.x;
        pose.z = s.z;
        pose.rot = s.r;
        if (s.a !== pose.anim) {
          pose.anim = s.a;
          pose.animStart = now;
        }
      }
      const moved = Math.hypot(pose.x - tr.lastX, pose.z - tr.lastZ);
      if (!tr.fresh && moved < 2) {
        const stride = pose.anim === Anim.Run ? 1.9 : pose.anim === Anim.CrouchWalk ? 0.9 : 1.25;
        pose.phase += (moved / stride) * Math.PI * 2;
      }
      tr.fresh = false;
      tr.lastX = pose.x;
      tr.lastZ = pose.z;
      this.crowd.add(pose, now);
    }
    this.crowd.end();
  }

  /** 내 캐릭터의 서버 기록이 아직 없을 때(시작 직후 한두 프레임) 카메라 기준으로 쓰는 자리 */
  private selfFallback: Pose = { x: 0, z: 0, rot: 0, anim: Anim.Idle, phase: 0, animStart: 0 };

  private onPhaseChange(phase: string) {
    if (phase === "result" && !this.spectating) {
      // 살아남은 사람도 결과 화면에서는 자기 자리에서 자유 시점으로 둘러볼 수 있다
      const me = this.myId ? this.tracks.get(this.myId)?.pose : undefined;
      this.spec.set(me ? me.x : this.pred.x, 0, me ? me.z : this.pred.z);
      // 걷던 중이었어도 제자리에 선다 (막 시작한 주먹·신호탑 동작은 끝까지 보여 준다)
      this.lastIntent = { mx: 0, mz: 0, run: false, crouch: this.lastIntent.crouch };
    }
    this.lastPhase = phase;
  }

  // ─────────────────────────────── 카메라 ───────────────────────────────

  private updateCamera(dt: number, phase: string, selfPose: Pose | null) {
    let mode: CamMode;
    if (!phase || phase === "lobby") mode = "orbit";
    else if (selfPose) mode = "self";
    else if (this.spectating || phase === "result") mode = "free";
    else mode = this.camMode || "orbit"; // 게임은 시작했는데 내 캐릭터 정보가 아직 안 왔다: 지금 시점 유지

    if (mode !== this.camMode) {
      if (this.camMode) {
        // 이전 시점에서 새 시점으로 부드럽게 넘어간다
        this.fromPos.copy(this.camPos);
        this.fromLook.copy(this.camLook);
        this.blend = 0;
        this.blendDur = this.camMode === "orbit" ? 0.9 : 0.5;
      }
      this.camMode = mode;
      this.camSnap = true;
    }

    const want = this.wantPos;
    const look = this.wantLook;
    if (mode === "orbit") {
      // 대기 화면: 광장을 천천히 돈다
      this.orbit += dt * 0.08;
      want.set(Math.sin(this.orbit) * 34, 17, Math.cos(this.orbit) * 34);
      look.set(0, 1, 0);
    } else {
      const tx = selfPose ? selfPose.x : this.spec.x;
      const tz = selfPose ? selfPose.z : this.spec.z;
      const ty = mode === "self" ? EYE : SPEC_EYE;
      const cp = Math.cos(this.pitch);
      const dirX = Math.sin(this.yaw) * cp;
      const dirY = -Math.sin(this.pitch);
      const dirZ = Math.cos(this.yaw) * cp;
      const rx = -Math.cos(this.yaw);
      const rz = Math.sin(this.yaw);

      // 어깨 너머 시점: 오른쪽이 벽에 붙어 있으면 어깨 간격을 줄여 벽 속이 보이지 않게 한다
      let shoulderWant = SHOULDER;
      while (shoulderWant > 0 && cameraBlocked(tx + rx * shoulderWant, ty, tz + rz * shoulderWant)) shoulderWant -= 0.1;
      shoulderWant = Math.max(0, shoulderWant);
      // 벽 뒤로 카메라가 들어가지 않게 거리를 줄인다
      const sx0 = tx + rx * shoulderWant;
      const sz0 = tz + rz * shoulderWant;
      let distWant = CAM_DIST;
      for (let d = 0.4; d <= CAM_DIST; d += 0.1) {
        if (cameraBlocked(sx0 - dirX * d, ty - dirY * d, sz0 - dirZ * d)) {
          distWant = Math.max(CAM_MIN_DIST, d - 0.25);
          break;
        }
      }
      if (this.camSnap) {
        this.camDist = distWant;
        this.shoulder = shoulderWant;
        this.camSnap = false;
      } else {
        // 가까워질 때는 즉시(벽 속이 보이지 않게), 멀어질 때는 천천히(시점이 튀지 않게)
        const ease = 1 - Math.exp(-dt * 5);
        this.camDist = distWant < this.camDist ? distWant : this.camDist + (distWant - this.camDist) * ease;
        this.shoulder = shoulderWant < this.shoulder ? shoulderWant : this.shoulder + (shoulderWant - this.shoulder) * ease;
      }
      const sx = tx + rx * this.shoulder;
      const sz = tz + rz * this.shoulder;
      want.set(sx - dirX * this.camDist, Math.max(0.3, ty - dirY * this.camDist), sz - dirZ * this.camDist);
      look.set(sx + dirX, ty + dirY, sz + dirZ);
    }

    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + dt / this.blendDur);
      const k = this.blend * this.blend * (3 - 2 * this.blend);
      this.camPos.lerpVectors(this.fromPos, want, k);
      this.camLook.lerpVectors(this.fromLook, look, k);
    } else {
      this.camPos.copy(want);
      this.camLook.copy(look);
    }
    const cam = this.world.camera;
    cam.position.copy(this.camPos);
    cam.lookAt(this.camLook);
    cam.updateMatrixWorld();
  }

  private sampleAt(s: Sample[], t: number): Sample {
    const last = s[s.length - 1];
    if (t >= last.t) return last;
    if (t <= s[0].t) return s[0];
    for (let i = s.length - 1; i > 0; i--) {
      const a = s[i - 1];
      if (a.t <= t) {
        const b = s[i];
        const k = (t - a.t) / Math.max(1, b.t - a.t);
        const o = this.tmp;
        o.x = lerp(a.x, b.x, k);
        o.z = lerp(a.z, b.z, k);
        o.r = lerpAngle(a.r, b.r, k);
        o.a = k < 0.5 ? a.a : b.a;
        return o;
      }
    }
    return last;
  }

  /** 결과 화면에서 이름표를 띄울 화면 좌표 */
  revealLabels(): { name: string; alive: boolean; x: number; y: number }[] {
    if (!this.result) return [];
    const cam = this.world.camera;
    const w = this.world.viewWidth;
    const h = this.world.viewHeight;
    const out: { name: string; alive: boolean; x: number; y: number }[] = [];
    for (const r of this.result.reveal) {
      const tr = this.tracks.get(r.id);
      if (!tr) continue;
      this.labelPos.set(tr.pose.x, r.alive ? 2.15 : 0.7, tr.pose.z).project(cam);
      if (this.labelPos.z > 1) continue;
      out.push({ name: r.name, alive: r.alive, x: (this.labelPos.x * 0.5 + 0.5) * w, y: (-this.labelPos.y * 0.5 + 0.5) * h });
    }
    return out;
  }
}

/** 카메라가 이 지점에 있으면 무언가에 파묻히는지 (벽·노점·나무 잎·분수 기둥·덤불) */
function cameraBlocked(x: number, y: number, z: number): boolean {
  // 바깥 담장 너머 (담장 높이 아래)
  if (y < 2.7 && (Math.abs(x) > MAP_HALF + 0.9 || Math.abs(z) > MAP_HALF + 0.9)) return true;
  for (const s of MAP.solids) {
    if (s.kind === "circle" && s.look === "tree") {
      // 원뿔 두 개로 된 잎 부분은 충돌 반지름보다 훨씬 넓다
      if (y > 4.6) continue;
      const canopy = Math.max(
        y >= 1.4 && y <= 3.8 ? (1.5 * (3.8 - y)) / 2.4 : 0,
        y >= 2.7 && y <= 4.5 ? (1.1 * (4.5 - y)) / 1.8 : 0,
      );
      if (Math.hypot(x - s.x, z - s.z) < Math.max(s.r, canopy) + CAM_RADIUS) return true;
      continue;
    }
    if (s.kind === "circle" && s.look === "fountain" && y < 2.15 && Math.hypot(x - s.x, z - s.z) < 0.5 + CAM_RADIUS) {
      return true; // 분수 가운데 기둥
    }
    if (y > s.h + 0.25) continue;
    if (distToSolid(s, x, z) < CAM_RADIUS) return true;
  }
  if (y < 1.3) for (const b of MAP.bushes) if (Math.hypot(x - b.x, z - b.z) < b.r) return true;
  return false;
}

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const lerpAngle = (a: number, b: number, k: number) => wrapAngle(a + wrapAngle(b - a) * k);

function feedText(m: FeedMsg): string {
  switch (m.kind) {
    case "eliminated":
      return `플레이어 한 명이 탈락했어요 · 남은 플레이어 ${m.remaining}명`;
    case "beacon":
      return `누군가 신호탑을 활성화했어요 (${m.count}/${MAP.beacons.length})`;
    case "thinning":
      return "시간 종료! 인파가 흩어지기 시작해요";
    case "info":
      return m.text;
  }
}
