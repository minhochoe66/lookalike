/**
 * 게임 화면 로직: 서버 상태 보간, 내 캐릭터 예측·보정, 카메라, 캐릭터 렌더링.
 *
 * - 다른 캐릭터: 서버 패치를 받은 시각과 함께 저장했다가 100ms 늦게 보간해서 그린다.
 * - 내 캐릭터: 서버와 같은 stepBody를 같은 고정 간격으로 돌려 즉시 움직이고,
 *   서버가 보낸 확인값(ack)에서 아직 처리 안 된 입력을 다시 적용해 오차를 바로잡는다.
 */
import * as THREE from "three";
import {
  Anim,
  DT,
  MAP,
  Msg,
  RULES,
  canRun,
  dequantPos,
  dequantRot,
  encodeIntent,
  isBusy,
  isFree,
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

const INTERP_DELAY_MS = 100;
const MAX_SAMPLES = 10;
const CAM_DIST = 4.2;
const SHOULDER = 0.5;
const EYE = 1.45;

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
  private offX = 0;
  private offZ = 0;
  private pending: { s: number; intent: Intent; busy: boolean }[] = [];
  private seq = 0;
  private acc = 0;
  private lastIntent: Intent = { mx: 0, mz: 0, run: false, crouch: false };
  private localAnim: number = Anim.Idle;
  private localAnimUntil = 0;
  private punchReadyAt = 0;
  private spec = new THREE.Vector3();
  private orbit = 0;
  private tmp: Sample = { t: 0, x: 0, z: 0, r: 0, a: 0 };
  private labelPos = new THREE.Vector3();

  constructor(
    private world: World,
    private crowd: Crowd,
    private input: Input,
    private events: GameEvents,
  ) {}

  attach(room: GameRoom) {
    this.room = room;
    this.resetRound();
    room.onStateChange(() => this.onPatch());
    room.onMessage(Msg.You, (m: YouMsg) => this.onYou(m));
    room.onMessage(Msg.Ack, (m: AckMsg) => this.reconcile(m));
    room.onMessage(Msg.Progress, (m: ProgressMsg) => {
      this.beacons = m.beacons;
      this.world.setBeaconsActivated(m.beacons);
    });
    room.onMessage(Msg.Dead, () => {
      this.spectating = true;
      this.spec.set(this.pred.x, 0, this.pred.z);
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
    this.spectating = false;
    this.beacons = [];
    this.result = null;
    this.tracks.clear();
    this.pending = [];
    this.acc = 0;
    this.world.setBeaconsActivated([]);
  }

  private onYou(m: YouMsg) {
    this.myId = m.id;
    this.spectating = false;
    const e = this.room?.state.entities.get(m.id);
    if (e) {
      this.pred = { x: dequantPos(e.x), z: dequantPos(e.z), rot: dequantRot(e.r) };
      this.prev = { ...this.pred };
      this.yaw = this.pred.rot;
    }
    this.offX = this.offZ = 0;
    this.pending = [];
  }

  private onPatch() {
    const st = this.room?.state;
    if (!st) return;
    const t = performance.now();
    st.entities.forEach((e, id) => {
      let tr = this.tracks.get(id);
      if (!tr) {
        tr = {
          samples: [],
          pose: { x: 0, z: 0, rot: 0, anim: Anim.Idle, phase: Math.random() * 6, animStart: t },
          lastX: 0,
          lastZ: 0,
          fresh: true,
        };
        this.tracks.set(id, tr);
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

  // ─────────────────────────── 내 캐릭터 예측 ───────────────────────────

  private fixedStep(now: number) {
    const room = this.room!;
    const own = room.state.entities.get(this.myId!);
    const busy = (own ? isBusy(own.a) : false) || now < this.localAnimUntil;
    const intent = this.input.intent(this.yaw);
    this.lastIntent = intent;
    this.prev.x = this.pred.x;
    this.prev.z = this.pred.z;
    this.prev.rot = this.pred.rot;
    if (!busy) stepBody(this.pred, intent, speedFor(intent, this.beacons.length), DT);
    this.pending.push({ s: this.seq, intent, busy });
    if (this.pending.length > 60) this.pending.shift();
    room.send(Msg.Input, encodeIntent(this.seq, intent));
    this.seq++;
  }

  private reconcile([s, x, z, r]: AckMsg) {
    if (!this.myId || this.spectating) return;
    this.pending = this.pending.filter((p) => p.s > s);
    const b: Body = { x, z, rot: r };
    for (const p of this.pending) if (!p.busy) stepBody(b, p.intent, speedFor(p.intent, this.beacons.length), DT);
    const dx = b.x - this.pred.x;
    const dz = b.z - this.pred.z;
    if (Math.hypot(dx, dz) > 3) {
      this.pred = b;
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
    const own = room.state.entities.get(this.myId!);
    const busy = (own ? isBusy(own.a) : false) || now < this.localAnimUntil;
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
    return MAP.beacons.find(
      (b) => !this.beacons.includes(b.id) && Math.hypot(b.x - this.pred.x, b.z - this.pred.z) <= RULES.beacon.radius,
    );
  }

  /** 내 캐릭터 애니메이션은 서버를 기다리지 않고 로컬 입력으로 정한다 (기절·사망은 서버 기준) */
  private ownAnim(now: number): number {
    const own = this.room?.state.entities.get(this.myId!);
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

  // ─────────────────────────────── 프레임 ───────────────────────────────

  update(dt: number, now: number) {
    const [lx, ly] = this.input.consumeLook();
    this.yaw = wrapAngle(this.yaw - lx);
    this.pitch = Math.min(1.1, Math.max(-0.45, this.pitch + ly));

    const phase = this.room?.state.phase;
    const playingSelf = phase === "playing" && !!this.myId && !this.spectating;

    if (playingSelf) {
      this.handleActions(now);
      this.acc += dt;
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
    } else if (phase === "playing" && this.spectating) {
      const i = this.input.intent(this.yaw);
      const sp = this.input.isDown("ShiftLeft") ? 16 : 8;
      this.spec.x = Math.max(-35, Math.min(35, this.spec.x + i.mx * sp * dt));
      this.spec.z = Math.max(-35, Math.min(35, this.spec.z + i.mz * sp * dt));
    }

    // 캐릭터 그리기
    const alpha = this.acc / DT;
    const renderT = now - INTERP_DELAY_MS;
    this.crowd.begin(this.world.camera);
    for (const [id, tr] of this.tracks) {
      const pose = tr.pose;
      let anim: number;
      if (playingSelf && id === this.myId) {
        pose.x = lerp(this.prev.x, this.pred.x, alpha) + this.offX;
        pose.z = lerp(this.prev.z, this.pred.z, alpha) + this.offZ;
        pose.rot = lerpAngle(this.prev.rot, this.pred.rot, alpha);
        anim = this.ownAnim(now);
      } else {
        const s = this.sampleAt(tr.samples, renderT);
        pose.x = s.x;
        pose.z = s.z;
        pose.rot = s.r;
        anim = s.a;
      }
      if (anim !== pose.anim) {
        pose.anim = anim;
        pose.animStart = now;
      }
      const moved = Math.hypot(pose.x - tr.lastX, pose.z - tr.lastZ);
      if (!tr.fresh && moved < 2) {
        const stride = anim === Anim.Run ? 1.9 : anim === Anim.CrouchWalk ? 0.9 : 1.25;
        pose.phase += (moved / stride) * Math.PI * 2;
      }
      tr.fresh = false;
      tr.lastX = pose.x;
      tr.lastZ = pose.z;
      this.crowd.add(pose, now);
    }
    this.crowd.end();

    this.updateCamera(dt, phase, playingSelf);
  }

  private updateCamera(dt: number, phase: string | undefined, playingSelf: boolean) {
    const cam = this.world.camera;
    if (!phase || phase === "lobby") {
      // 대기 화면: 광장을 천천히 돈다
      this.orbit += dt * 0.08;
      cam.position.set(Math.sin(this.orbit) * 34, 17, Math.cos(this.orbit) * 34);
      cam.lookAt(0, 1, 0);
      return;
    }
    let tx: number;
    let tz: number;
    if (playingSelf) {
      const me = this.tracks.get(this.myId!)?.pose;
      tx = me ? me.x : this.pred.x;
      tz = me ? me.z : this.pred.z;
    } else {
      tx = this.spec.x;
      tz = this.spec.z;
    }
    const ty = this.spectating ? 1.8 : EYE;
    const cp = Math.cos(this.pitch);
    const dirX = Math.sin(this.yaw) * cp;
    const dirY = -Math.sin(this.pitch);
    const dirZ = Math.cos(this.yaw) * cp;
    const sx = tx - Math.cos(this.yaw) * SHOULDER;
    const sz = tz + Math.sin(this.yaw) * SHOULDER;
    // 벽 뒤로 카메라가 들어가지 않게 거리를 줄인다
    let dist = CAM_DIST;
    for (let d = 0.6; d <= CAM_DIST; d += 0.25) {
      const px = sx - dirX * d;
      const pz = sz - dirZ * d;
      if (ty - dirY * d < 2.5 && !isFree(px, pz, 0.15)) {
        dist = Math.max(0.4, d - 0.3);
        break;
      }
    }
    cam.position.set(sx - dirX * dist, Math.max(0.3, ty - dirY * dist), sz - dirZ * dist);
    cam.lookAt(sx + dirX, ty + dirY, sz + dirZ);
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
    const out: { name: string; alive: boolean; x: number; y: number }[] = [];
    for (const r of this.result.reveal) {
      const tr = this.tracks.get(r.id);
      if (!tr) continue;
      this.labelPos.set(tr.pose.x, r.alive ? 2.15 : 0.7, tr.pose.z).project(cam);
      if (this.labelPos.z > 1) continue;
      out.push({
        name: r.name,
        alive: r.alive,
        x: (this.labelPos.x * 0.5 + 0.5) * window.innerWidth,
        y: (-this.labelPos.y * 0.5 + 0.5) * window.innerHeight,
      });
    }
    return out;
  }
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
