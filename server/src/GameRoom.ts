import { Room, type Client } from "@colyseus/core";
import {
  Anim,
  DT,
  IDLE_INTENT,
  MAP,
  MAP_HALF,
  Msg,
  RULES,
  TICK_MS,
  canRun,
  decodeIntent,
  isFree,
  quantPos,
  quantRot,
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
import { Entity, GameState, Player } from "./state";
import { NpcBrain } from "./npc";
import { allocateCode, randomEntityId, releaseCode } from "./roomCodes";

/** 서버 내부 캐릭터 상태. 이 객체는 클라이언트로 전송되지 않는다. */
interface Sim {
  id: string;
  body: Body;
  entity: Entity;
  alive: boolean;
  /** 이 캐릭터의 주인(플레이어 sessionId). NPC면 null */
  owner: string | null;
  ownerName: string | null;
  /** 주인이 접속해서 직접 조종 중인지. false면 brain이 조종 */
  controlled: boolean;
  forfeited: boolean;
  brain: NpcBrain | null;
  queue: { seq: number; intent: Intent }[];
  lastQueuedSeq: number;
  lastSeq: number;
  lastIntent: Intent;
  starve: number;
  beacons: Set<number>;
  /** 켜는 중인 신호탑. 동작(busyUntil)이 끝날 때까지 살아 있어야 진행도에 들어간다 */
  pendingBeacon: number | null;
  busyUntil: number;
  busyAnim: number;
  stunUntil: number;
  punchReadyAt: number;
}

interface JoinOptions {
  name?: unknown;
}

const MIN_PLAYERS = Number(process.env.MIN_PLAYERS ?? RULES.minPlayers);
const INPUT_QUEUE_MAX = 6;
const COS_PUNCH = Math.cos((RULES.punch.halfAngleDeg * Math.PI) / 180);

export class GameRoom extends Room<{ state: GameState }> {
  maxClients = RULES.maxPlayers;
  state = new GameState();

  private sims = new Map<string, Sim>();
  private bySession = new Map<string, Sim>();
  private joinOrder: string[] = [];
  private now = 0;
  private timeLeft = 0;
  private thinAcc = 0;
  private thinningAnnounced = false;
  private startedWith = 0;
  private loopTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  onCreate() {
    this.roomId = allocateCode();
    this.state.code = this.roomId;
    this.state.phase = "lobby";
    this.state.minPlayers = MIN_PLAYERS;
    this.state.tick = 0; // 스키마 필드는 기본값이 없어서(undefined) ++ 하면 NaN이 된다
    this.state.timeLeft = 0;
    this.state.alivePlayers = 0;
    this.setPrivate(true); // 코드로만 들어올 수 있다 (공개 목록에 안 나옴)
    // 상태 패치는 자동 타이머 대신 틱이 끝날 때마다 직접 보낸다(tick 참고)
    this.patchRate = null;
    this.startLoop();

    this.onMessage(Msg.Input, (client, m: unknown) => this.handleInput(client, m));
    this.onMessage(Msg.Punch, (client, m: unknown) => this.handlePunch(client, m));
    this.onMessage(Msg.Interact, (client) => this.handleInteract(client));
    this.onMessage(Msg.Start, (client) => this.handleStart(client));
    this.onMessage(Msg.Sync, (client) => this.sendPrivateState(client));
  }

  /** 내 캐릭터 ID·신호탑 진행도·탈락 여부를 본인에게만 보낸다 */
  private sendPrivateState(client: Client) {
    const sim = this.bySession.get(client.sessionId);
    if (!sim || this.state.phase === "lobby") return;
    client.send(Msg.You, { id: sim.id } satisfies YouMsg);
    client.send(Msg.Progress, { beacons: [...sim.beacons] } satisfies ProgressMsg);
    if (!sim.alive || sim.forfeited) client.send(Msg.Dead, {});
  }

  onJoin(client: Client, options?: JoinOptions) {
    if (this.state.phase !== "lobby") throw new Error("게임이 이미 진행 중이에요.");
    const p = new Player();
    p.name = this.uniqueName(sanitizeName(options?.name));
    p.host = this.state.players.size === 0;
    p.connected = true;
    this.state.players.set(client.sessionId, p);
    this.joinOrder.push(client.sessionId);
  }

  onDrop(client: Client) {
    const p = this.state.players.get(client.sessionId);
    if (p) p.connected = false;
    const sim = this.bySession.get(client.sessionId);
    if (sim && sim.alive && sim.controlled) {
      // 캐릭터가 갑자기 멈추면 정체가 드러나므로 AI가 이어서 조종한다
      sim.controlled = false;
      sim.brain = new NpcBrain(this.now);
      sim.queue.length = 0;
    }
    this.allowReconnection(client, RULES.reconnectSeconds).catch(() => {});
  }

  onReconnect(client: Client) {
    const p = this.state.players.get(client.sessionId);
    if (p) p.connected = true;
    const sim = this.bySession.get(client.sessionId);
    if (!sim || this.state.phase === "lobby") return;
    this.sendPrivateState(client);
    if (!sim.alive || sim.forfeited) return;
    sim.controlled = true;
    sim.brain = null;
    sim.queue.length = 0;
    sim.lastQueuedSeq = -1;
    sim.lastIntent = IDLE_INTENT;
  }

  onLeave(client: Client) {
    const sid = client.sessionId;
    const wasHost = this.state.players.get(sid)?.host;
    this.state.players.delete(sid);
    this.joinOrder = this.joinOrder.filter((s) => s !== sid);
    if (wasHost && this.joinOrder.length) {
      const next = this.state.players.get(this.joinOrder[0]);
      if (next) next.host = true;
    }
    const sim = this.bySession.get(sid);
    this.bySession.delete(sid);
    if (sim && this.state.phase === "playing") {
      // 기권: 캐릭터는 NPC로 계속 남는다
      sim.forfeited = true;
      sim.controlled = false;
      if (sim.alive && !sim.brain) sim.brain = new NpcBrain(this.now);
      this.updateAlive();
      this.checkEnd();
    }
  }

  onDispose() {
    this.disposed = true;
    clearTimeout(this.loopTimer);
    releaseCode(this.roomId);
  }

  /**
   * 누적 오차 없는 고정 간격 루프.
   * setInterval은 매번 1ms 안팎씩 늦어지는 게 쌓여서 실제 틱이 20Hz보다 느려진다. 그러면 정확히 20Hz로 오는
   * 클라이언트 입력이 서버 대기열에 계속 쌓여 입력 지연이 늘어난다. 그래서 시작 시각 기준으로 다음 틱 시각을 계산한다.
   */
  private startLoop() {
    let start = performance.now();
    let count = 0;
    const run = () => {
      try {
        const now = performance.now();
        let due = Math.floor((now - start) / TICK_MS) - count;
        if (due > 4) {
          // 서버가 오래 멈췄다면 밀린 틱을 몰아서 돌리지 않고(순간이동처럼 보임) 기준 시각을 다시 잡는다
          start = now - TICK_MS;
          count = 0;
          due = 1;
        }
        for (; due > 0; due--) {
          count++;
          this.clock.tick(); // clock.setTimeout(결과 → 대기실 복귀)이 이 시계로 돈다
          this.tick();
        }
      } finally {
        // 한 틱에서 예외가 나도 방 전체가 멈추지 않게 다음 틱은 항상 예약한다
        if (!this.disposed) {
          this.loopTimer = setTimeout(run, Math.max(1, start + (count + 1) * TICK_MS - performance.now()));
        }
      }
    };
    this.loopTimer = setTimeout(run, TICK_MS);
  }

  // ───────────────────────────── 게임 진행 ─────────────────────────────

  private handleStart(client: Client) {
    const p = this.state.players.get(client.sessionId);
    if (!p?.host || this.state.phase !== "lobby") return;
    const ready = [...this.state.players.entries()].filter(([, pl]) => pl.connected);
    if (ready.length < MIN_PLAYERS) {
      client.send(Msg.Feed, { kind: "info", text: `최소 ${MIN_PLAYERS}명이 필요해요.` } satisfies FeedMsg);
      return;
    }
    this.startGame(ready.map(([sid]) => sid));
  }

  private startGame(sessionIds: string[]) {
    this.resetWorld();
    this.now = 0;
    this.timeLeft = RULES.roundSeconds;
    this.thinAcc = 0;
    this.thinningAnnounced = false;
    this.startedWith = sessionIds.length;

    // 플레이어와 NPC를 섞은 순서로 등록한다 (등록 순서로 구분되지 않게)
    const owners: (string | null)[] = [...sessionIds, ...Array<null>(RULES.npcCount).fill(null)];
    shuffle(owners);
    const spawns: { x: number; z: number }[] = [];
    const playerSpawns: { x: number; z: number }[] = [];
    for (const owner of owners) {
      const pos = randomSpawn(spawns, owner ? playerSpawns : null);
      spawns.push(pos);
      if (owner) playerSpawns.push(pos);
      let id = randomEntityId();
      while (this.sims.has(id)) id = randomEntityId();
      const sim: Sim = {
        id,
        body: { x: pos.x, z: pos.z, rot: wrapAngle(Math.random() * Math.PI * 2) },
        entity: new Entity(),
        alive: true,
        owner,
        ownerName: owner ? (this.state.players.get(owner)?.name ?? "?") : null,
        controlled: owner !== null,
        forfeited: false,
        brain: owner ? null : new NpcBrain(0),
        queue: [],
        lastQueuedSeq: -1,
        lastSeq: -1,
        lastIntent: IDLE_INTENT,
        starve: 0,
        beacons: new Set(),
        pendingBeacon: null,
        busyUntil: 0,
        busyAnim: Anim.Idle,
        stunUntil: 0,
        punchReadyAt: 0,
      };
      this.writeEntity(sim, Anim.Idle);
      this.sims.set(id, sim);
      this.state.entities.set(id, sim.entity);
      if (owner) this.bySession.set(owner, sim);
    }

    this.state.phase = "playing";
    this.state.timeLeft = this.timeLeft;
    this.updateAlive();
    this.lock();
    for (const client of this.clients) {
      const sim = this.bySession.get(client.sessionId);
      if (!sim) continue;
      client.send(Msg.You, { id: sim.id } satisfies YouMsg);
      client.send(Msg.Progress, { beacons: [] } satisfies ProgressMsg);
    }
  }

  /**
   * 패치 전송을 시뮬레이션과 같은 박자에 묶는다. 타이머 두 개가 따로 돌면 둘의 위상이 어긋나면서
   * 패치 하나에 0틱 또는 2틱 분량의 이동이 실리고, 클라이언트에서는 캐릭터가 멈칫하다 튀어 보인다.
   */
  private tick() {
    if (this.state.phase === "playing") this.simulate();
    this.broadcastPatch();
  }

  private simulate() {
    this.now += DT;
    this.state.tick++;

    // 제한 시간이 끝나면 NPC가 한 명씩 사라진다
    this.timeLeft = Math.max(0, this.timeLeft - DT);
    const shown = Math.ceil(this.timeLeft);
    if (this.state.timeLeft !== shown) this.state.timeLeft = shown;
    if (this.timeLeft === 0) {
      if (!this.thinningAnnounced) {
        this.thinningAnnounced = true;
        this.broadcast(Msg.Feed, { kind: "thinning" } satisfies FeedMsg);
      }
      this.thinAcc += DT;
      if (this.thinAcc >= RULES.thinOutEverySec) {
        this.thinAcc = 0;
        this.removeRandomNpc();
      }
    }

    for (const sim of this.sims.values()) {
      if (!sim.alive) continue;
      if (sim.pendingBeacon !== null && this.now >= sim.busyUntil) {
        this.completeBeacon(sim, sim.pendingBeacon);
        if (this.state.phase !== "playing") return;
      }

      let intent: Intent;
      if (sim.controlled) {
        // 입력은 틱마다 정확히 하나만 처리한다: 이동 폭이 NPC와 같게 유지되고 스피드핵도 막힌다
        const next = sim.queue.shift();
        if (next) {
          sim.lastIntent = next.intent;
          sim.lastSeq = next.seq;
          sim.starve = 0;
        } else if (++sim.starve > 5) {
          sim.lastIntent = IDLE_INTENT;
        }
        intent = sim.lastIntent;
      } else {
        intent = sim.brain ? sim.brain.think(sim.body, this.now) : IDLE_INTENT;
      }

      let anim: number;
      if (this.now < sim.busyUntil) anim = sim.busyAnim;
      else if (this.now < sim.stunUntil) anim = Anim.Stunned;
      else {
        const beacons = sim.beacons.size;
        const moved = stepBody(sim.body, intent, speedFor(intent, beacons), DT);
        anim = locomotionAnim(intent, moved, beacons);
      }
      this.writeEntity(sim, anim);
    }

    for (const client of this.clients) {
      const sim = this.bySession.get(client.sessionId);
      if (!sim || !sim.controlled) continue;
      const ack: AckMsg = [sim.lastSeq, sim.body.x, sim.body.z, sim.body.rot, sim.queue.length];
      client.send(Msg.Ack, ack);
    }
  }

  private handleInput(client: Client, m: unknown) {
    const sim = this.bySession.get(client.sessionId);
    if (!sim || !sim.controlled || !sim.alive) return;
    const d = decodeIntent(m);
    if (!d || d.seq <= sim.lastQueuedSeq) return;
    sim.lastQueuedSeq = d.seq;
    sim.queue.push({ seq: d.seq, intent: d.intent });
    if (sim.queue.length > INPUT_QUEUE_MAX) sim.queue.splice(0, sim.queue.length - INPUT_QUEUE_MAX);
  }

  private handlePunch(client: Client, m: unknown) {
    const sim = this.bySession.get(client.sessionId);
    if (!sim || !sim.controlled || !sim.alive || this.state.phase !== "playing") return;
    if (this.now < sim.busyUntil || this.now < sim.stunUntil || this.now < sim.punchReadyAt) return;
    const yaw = Number((m as { yaw?: unknown } | null)?.yaw);
    if (!Number.isFinite(yaw)) return;

    sim.body.rot = wrapAngle(yaw);
    sim.busyUntil = this.now + RULES.punch.duration;
    sim.busyAnim = Anim.Punch;
    sim.punchReadyAt = this.now + RULES.punch.cooldown;
    this.writeEntity(sim, Anim.Punch);

    const target = this.findPunchTarget(sim);
    if (!target) return;
    if (target.owner === null) sim.stunUntil = sim.busyUntil + RULES.punch.npcKillStun;
    this.kill(target);
  }

  private findPunchTarget(attacker: Sim): Sim | null {
    const fx = Math.sin(attacker.body.rot);
    const fz = Math.cos(attacker.body.rot);
    let best: Sim | null = null;
    let bestDist = Infinity;
    for (const s of this.sims.values()) {
      if (s === attacker || !s.alive) continue;
      const dx = s.body.x - attacker.body.x;
      const dz = s.body.z - attacker.body.z;
      const dist = Math.hypot(dx, dz);
      if (dist > RULES.punch.range || dist < 1e-6) continue;
      if ((dx * fx + dz * fz) / dist < COS_PUNCH) continue;
      if (dist < bestDist) {
        best = s;
        bestDist = dist;
      }
    }
    return best;
  }

  private kill(target: Sim) {
    target.alive = false;
    target.pendingBeacon = null;
    target.brain = null;
    target.queue.length = 0;
    this.writeEntity(target, Anim.Dead);
    if (!target.owner || target.forfeited) return;

    this.clients.find((c) => c.sessionId === target.owner)?.send(Msg.Dead, {});
    this.updateAlive();
    this.broadcast(Msg.Feed, { kind: "eliminated", remaining: this.state.alivePlayers } satisfies FeedMsg);
    this.checkEnd();
  }

  private handleInteract(client: Client) {
    const sim = this.bySession.get(client.sessionId);
    if (!sim || !sim.controlled || !sim.alive || this.state.phase !== "playing") return;
    if (this.now < sim.busyUntil || this.now < sim.stunUntil) return;
    const beacon = MAP.beacons.find(
      (b) => !sim.beacons.has(b.id) && Math.hypot(b.x - sim.body.x, b.z - sim.body.z) <= RULES.beacon.radius,
    );
    if (!beacon) return;

    // 켜는 동작을 끝까지 버텨야 켜진다. 도중에 맞으면 무효라서, 지키는 쪽이 마지막 신호탑에서도 막을 수 있다
    sim.pendingBeacon = beacon.id;
    sim.busyUntil = this.now + RULES.beacon.interactSeconds;
    sim.busyAnim = Anim.Interact;
    this.writeEntity(sim, Anim.Interact);
  }

  private completeBeacon(sim: Sim, beaconId: number) {
    sim.pendingBeacon = null;
    sim.beacons.add(beaconId);
    this.clients
      .find((c) => c.sessionId === sim.owner)
      ?.send(Msg.Progress, { beacons: [...sim.beacons] } satisfies ProgressMsg);
    // 위치는 알리지 않고 진행도만 알린다
    this.broadcast(Msg.Feed, { kind: "beacon", count: sim.beacons.size } satisfies FeedMsg);
    if (sim.beacons.size >= MAP.beacons.length) this.endGame(sim.ownerName, "beacons");
  }

  private removeRandomNpc() {
    const npcs = [...this.sims.values()].filter((s) => s.alive && s.owner === null);
    if (!npcs.length) return;
    const s = npcs[Math.floor(Math.random() * npcs.length)];
    this.sims.delete(s.id);
    this.state.entities.delete(s.id);
  }

  private updateAlive() {
    let n = 0;
    for (const s of this.sims.values()) if (s.owner && s.alive && !s.forfeited) n++;
    this.state.alivePlayers = n;
  }

  private checkEnd() {
    if (this.state.phase !== "playing") return;
    const alive = [...this.sims.values()].filter((s) => s.owner && s.alive && !s.forfeited);
    // 혼자 시작한 개발용 판은 전원 탈락했을 때만 끝난다
    const threshold = this.startedWith >= 2 ? 1 : 0;
    if (alive.length > threshold) return;
    if (alive.length === 1) this.endGame(alive[0].ownerName, "last");
    else this.endGame(null, "draw");
  }

  private endGame(winner: string | null, reason: ResultMsg["reason"]) {
    if (this.state.phase !== "playing") return;
    this.state.phase = "result";
    const reveal = [...this.sims.values()]
      .filter((s) => s.owner !== null)
      .map((s) => ({ id: s.id, name: s.ownerName ?? "?", alive: s.alive && !s.forfeited }));
    this.broadcast(Msg.Result, { winner, reason, reveal } satisfies ResultMsg);
    this.clock.setTimeout(() => this.backToLobby(), RULES.resultSeconds * 1000);
  }

  private backToLobby() {
    this.resetWorld();
    this.state.phase = "lobby";
    this.state.timeLeft = 0;
    this.state.alivePlayers = 0;
    this.unlock();
  }

  private resetWorld() {
    this.sims.clear();
    this.bySession.clear();
    this.state.entities.clear();
  }

  private writeEntity(sim: Sim, anim: number) {
    const e = sim.entity;
    const x = quantPos(sim.body.x);
    const z = quantPos(sim.body.z);
    const r = quantRot(sim.body.rot);
    // 값이 바뀐 필드만 대입해서 델타 패치를 최소화한다
    if (e.x !== x) e.x = x;
    if (e.z !== z) e.z = z;
    if (e.r !== r) e.r = r;
    if (e.a !== anim) e.a = anim;
  }

  private uniqueName(base: string): string {
    const taken = new Set([...this.state.players.values()].map((p) => p.name));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
  }
}

function locomotionAnim(intent: Intent, moved: number, beacons: number): number {
  const moving = moved > 0.001;
  if (intent.crouch) return moving ? Anim.CrouchWalk : Anim.CrouchIdle;
  if (!moving) return Anim.Idle;
  return intent.run && canRun(beacons) ? Anim.Run : Anim.Walk;
}

function sanitizeName(raw: unknown): string {
  const s = typeof raw === "string" ? raw.replace(/[\u0000-\u001f<>]/g, "").trim() : "";
  return (s || "플레이어").slice(0, RULES.nicknameMaxLength);
}

function shuffle<T>(a: T[]) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
}

