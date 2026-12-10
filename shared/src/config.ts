/**
 * 게임 규칙·튜닝 수치. 서버와 클라이언트가 같은 값을 쓰도록 여기 한 곳에만 둔다.
 * 수치의 의미는 docs/GAME_SPEC.md 참고.
 */

/** 서버 시뮬레이션·상태 전송 주기 (Hz) */
export const TICK_HZ = 20;
export const TICK_MS = 1000 / TICK_HZ;
/** 한 틱의 길이 (초). 플레이어와 NPC 모두 이 고정 간격으로만 움직인다. */
export const DT = 1 / TICK_HZ;

export const RULES = {
  minPlayers: 2,
  maxPlayers: 8,
  npcCount: 40,
  /** 제한 시간 (초). 이후 NPC가 thinOutEverySec마다 한 명씩 사라진다. */
  roundSeconds: 300,
  thinOutEverySec: 3,
  /** 결과 화면 유지 시간 (초) */
  resultSeconds: 12,
  /** 연결이 끊긴 뒤 복귀를 기다리는 시간 (초). 그동안 NPC AI가 대신 조종한다. */
  reconnectSeconds: 30,
  nicknameMaxLength: 12,

  punch: {
    range: 1.7,
    halfAngleDeg: 50,
    cooldown: 1.0,
    /** 주먹 모션 동안 움직일 수 없다 */
    duration: 0.4,
    /** NPC를 때렸을 때 기절 시간 */
    npcKillStun: 1.5,
  },

  beacon: {
    radius: 2.2,
    /** 켜는 동작 시간. 지키는 쪽이 알아채고 다가가 때릴 수 있게 2초 (2명 게임 기준) */
    interactSeconds: 2.0,
  },

  speed: {
    walk: 1.5,
    /** 활성화한 신호탑 수(인덱스)별 달리기 속도. 0이면 달릴 수 없음(걷기 속도). */
    runByBeacons: [4.2, 3.6, 3.0, 0, 0],
    crouch: 0.7,
    /** 몸이 회전하는 최대 속도 (rad/s) */
    turnRate: 7,
  },

  npc: {
    idleMin: 1.0,
    idleMax: 4.5,
    /** 걷기 전에 먼저 몸을 돌릴 확률 */
    turnFirstChance: 0.8,
    runChance: 0.05,
    crouchNearBushChance: 0.25,
    beaconVisitChance: 0.15,
    bushVisitChance: 0.12,
  },
} as const;

/** 캐릭터 충돌 반지름 (m) */
export const BODY_RADIUS = 0.35;
