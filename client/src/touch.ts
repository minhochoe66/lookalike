/**
 * 모바일 터치 조작 (가로 화면 기준).
 *  - 화면 왼쪽: 누른 자리에 나타나는 가상 조이스틱으로 이동. 손가락이 멀리 나가면 받침이 따라와서 방향 전환이 쉽다.
 *  - 화면 오른쪽: 드래그해서 시점 회전.
 *  - 오른쪽 아래 버튼: 주먹(누른 채 드래그하면 시점도 돌아감) · 신호탑 · 웅크리기 · 달리기.
 * 터치를 쓰면 터치 모드로, 마우스를 쓰면 데스크톱 조작으로 자동 전환된다.
 */
import type { Input } from "./input";

/** 조이스틱 받침 반지름 (px) */
const JOY_R = 56;
/** 화면 왼쪽에서 이 비율까지는 조이스틱 영역 */
const JOY_ZONE = 0.42;

export interface TouchView {
  /** 조작을 받을지 (게임·결과 화면이고 가로일 때) */
  active: boolean;
  /** 주먹·웅크리기 등 행동 버튼을 보일지 (살아서 플레이 중일 때) */
  actions: boolean;
  nearBeacon: boolean;
  cooldown: boolean;
}

export class TouchControls {
  /** 터치 모드인지 (화면 요소를 보일지) */
  enabled: boolean;
  private active = false;
  private joyId: number | null = null;
  private lookId: number | null = null;
  private baseX = 0;
  private baseY = 0;
  private lookX = 0;
  private lookY = 0;
  private readonly pad = byId("touch-pad");
  private readonly joy = byId("joy");
  private readonly knob = byId("joy-knob");
  private readonly btnPunch = byId("btn-punch");
  private readonly btnInteract = byId("btn-interact");
  private readonly btnCrouch = byId("btn-crouch");
  private readonly btnRun = byId("btn-run");
  private last: TouchView = { active: false, actions: false, nearBeacon: false, cooldown: false };