const SPAWN_MIN_FROM_BEACON = 5;
const SPAWN_MIN_BETWEEN_PLAYERS = 10;

/**
 * 스폰 위치. 신호탑 근처 금지는 NPC에도 똑같이 적용해서 시작 위치로 플레이어를 가려낼 수 없게 한다.
 * 플레이어끼리는 서로 떨어뜨려서 시작하자마자 붙어 있는 일이 없게 한다.
 */
function randomSpawn(taken: { x: number; z: number }[], players: { x: number; z: number }[] | null) {
  for (let k = 0; k < 400; k++) {
    const x = (Math.random() * 2 - 1) * (MAP_HALF - 2);
    const z = (Math.random() * 2 - 1) * (MAP_HALF - 2);
    if (!isFree(x, z, 0.6)) continue;
    if (MAP.beacons.some((b) => Math.hypot(b.x - x, b.z - z) < SPAWN_MIN_FROM_BEACON)) continue;
    if (taken.some((p) => Math.hypot(p.x - x, p.z - z) < 1.4)) continue;
    const minPlayerGap = k < 300 ? SPAWN_MIN_BETWEEN_PLAYERS : 4; // 자리가 없으면 조건을 완화
    if (players?.some((p) => Math.hypot(p.x - x, p.z - z) < minPlayerGap)) continue;
    return { x, z };
  }
  return { x: (Math.random() * 2 - 1) * 5, z: MAP_HALF - 3 };
}
