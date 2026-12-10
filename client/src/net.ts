/** 게임 서버 연결: 방 만들기·코드로 참가·새로고침 후 복귀 */
import { Client, type Room } from "@colyseus/sdk";
import { ROOM_NAME, type Phase } from "@lookalike/shared";

export interface EntityView {
  x: number;
  z: number;
  r: number;
  a: number;
}
export interface PlayerView {
  name: string;
  host: boolean;
  connected: boolean;
}
interface MapView<T> {
  get(key: string): T | undefined;
  has(key: string): boolean;
  forEach(cb: (value: T, key: string) => void): void;
  readonly size: number;
}
export interface StateView {
  phase: Phase;
  code: string;
  minPlayers: number;
  timeLeft: number;
  /** 서버 시뮬레이션 틱 번호 (보간 시계용) */
  tick: number;
  alivePlayers: number;
  entities: MapView<EntityView>;
  players: MapView<PlayerView>;
}
export type GameRoom = Room<any, StateView>;

/**
 * 게임 서버 주소
 * - VITE_SERVER_URL이 있으면 그 주소 (예: 게임 화면을 GitHub Pages에 따로 올린 경우)
 * - 개발 서버(vite)에서는 같은 호스트의 2567 포트
 * - 빌드한 화면은 게임 서버가 함께 내보내므로 지금 열린 주소 그대로
 */
const SERVER_URL: string =
  import.meta.env.VITE_SERVER_URL ||
  (import.meta.env.DEV ? `${location.protocol}//${location.hostname}:2567` : location.origin);
const SESSION_KEY = "lookalike:reconnect";

const client = new Client(SERVER_URL);

export async function createRoom(name: string): Promise<GameRoom> {
  const room = (await client.create(ROOM_NAME, { name })) as unknown as GameRoom;
  remember(room);
  return room;
}

export async function joinRoom(code: string, name: string): Promise<GameRoom> {
  const room = (await client.joinById(code, { name })) as unknown as GameRoom;
  remember(room);
  return room;
}

/**
 * 새로고침 직전에 있던 방으로 돌아간다 (서버가 30초 동안 자리를 남겨 둔다).
 * 게임 중 잠깐 끊기는 경우(모바일 앱 전환, 화면 꺼짐, 망 전환)는 SDK가 같은 방에 자동으로 다시 붙는다
 * (room.onDrop → room.onReconnect, main.ts 참고).
 */
export async function tryReconnect(): Promise<GameRoom | null> {
  let token: string | null = null;
  try {
    token = sessionStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
  if (!token) return null;
  try {
    const room = (await client.reconnect(token)) as unknown as GameRoom;
    remember(room);
    return room;
  } catch {
    forget();
    return null;
  }
}

export function remember(room: GameRoom) {
  try {
    sessionStorage.setItem(SESSION_KEY, room.reconnectionToken);
  } catch {
    /* 저장소를 못 쓰면 새로고침 복귀만 안 된다 */
  }
}

export function forget() {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* 무시 */
  }
}

export function describeJoinError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/locked|진행 중/i.test(msg)) return "게임이 이미 진행 중이거나 방이 꽉 찼어요.";
  if (/not found|invalid|room id|criteria/i.test(msg)) return "그 코드의 방을 찾을 수 없어요.";
  if (/fetch|network|ECONNREFUSED|Failed/i.test(msg)) return "게임 서버에 연결할 수 없어요.";
  return msg || "알 수 없는 오류가 났어요.";
}