  constructor(
    private input: Input,
    private onModeChange: (touch: boolean) => void,
  ) {
    this.enabled = matchMedia("(pointer: coarse)").matches || (navigator.maxTouchPoints > 0 && !matchMedia("(pointer: fine)").matches);

    // 실제로 쓰는 입력 장치를 따라 모드를 바꾼다 (터치 노트북, 태블릿 + 마우스 등)
    window.addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType === "touch" || e.pointerType === "pen") this.setEnabled(true);
        else if (e.pointerType === "mouse") this.setEnabled(false);
      },
      { capture: true },
    );

    this.pad.addEventListener("pointerdown", (e) => this.onPadDown(e));
    window.addEventListener("pointermove", (e) => this.onMove(e));
    window.addEventListener("pointerup", (e) => this.onUp(e));
    window.addEventListener("pointercancel", (e) => this.onUp(e));
    window.addEventListener("blur", () => this.releaseAll());
    document.addEventListener("visibilitychange", () => document.hidden && this.releaseAll());

    this.bindButton(this.btnPunch, (e) => {
      this.input.queuePunch();
      // 주먹 버튼을 누른 채 드래그하면 조준(시점 회전)도 할 수 있다
      if (this.lookId === null) this.startLook(e);
    });
    this.bindButton(this.btnInteract, () => this.input.queueInteract());
    this.bindButton(this.btnCrouch, () => this.input.toggleCrouch());
    this.bindButton(this.btnRun, () => this.input.toggleRun());

    // iOS Safari: 터치 조작 중 화면이 스크롤·확대되거나 길게 눌러 메뉴가 뜨지 않게 한다
    document.addEventListener("touchmove", (e) => this.active && e.cancelable && e.preventDefault(), { passive: false });
    document.addEventListener("gesturestart", (e) => e.preventDefault());
    document.addEventListener("contextmenu", (e) => this.enabled && e.preventDefault());
    this.applyMode();
  }

  private setEnabled(on: boolean) {
    if (this.enabled === on) return;
    this.enabled = on;
    if (!on) this.releaseAll();
    this.applyMode();
  }

  private applyMode() {
    document.body.classList.toggle("touch", this.enabled);
    this.onModeChange(this.enabled);
  }

  /** 프레임마다 화면 상태를 반영한다. 바뀐 것만 DOM에 쓴다. */
  sync(v: TouchView) {
    const active = this.enabled && v.active;
    if (active !== this.active) {
      this.active = active;
      document.body.classList.toggle("touch-active", active);
      if (!active) this.releaseAll();
    }
    const l = this.last;
    if (v.actions !== l.actions) document.body.classList.toggle("touch-actions", v.actions);
    if (v.nearBeacon !== l.nearBeacon) this.btnInteract.classList.toggle("ready", v.nearBeacon);
    if (v.cooldown !== l.cooldown) this.btnPunch.classList.toggle("cooldown", v.cooldown);
    l.active = v.active;
    l.actions = v.actions;
    l.nearBeacon = v.nearBeacon;
    l.cooldown = v.cooldown;
    // 키보드(C/Shift)로도 바뀔 수 있으니 토글 상태는 매번 맞춘다 (classList.toggle은 값이 같으면 아무것도 안 한다)
    this.btnCrouch.classList.toggle("on", this.input.crouch);
    this.btnRun.classList.toggle("on", this.input.touchRun);
  }

  /** 모든 손가락을 놓은 상태로 되돌린다 */
  releaseAll() {
    this.joyId = this.lookId = null;
    this.input.releaseTouches();
    this.resetJoystick();
  }

  // ───────────────────────────── 조이스틱·시점 ─────────────────────────────

  private onPadDown(e: PointerEvent) {
    if (!this.active || e.pointerType === "mouse") return;
    e.preventDefault();
    if (e.clientX < window.innerWidth * JOY_ZONE) {
      if (this.joyId !== null) return;
      this.joyId = e.pointerId;
      // 중심은 손가락이 닿은 자리 그대로 (화면 가장자리를 눌러도 끌기 전에는 움직이지 않는다)
      this.baseX = e.clientX;
      this.baseY = e.clientY;
      this.joy.classList.add("held");
      this.moveJoystick(e.clientX, e.clientY);
    } else if (this.lookId === null) {
      this.startLook(e);
    }
  }

  private startLook(e: PointerEvent) {
    this.lookId = e.pointerId;
    this.lookX = e.clientX;
    this.lookY = e.clientY;
  }

  private onMove(e: PointerEvent) {
    if (e.pointerId === this.joyId) {
      this.moveJoystick(e.clientX, e.clientY);
    } else if (e.pointerId === this.lookId) {
      this.input.addTouchLook(e.clientX - this.lookX, e.clientY - this.lookY);
      this.lookX = e.clientX;
      this.lookY = e.clientY;
    }
  }

  private onUp(e: PointerEvent) {
    if (e.pointerId === this.joyId) {
      this.joyId = null;
      this.input.setJoystick(0, 0);
      this.input.touchRun = false; // 멈추면 달리기 해제
      this.resetJoystick();
    } else if (e.pointerId === this.lookId) {
      this.lookId = null;
    }
  }

  private moveJoystick(x: number, y: number) {
    let ox = x - this.baseX;
    let oy = y - this.baseY;
    const d = Math.hypot(ox, oy);
    if (d > JOY_R) {
      // 손가락이 테두리를 넘어가면 받침이 따라온다
      const pull = d - JOY_R;
      this.baseX += (ox / d) * pull;
      this.baseY += (oy / d) * pull;
      ox = (ox / d) * JOY_R;
      oy = (oy / d) * JOY_R;
    }
    this.input.setJoystick(ox / JOY_R, -oy / JOY_R);
    // 그릴 때만 받침이 화면 밖으로 잘리지 않게 안쪽으로 당긴다 (입력 계산에는 쓰지 않는다)
    const bx = clamp(this.baseX, JOY_R + 8, window.innerWidth - JOY_R - 8);
    const by = clamp(this.baseY, JOY_R + 8, window.innerHeight - JOY_R - 8);
    this.joy.style.transform = `translate3d(${bx - JOY_R}px, ${by - JOY_R}px, 0)`;
    this.knob.style.transform = `translate3d(${ox}px, ${oy}px, 0)`;
  }

  private resetJoystick() {
    this.joy.classList.remove("held");
    this.joy.style.transform = "";
    this.knob.style.transform = "";
  }

  private bindButton(el: HTMLElement, onDown: (e: PointerEvent) => void) {
    el.addEventListener("pointerdown", (e) => {
      if (!this.active) return;
      e.preventDefault();
      e.stopPropagation();
      el.classList.add("pressed");
      onDown(e);
    });
    const up = () => el.classList.remove("pressed");
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("pointerleave", up);
  }
}

function byId(id: string) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} 요소가 없어요`);
  return el;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
