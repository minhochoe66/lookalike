/**
 * 입력: 키보드·마우스(포인터 잠금)와 모바일 터치(가상 조이스틱·시점 드래그·버튼)를 하나로 합친다.
 * 터치 화면 요소는 touch.ts가 그리고, 여기에는 입력 값만 모인다.
 */
import type { Intent } from "@lookalike/shared";

/** 조이스틱을 반지름의 이 비율보다 덜 밀면 멈춘 것으로 본다 */
const JOY_DEADZONE = 0.22;
/** 터치 드래그 1px당 회전량 (rad) */
const TOUCH_LOOK = 0.0062;
/**
 * 터치 시점 회전을 얼마나 빨리 따라갈지 (1/s). 손가락 이벤트와 화면 갱신 박자가 어긋나면 프레임마다 회전량이
 * 들쭉날쭉해서 화면이 떨리는데, 아주 짧게(약 30ms) 나눠 적용해서 없앤다. 총 회전량은 그대로다.
 */
const TOUCH_LOOK_RATE = 34;

export class Input {
  private keys = new Set<string>();
  private dx = 0;
  private dy = 0;
  /** 아직 화면에 반영하지 않은 터치 드래그 양 (px) */
  private touchDx = 0;
  private touchDy = 0;
  private joyX = 0;
  private joyY = 0;
  private punchQueued = false;
  private interactQueued = false;
  crouch = false;
  /** 터치 달리기 토글. 조이스틱에서 손을 떼면 저절로 꺼진다(멈췄다 다시 걸을 때 실수로 달리지 않게) */
  touchRun = false;
  locked = false;
  sensitivity = 0.0024;

  constructor(private canvas: HTMLCanvasElement) {
    window.addEventListener("keydown", (e) => {
      if (isTyping(e)) return;
      this.keys.add(e.code);
      if (e.code === "KeyC" && !e.repeat) this.toggleCrouch();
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
    // 터치 기기에서는 포인터 잠금이 없거나 실패하므로 부르지 않는다 (main.ts에서 거른다)
    try {
      const p = this.canvas.requestPointerLock?.() as unknown;
      if (p instanceof Promise) p.catch(() => {});
    } catch {
      /* 지원하지 않는 브라우저 */
    }
  }

  exitLock() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** 지난 프레임 이후 시점 회전량 (라디안). dt는 터치 회전을 부드럽게 나눠 적용하는 데 쓴다. */
  consumeLook(dt: number): [number, number] {
    let lx = this.dx * this.sensitivity;
    let ly = this.dy * this.sensitivity;
    this.dx = this.dy = 0;
    if (this.touchDx !== 0 || this.touchDy !== 0) {
      const k = 1 - Math.exp(-dt * TOUCH_LOOK_RATE);
      let tx = this.touchDx * k;
      let ty = this.touchDy * k;
      // 남은 양이 아주 작으면 한 번에 비워서 꼬리가 길게 남지 않게 한다
      if (Math.abs(this.touchDx - tx) < 0.3) tx = this.touchDx;
      if (Math.abs(this.touchDy - ty) < 0.3) ty = this.touchDy;
      this.touchDx -= tx;
      this.touchDy -= ty;
      lx += tx * TOUCH_LOOK;
      ly += ty * TOUCH_LOOK;
    }
    return [lx, ly];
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

  // ───────────────────────────── 터치 (touch.ts가 부른다) ─────────────────────────────

  /** 조이스틱 위치. x는 오른쪽, y는 앞쪽이 +이고 길이는 0~1 */
  setJoystick(x: number, y: number) {
    this.joyX = x;
    this.joyY = y;
  }

  addTouchLook(dx: number, dy: number) {
    this.touchDx += dx;
    this.touchDy += dy;
  }

  queuePunch() {
    this.punchQueued = true;
  }

  queueInteract() {
    this.interactQueued = true;
  }

  toggleCrouch() {
    this.crouch = !this.crouch;
    if (this.crouch) this.touchRun = false; // 웅크리면 달릴 수 없으니 함께 켜져 있으면 헷갈린다
  }

  toggleRun() {
    this.touchRun = !this.touchRun;
    if (this.touchRun) this.crouch = false;
  }

  /** 손가락을 모두 뗀 것으로 친다 (화면 전환, 앱 전환, 연결 끊김 등) */
  releaseTouches() {
    this.joyX = this.joyY = 0;
    this.touchDx = this.touchDy = 0;
    this.touchRun = false;
  }

  get joystickActive() {
    return Math.hypot(this.joyX, this.joyY) > JOY_DEADZONE;
  }

  // ───────────────────────────── 공통 ─────────────────────────────

  isDown(code: string) {
    return this.keys.has(code);
  }

  /** 달리기 입력 (Shift 또는 터치 달리기 토글) */
  get runHeld() {
    return this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") || this.touchRun;
  }

  /**
   * 카메라 방향(yaw) 기준 이동 의도. 키보드와 조이스틱을 합친다.
   * 조이스틱은 방향만 쓰고 세기는 버린다: NPC는 항상 같은 속도로 걸어서, 살짝 민 느린 걸음은 정체를 드러낸다
   * (서버도 decodeIntent에서 같은 규칙으로 맞춘다).
   */
  intent(yaw: number): Intent {
    let fwd = (this.keys.has("KeyW") ? 1 : 0) - (this.keys.has("KeyS") ? 1 : 0);
    let strafe = (this.keys.has("KeyD") ? 1 : 0) - (this.keys.has("KeyA") ? 1 : 0);
    const jl = Math.hypot(this.joyX, this.joyY);
    if (jl > JOY_DEADZONE) {
      fwd += this.joyY / jl;
      strafe += this.joyX / jl;
    }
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
    return { mx, mz, run: this.runHeld, crouch: this.crouch };
  }

  /**
   * 누르고 있던 것(키·손가락·대기 중인 동작)만 놓는다. 웅크리기 토글은 그대로 둔다:
   * 덤불에 웅크려 숨어 있다가 폰을 잠깐 세우거나 연결이 흔들렸다고 일어서면 정체가 드러난다.
   */
  releaseHeld() {
    this.keys.clear();
    this.punchQueued = this.interactQueued = false;
    this.dx = this.dy = 0;
    this.releaseTouches();
  }

  /** 판이 바뀔 때: 웅크리기까지 모두 처음 상태로 */
  reset() {
    this.releaseHeld();
    this.crouch = false;
  }
}

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA");
}
