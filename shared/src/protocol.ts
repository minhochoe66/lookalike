/**
 * 네트워크 메시지 형식과 양자화 규칙.
 * 공유 상태(Schema)에는 캐릭터의 위치·방향·애니메이션만 있고, 나머지는 전부 개별 메시지로 보낸다.
 */
import type { Intent } from "./movement";
import { wrapAngle } from "./movement";

export const ROOM_NAME = "game";

/** 캐릭터 애니메이션 상태 (Schema의 uint8 필드) */
export const Anim = {
  Idle: 0,
  Walk: 1,
  Run: 2,
  CrouchIdle: 3,
  CrouchWalk: 4,
  Punch: 5,
  Interact: 6,
  Stunned: 7,
  Dead: 8,
} as const;
export type AnimId = (typeof Anim)[keyof typeof Anim];

/** 이동 입력을 하지 못하는 상태 */
export function isBusy(a: number): boolean {
  return a === Anim.Punch || a === Anim.Interact || a === Anim.Stunned || a === Anim.Dead;
}

// ── 양자화: 위치는 int16 센티미터, 방향은 uint8(256단계) ──
export const quantPos = (v: number) => Math.round(v * 100);
export const dequantPos = (v: number) => v / 100;
export const quantRot = (r: number) => Math.round(((wrapAngle(r) + Math.PI) / (Math.PI * 2)) * 256) & 255;
export const dequantRot = (q: number) => (q / 256) * Math.PI * 2 - Math.PI;

export type Phase = "lobby" | "playing" | "result";

export const Msg = {
  // 클라이언트 → 서버
  Input: "input",
  Punch: "punch",
  Interact: "interact",
  Start: "start",
  /** 새로고침 후 복귀했을 때 내 캐릭터 정보를 다시 요청 */
  Sync: "sync",
  // 서버 → 특정 클라이언트
  You: "you",
  Ack: "ack",
  Progress: "progress",
  Dead: "dead",
  // 서버 → 전체
  Feed: "feed",
  Result: "result",
} as const;

/** 이동 입력. 방향은 -100~100 정수, f는 비트 플래그(1=달리기, 2=웅크리기) */
export interface InputMsg {
  s: number;
  x: number;
  z: number;
  f: number;
}

export function encodeIntent(seq: number, i: Intent): InputMsg {
  return {
    s: seq,
    x: Math.round(i.mx * 100),
    z: Math.round(i.mz * 100),
    f: (i.run ? 1 : 0) | (i.crouch ? 2 : 0),
  };
}

/**
 * 신뢰할 수 없는 클라이언트 입력을 검증·정규화한다. 형식이 틀리면 null.
 *
 * 이동 방향은 항상 길이 0 또는 1로 맞춘다. NPC는 언제나 정해진 속도로만 움직이기 때문에
 * 모바일 조이스틱을 살짝 민 '느린 걸음'이 허용되면 그것만으로 플레이어가 드러난다.
 * 클라이언트도 보낸 메시지를 이 함수로 다시 풀어서 예측에 쓰므로 서버와 결과가 똑같다.
 */
export function decodeIntent(m: unknown): { seq: number; intent: Intent } | null {
  if (!m || typeof m !== "object") return null;
  const { s, x, z, f } = m as Record<string, unknown>;
  if (typeof s !== "number" || typeof x !== "number" || typeof z !== "number" || typeof f !== "number") return null;
  if (!Number.isFinite(s) || !Number.isFinite(x) || !Number.isFinite(z)) return null;
  let mx = Math.max(-100, Math.min(100, x)) / 100;
  let mz = Math.max(-100, Math.min(100, z)) / 100;
  const len = Math.hypot(mx, mz);
  if (len > 0.05) {
    mx /= len;
    mz /= len;
  } else {
    mx = mz = 0;
  }
  return { seq: s, intent: { mx, mz, run: (f & 1) !== 0, crouch: (f & 2) !== 0 } };
}

export interface PunchMsg {
  yaw: number;
}

export interface YouMsg {
  id: string;
}

/**
 * [처리한 입력 번호, x, z, rot, 서버에 남은 입력 수] — 내 캐릭터 예측 보정용.
 * 남은 입력 수로 클라이언트가 입력 박자를 살짝 조절해서 서버 대기열(=입력 지연)을 짧게 유지한다.
 */
export type AckMsg = [number, number, number, number, number];

export interface ProgressMsg {
  beacons: number[];
}

export type FeedMsg =
  | { kind: "eliminated"; remaining: number }
  | { kind: "beacon"; count: number }
  | { kind: "thinning" }
  | { kind: "info"; text: string };

export interface RevealEntry {
  id: string;
  name: string;
  alive: boolean;
}

export interface ResultMsg {
  winner: string | null;
  reason: "last" | "beacons" | "draw";
  reveal: RevealEntry[];
}
