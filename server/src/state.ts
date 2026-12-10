/**
 * 모든 클라이언트에 동기화되는 공유 상태.
 * 캐릭터(Entity)에는 플레이어/NPC를 구분할 수 있는 정보를 절대 넣지 않는다. (docs/GAME_SPEC.md 5장)
 */
import { schema, t, type SchemaType } from "@colyseus/schema";

/** 캐릭터 하나. 위치는 센티미터(int16), 방향은 256단계(uint8), a는 애니메이션(Anim). */
export const Entity = schema(
  {
    x: t.int16(),
    z: t.int16(),
    r: t.uint8(),
    a: t.uint8(),
  },
  "Entity",
);
export type Entity = SchemaType<typeof Entity>;

/** 대기실 참가자. 캐릭터와 연결되는 정보는 없다. */
export const Player = schema(
  {
    name: t.string(),
    host: t.boolean(),
    connected: t.boolean(),
  },
  "Player",
);
export type Player = SchemaType<typeof Player>;

export const GameState = schema(
  {
    phase: t.string(),
    code: t.string(),
    minPlayers: t.uint8(),
    /** 남은 시간 (초) */
    timeLeft: t.uint16(),
    /**
     * 시뮬레이션 틱 번호. 게임 중에만 늘어나고 판이 바뀌어도 초기화하지 않는다.
     * 클라이언트는 패치가 도착한 시각 대신 이 값으로 시간을 매겨서 네트워크 흔들림과 상관없이 고르게 보간한다.
     */
    tick: t.uint32(),
    alivePlayers: t.uint8(),
    entities: t.map(Entity),
    players: t.map(Player),
  },
  "GameState",
);
export type GameState = SchemaType<typeof GameState>;
