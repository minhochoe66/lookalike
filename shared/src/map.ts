/**
 * 맵 정의. 서버(충돌·스폰·NPC 목적지)와 클라이언트(렌더링)가 같은 데이터를 쓴다.
 * 무작위 배치는 고정 시드로 만들어서 양쪽 결과가 항상 같다.
 */

export type Solid =
  | { kind: "box"; x: number; z: number; hw: number; hd: number; h: number; look: BoxLook }
  | { kind: "circle"; x: number; z: number; r: number; h: number; look: CircleLook };

export type BoxLook = "wall" | "stall" | "crate";
export type CircleLook = "fountain" | "tree" | "beacon" | "lamp";

export interface Bush { x: number; z: number; r: number }
export interface Beacon { id: number; x: number; z: number }

/** 이동 가능 영역의 절반 크기 (정사각형, 중심 0,0) */
export const MAP_HALF = 30;

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function build() {
  const solids: Solid[] = [];
  const bushes: Bush[] = [];

  // 외곽 벽
  const W = MAP_HALF + 0.5;
  solids.push({ kind: "box", x: 0, z: -W, hw: W + 0.5, hd: 0.5, h: 2.4, look: "wall" });
  solids.push({ kind: "box", x: 0, z: W, hw: W + 0.5, hd: 0.5, h: 2.4, look: "wall" });
  solids.push({ kind: "box", x: -W, z: 0, hw: 0.5, hd: W + 0.5, h: 2.4, look: "wall" });
  solids.push({ kind: "box", x: W, z: 0, hw: 0.5, hd: W + 0.5, h: 2.4, look: "wall" });

  // 중앙 분수
  solids.push({ kind: "circle", x: 0, z: 0, r: 3, h: 0.9, look: "fountain" });

  // 시장 노점: 분수를 둘러싼 고리 두 개
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const r = 10;
    solids.push({ kind: "box", x: Math.cos(a) * r, z: Math.sin(a) * r, hw: 1.3, hd: 0.9, h: 2.2, look: "stall" });
  }
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const r = 19;
    if (i % 3 === 0) continue; // 신호탑으로 가는 길을 비워 둔다
    solids.push({ kind: "box", x: Math.cos(a) * r, z: Math.sin(a) * r, hw: 1.4, hd: 1.0, h: 2.2, look: "stall" });
  }

  // 신호탑: 동서남북 가장자리 안쪽
  const beacons: Beacon[] = [
    { id: 0, x: 0, z: -25 },
    { id: 1, x: 25, z: 0 },
    { id: 2, x: 0, z: 25 },
    { id: 3, x: -25, z: 0 },
  ];
  for (const b of beacons) solids.push({ kind: "circle", x: b.x, z: b.z, r: 0.6, h: 3.2, look: "beacon" });

  // 나무·상자·가로등·덤불: 고정 시드로 흩뿌림
  const rand = mulberry32(20261210);
  const tryPlace = (r: number) => {
    for (let k = 0; k < 40; k++) {
      const x = (rand() * 2 - 1) * (MAP_HALF - 2);
      const z = (rand() * 2 - 1) * (MAP_HALF - 2);
      if (Math.hypot(x, z) < 5) continue;
      if (beacons.some((b) => Math.hypot(b.x - x, b.z - z) < 4)) continue;
      if (solids.some((s) => distToSolid(s, x, z) < r + 1.2)) continue;
      if (bushes.some((b) => Math.hypot(b.x - x, b.z - z) < b.r + r + 1)) continue;
      return { x, z };
    }
    return null;
  };
  for (let i = 0; i < 22; i++) {
    const p = tryPlace(0.5);
    if (p) solids.push({ kind: "circle", x: p.x, z: p.z, r: 0.45, h: 4, look: "tree" });
  }
  for (let i = 0; i < 10; i++) {
    const p = tryPlace(0.7);
    if (p) solids.push({ kind: "box", x: p.x, z: p.z, hw: 0.6, hd: 0.6, h: 1.1, look: "crate" });
  }
  for (let i = 0; i < 8; i++) {
    const p = tryPlace(0.2);
    if (p) solids.push({ kind: "circle", x: p.x, z: p.z, r: 0.15, h: 3.5, look: "lamp" });
  }
  for (let i = 0; i < 9; i++) {
    const p = tryPlace(1.6);
    if (p) bushes.push({ x: p.x, z: p.z, r: 1.6 });
  }

  return { solids, bushes, beacons };
}

/** 점에서 장애물 표면까지의 거리 (안쪽이면 음수) */
export function distToSolid(s: Solid, x: number, z: number): number {
  if (s.kind === "circle") return Math.hypot(x - s.x, z - s.z) - s.r;
  const dx = Math.abs(x - s.x) - s.hw;
  const dz = Math.abs(z - s.z) - s.hd;
  const ox = Math.max(dx, 0);
  const oz = Math.max(dz, 0);
  return Math.hypot(ox, oz) + Math.min(Math.max(dx, dz), 0);
}

export const MAP = build();

/** 반지름 r의 원이 장애물과 겹치지 않고 맵 안에 있는지 */
export function isFree(x: number, z: number, r: number): boolean {
  if (Math.abs(x) > MAP_HALF - r || Math.abs(z) > MAP_HALF - r) return false;
  for (const s of MAP.solids) if (distToSolid(s, x, z) < r) return false;
  return true;
}

export function bushAt(x: number, z: number): Bush | undefined {
  return MAP.bushes.find((b) => Math.hypot(b.x - x, b.z - z) < b.r * 0.8);
}
