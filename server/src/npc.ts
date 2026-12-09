/**
 * NPC 행동: 대기 → (몸 돌리기) → 걷기를 반복하는 상태 기계.
 * 결과는 플레이어 입력과 똑같은 Intent라서, 이동은 플레이어와 같은 stepBody를 거친다.
 */
import { MAP, RULES, bushAt, isFree, wrapAngle, type Body, type Intent } from "@lookalike/shared";

type Mode = "idle" | "turn" | "walk";

const rand = (a: number, b: number) => a + Math.random() * (b - a);

export class NpcBrain {
  private mode: Mode = "idle";
  private until = 0;
  private tx = 0;
  private tz = 0;
  private run = false;
  private crouch = false;
  private face: number | undefined;
  private checkAt = 0;
  private checkX = 0;
  private checkZ = 0;

  constructor(now: number) {
    // 시작 순간에 모두가 동시에 움직이지 않도록 대기 시간을 흩뜨린다
    this.until = now + rand(0, RULES.npc.idleMax);
  }

  think(b: Body, now: number): Intent {
    switch (this.mode) {
      case "idle":
        if (now >= this.until) this.startMove(b, now);
        return { mx: 0, mz: 0, run: false, crouch: this.crouch, face: this.face };

      case "turn":
        if (now >= this.until || Math.abs(wrapAngle((this.face ?? b.rot) - b.rot)) < 0.05) {
          this.mode = "walk";
          this.armStuckCheck(b, now);
        }
        return { mx: 0, mz: 0, run: false, crouch: false, face: this.face };

      case "walk": {
        const dx = this.tx - b.x;
        const dz = this.tz - b.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.4) {
          this.startIdle(b, now);
          return { mx: 0, mz: 0, run: false, crouch: this.crouch };
        }
        if (now >= this.checkAt) {
          // 1초 동안 거의 못 움직였으면 막힌 것으로 보고 멈춘다
          if (Math.hypot(b.x - this.checkX, b.z - this.checkZ) < 0.3) {
            this.startIdle(b, now);
            return { mx: 0, mz: 0, run: false, crouch: false };
          }
          this.armStuckCheck(b, now);
        }
        return { mx: dx / dist, mz: dz / dist, run: this.run, crouch: false };
      }
    }
  }

  private armStuckCheck(b: Body, now: number) {
    this.checkAt = now + 1;
    this.checkX = b.x;
    this.checkZ = b.z;
  }

  private startIdle(b: Body, now: number) {
    this.mode = "idle";
    this.until = now + rand(RULES.npc.idleMin, RULES.npc.idleMax);
    this.crouch = !!bushAt(b.x, b.z) && Math.random() < RULES.npc.crouchNearBushChance;
    // 절반은 멈춘 채 다른 곳을 둘러본다
    this.face = Math.random() < 0.5 ? wrapAngle(b.rot + rand(-1.4, 1.4)) : undefined;
  }

  private startMove(b: Body, now: number) {
    this.pickTarget(b);
    this.run = Math.random() < RULES.npc.runChance;
    this.crouch = false;
    if (Math.random() < RULES.npc.turnFirstChance) {
      this.mode = "turn";
      this.face = Math.atan2(this.tx - b.x, this.tz - b.z);
      this.until = now + 0.8;
    } else {
      this.mode = "walk";
      this.face = undefined;
      this.armStuckCheck(b, now);
    }
  }

  private pickTarget(b: Body) {
    const r = Math.random();
    if (r < RULES.npc.beaconVisitChance) {
      const bc = MAP.beacons[Math.floor(Math.random() * MAP.beacons.length)];
      for (let k = 0; k < 10; k++) {
        const a = Math.random() * Math.PI * 2;
        const d = rand(1.2, 2.4);
        const x = bc.x + Math.cos(a) * d;
        const z = bc.z + Math.sin(a) * d;
        if (isFree(x, z, 0.4)) return this.setTarget(x, z);
      }
    } else if (r < RULES.npc.beaconVisitChance + RULES.npc.bushVisitChance && MAP.bushes.length) {
      const bush = MAP.bushes[Math.floor(Math.random() * MAP.bushes.length)];
      return this.setTarget(bush.x + rand(-0.5, 0.5), bush.z + rand(-0.5, 0.5));
    }
    // 대부분은 근처(10m 이내), 가끔 멀리
    const range = Math.random() < 0.75 ? 10 : 40;
    for (let k = 0; k < 20; k++) {
      const x = b.x + rand(-range, range);
      const z = b.z + rand(-range, range);
      if (isFree(x, z, 0.5)) return this.setTarget(x, z);
    }
    this.setTarget(b.x, b.z);
  }

  private setTarget(x: number, z: number) {
    this.tx = x;
    this.tz = z;
  }
}
