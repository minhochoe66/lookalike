/**
 * 모바일 화면 제어: 전체화면 + 가로 방향 고정.
 *
 * - Android Chrome 등: Fullscreen API로 전체화면에 들어간 뒤 screen.orientation.lock("landscape")로 가로를 고정한다.
 * - iPhone Safari: 요소 전체화면과 방향 고정을 지원하지 않는다. 그래서 세로로 들고 있으면 "가로로 돌려 주세요" 안내를 띄우고
 *   (main.ts), 홈 화면에 추가해서 열면 주소창 없이 전체화면으로 실행된다(index.html의 메타 태그).
 * - 전체화면 요청은 반드시 탭·클릭 같은 사용자 동작 안에서 '동기적으로' 호출해야 브라우저가 허락한다.
 */

type FsDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type FsElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};
type LockableOrientation = ScreenOrientation & { lock?: (o: string) => Promise<void> };

const doc = document as FsDocument;

export function fullscreenSupported(): boolean {
  return !!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
}

export function isFullscreen(): boolean {
  return !!(doc.fullscreenElement || doc.webkitFullscreenElement);
}

/** 가로로 넓은지. 모바일 주소창 높이 변화에도 흔들리지 않게 화면 비율로 판단한다. */
export function isLandscape(): boolean {
  return window.innerWidth >= window.innerHeight;
}

/**
 * 전체화면에 들어가고 가로로 고정한다. 탭 이벤트 처리기 안에서 다른 await보다 먼저 호출해야 한다.
 * 지원하지 않거나 거부돼도 예외를 던지지 않는다(그대로 진행하면 세로 안내가 대신 나온다).
 */
export async function enterLandscapeFullscreen(): Promise<void> {
  const el = document.documentElement as FsElement;
  try {
    if (!isFullscreen() && fullscreenSupported()) {
      if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: "hide" });
      else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
    }
  } catch {
    /* 사용자가 거부했거나 지원하지 않는 브라우저 */
  }
  try {
    await (screen.orientation as LockableOrientation | undefined)?.lock?.("landscape");
  } catch {
    /* 전체화면이 아니거나 방향 고정을 지원하지 않는 브라우저 (iOS 등) */
  }
}

export function exitFullscreen(): void {
  if (!isFullscreen()) return;
  try {
    const p = doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen?.();
    if (p && typeof (p as Promise<void>).catch === "function") (p as Promise<void>).catch(() => {});
  } catch {
    /* 무시 */
  }
}

export function onFullscreenChange(cb: () => void): void {
  document.addEventListener("fullscreenchange", cb);
  document.addEventListener("webkitfullscreenchange", cb);
}

/**
 * 화면 크기가 바뀌는 모든 경우(회전, 전체화면 전환, 모바일 주소창 표시/숨김)에 cb를 부른다.
 * iOS는 회전 직후 크기 값이 늦게 갱신되는 일이 있어서 조금 뒤에 몇 번 더 확인한다.
 */
export function onViewportChange(cb: () => void): void {
  let timers: number[] = [];
  const fire = () => {
    cb();
    for (const t of timers) clearTimeout(t);
    timers = [120, 350, 700].map((ms) => window.setTimeout(cb, ms));
  };
  window.addEventListener("resize", fire);
  window.addEventListener("orientationchange", fire);
  window.visualViewport?.addEventListener("resize", fire);
  onFullscreenChange(fire);
}
