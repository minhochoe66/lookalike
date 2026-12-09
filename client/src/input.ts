/** 키보드·마우스 입력. 마우스는 포인터 잠금 상태에서만 시점을 돌린다. */
import type { Intent } from "@lookalike/shared";

export class Input {
  private keys = new Set<string>();
  private dx = 0;
  private dy = 0;
  private punchQueued = false;
  private interactQueued = false;
  crouch = false;
  locked = false;
  sensitivity = 0.0024;

  constructor(private canvas: HTMLCanvasElement) {
    window.addEventListener("keydown", (e) => {
      if (isTyping(e)) return;
      this.keys.add(e.code);
      if (e.code === "KeyC" && !e.repeat) this.crouch = !this.crouch;
      if (e.code === "KeyE" && !e.repeat) this.interactQueued = true;
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    window.addEventListener("blur", () => this.keys.clear());
    document.addEventListener("pointerlockchange", () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) this.keys.clear();
    });
    document.addEventListener("mousemove", (e) => {
      if (!this.locked) return;
      this.dx += e.movementX;
      this.dy += e.movementY;
    });
    canvas.addEventListener("mousedown", (e) => {
      if (e.button === 0 && this.locked) this.punchQueued = true;
    });
  }

  requestLock() {
    this.canvas.requestPointerLock?.();
  }

  exitLock() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** 지난 프레임 이후 마우스 이동량 (라디안) */
  consumeLook(): [number, number] {
    const r: [number, number] = [this.dx * this.sensitivity, this.dy * this.sensitivity];
    this.dx = this.dy = 0;
    return r;
  }

  consumePunch() {
    const v = this.punchQueued;
    this.punchQueued = false;
    return v;
  }

  consumeInteract() {
    const v = this.interactQueued;
    this.interactQueued = false;
    return v;
  }

  isDown(code: string) {
    return this.keys.has(code);
  }

  /** 카메라 방향(yaw) 기준 WASD → 월드 이동 방향 */
  intent(yaw: number): Intent {
    const fwd = (this.keys.has("KeyW") ? 1 : 0) - (this.keys.has("KeyS") ? 1 : 0);
    const strafe = (this.keys.has("KeyD") ? 1 : 0) - (this.keys.has("KeyA") ? 1 : 0);
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = -Math.cos(yaw);
    const rz = Math.sin(yaw);
    let mx = fx * fwd + rx * strafe;
    let mz = fz * fwd + rz * strafe;
    const len = Math.hypot(mx, mz);
    if (len > 1) {
      mx /= len;
      mz /= len;
    }
    const run = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
    return { mx, mz, run, crouch: this.crouch };
  }

  reset() {
    this.keys.clear();
    this.crouch = false;
    this.punchQueued = this.interactQueued = false;
    this.dx = this.dy = 0;
  }
}

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA");
}
