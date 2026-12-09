/**
 * 이동·충돌. 서버는 플레이어와 NPC 모두에 이 함수만 쓰고, 클라이언트는 내 캐릭터 예측에 같은 함수를 쓴다.
 * 같은 함수를 같은 고정 간격(DT)으로 돌리기 때문에 플레이어와 NPC의 움직임이 수치상 구분되지 않는다.
 */
import { BODY_RADIUS, RULES } from "./config";
import { MAP, MAP_HALF, distToSolid } from "./map";

export interface Body {
  x: number;
  z: number;
  /** 몸이 향하는 방향. 0이면 +Z, atan2(dx, dz) 기준 */
  rot: number;
}

export interface Intent {
  /** 월드 기준 이동 방향 (길이 0~1) */
  mx: number;
  mz: number;
  run: boolean;
  crouch: boolean;
  /** 멈춰 있을 때 몸을 돌릴 목표 방향 (NPC의 '멈춰서 돌아보기'용) */
  face?: number;
}

export const IDLE_INTENT: Intent = Object.freeze({ mx: 0, mz: 0, run: false, crouch: false });

export function wrapAngle(a: number): number {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

function turnToward(cur: number, target: number, maxStep: number): number {
  const d = wrapAngle(target - cur);
  if (Math.abs(d) <= maxStep) return wrapAngle(target);
  return wrapAngle(cur + Math.sign(d) * maxStep);
}

/** 활성화한 신호탑 수에 따라 달리기가 가능한지 */
export function canRun(beacons: number): boolean {
  const t = RULES.speed.runByBeacons;
  return t[Math.min(beacons, t.length - 1)] > 0;
}

export function speedFor(intent: Intent, beacons: number): number {
  if (intent.crouch) return RULES.speed.crouch;
  if (intent.run && canRun(beacons)) {
    const t = RULES.speed.runByBeacons;
    return t[Math.min(beacons, t.length - 1)];
  }
  return RULES.speed.walk;
}

export function isMoving(intent: Intent): boolean {
  return Math.hypot(intent.mx, intent.mz) > 0.05;
}

/** 한 틱 이동. 실제로 움직인 거리를 돌려준다. */
export function stepBody(b: Body, intent: Intent, speed: number, dt: number): number {
  let { mx, mz } = intent;
  const len = Math.hypot(mx, mz);
  const maxTurn = RULES.speed.turnRate * dt;
  if (len > 0.05) {
    if (len > 1) {
      mx /= len;
      mz /= len;
    }
    b.rot = turnToward(b.rot, Math.atan2(mx, mz), maxTurn);
    const ox = b.x;
    const oz = b.z;
    b.x += mx * speed * dt;
    b.z += mz * speed * dt;
    resolveCollisions(b);
    return Math.hypot(b.x - ox, b.z - oz);
  }
  if (intent.face !== undefined) b.rot = turnToward(b.rot, intent.face, maxTurn);
  return 0;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function resolveCollisions(b: Body): void {
  for (let iter = 0; iter < 2; iter++) {
    for (const s of MAP.solids) {
      const d = distToSolid(s, b.x, b.z);
      if (d >= BODY_RADIUS) continue;
      let nx: number;
      let nz: number;
      if (s.kind === "circle") {
        nx = b.x - s.x;
        nz = b.z - s.z;
      } else {
        nx = b.x - clamp(b.x, s.x - s.hw, s.x + s.hw);
        nz = b.z - clamp(b.z, s.z - s.hd, s.z + s.hd);
        if (nx === 0 && nz === 0) {
          // 상자 안쪽: 덜 파묻힌 축으로 밀어낸다
          const px = s.hw - Math.abs(b.x - s.x);
          const pz = s.hd - Math.abs(b.z - s.z);
          if (px < pz) nx = Math.sign(b.x - s.x) || 1;
          else nz = Math.sign(b.z - s.z) || 1;
        }
      }
      const l = Math.hypot(nx, nz) || 1;
      const push = BODY_RADIUS - d;
      b.x += (nx / l) * push;
      b.z += (nz / l) * push;
    }
  }
  const lim = MAP_HALF - BODY_RADIUS;
  b.x = clamp(b.x, -lim, lim);
  b.z = clamp(b.z, -lim, lim);
}
