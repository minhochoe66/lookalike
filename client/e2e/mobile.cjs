/**
 * 모바일 E2E: 안드로이드 방장 + 아이폰 게스트 + 데스크톱 1명으로 한 판을 돌리며 터치 조작·화면 전환을 확인한다.
 * (설치된 크롬을 헤드리스로 띄워 폰을 흉내 낸다. 실제 기기 테스트를 대신하지는 못한다.)
 *
 * 실행: 터미널 두 개에서 `npm run dev:server`, `npm run dev:client`를 켠 뒤
 *       npm run e2e:mobile -w client
 * 환경 변수: CHROME_PATH(크롬·엣지 실행 파일, 없으면 자동으로 찾음), URL(기본 http://localhost:5173/)
 * 스크린샷은 client/e2e/shots/에 저장된다.
 */
const puppeteer = require("puppeteer-core");
const fs = require("fs");
const path = require("path");

const CHROME = process.env.CHROME_PATH || findChrome();
const URL = process.env.URL || "http://localhost:5173/";
const OUT = path.join(__dirname, "shots");
fs.mkdirSync(OUT, { recursive: true });

function findChrome() {
  const candidates = {
    win32: [
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
      "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    ],
    darwin: [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ],
    linux: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"],
  }[process.platform] || [];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error("크롬(또는 엣지)을 찾지 못했어요. CHROME_PATH 환경 변수로 실행 파일 경로를 알려 주세요.");
  return found;
}

const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";
const IOS_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

const results = [];
const check = (ok, label) => {
  results.push({ ok, label });
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];

async function phone(browser, name, viewport, ua) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.on("console", (m) => {
    if (/GPU stall due to ReadPixels/.test(m.text())) return;
    if (m.type() === "error" || m.type() === "warn") errors.push(`[${name}] ${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`[${name}] pageerror: ${e.message}`));
  if (ua) await page.setUserAgent(ua);
  if (name === "iphone") {
    // iPhone Safari는 요소 전체화면·방향 고정을 지원하지 않는다
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(Document.prototype, "fullscreenEnabled", { get: () => false });
      Object.defineProperty(Document.prototype, "webkitFullscreenEnabled", { get: () => false });
    });
  }
  await page.setViewport(viewport);
  await page.goto(URL, { waitUntil: "networkidle0" });
  page._cdp = await page.createCDPSession();
  return page;
}

const visible = (page, sel) =>
  page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return false;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 0 && r.height > 0;
  }, sel);

async function waitVisible(page, sel, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await visible(page, sel)) return true;
    await wait(100);
  }
  return false;
}

// CDP로 멀티터치를 직접 보낸다 (조이스틱 + 시점 드래그 동시 입력)
const touches = new Map();
async function touch(page, type, id, x, y) {
  const send = (t, pts) => page._cdp.send("Input.dispatchTouchEvent", { type: t, touchPoints: pts });
  if (type === "touchEnd") {
    // CDP: touchEnd에는 점을 넣지 않는다. 일부만 떼려면 남은 점만 담아 touchMove를 보낸다
    touches.delete(id);
    if (touches.size) await send("touchMove", [...touches.values()]);
    else await send("touchEnd", []);
    return;
  }
  touches.set(id, { x, y, id });
  await send(type, [...touches.values()]);
}

async function tap(page, sel) {
  const box = await (await page.$(sel)).boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

const state = (page) =>
  page.evaluate(() => {
    const g = window.__game;
    const cam = g.world.camera.position;
    return {
      phase: g.room?.state.phase,
      myId: g.myId,
      predReady: g.predReady,
      x: g.pred.x,
      z: g.pred.z,
      yaw: g.yaw,
      pitch: g.pitch,
      cam: [cam.x, cam.y, cam.z],
      body: document.body.className,
      crouch: g.input.crouch,
      run: g.input.touchRun,
      cooldown: g.punchCooldownLeft(performance.now()),
      fullscreen: !!document.fullscreenElement,
      joyTransform: document.getElementById("joy").style.transform,
      tick: g.room?.state.tick,
      net: g.netStats(),
    };
  });

// 카메라 위치를 매 프레임 기록해서 한 프레임에 크게 튀는 순간이 있는지 본다
const recordCamera = (page, ms) =>
  page.evaluate(
    (ms) =>
      new Promise((resolve) => {
        const cam = window.__game.world.camera.position;
        const pts = [];
        const t0 = performance.now();
        const loop = (t) => {
          pts.push([t, cam.x, cam.y, cam.z]);
          if (t - t0 < ms) requestAnimationFrame(loop);
          else {
            let maxJump = 0;
            let spike = 0;
            const sp = [];
            for (let i = 1; i < pts.length; i++) {
              const d = Math.hypot(pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2], pts[i][3] - pts[i - 1][3]);
              const dt = Math.max(1, pts[i][0] - pts[i - 1][0]) / 1000;
              sp.push(d / dt);
              maxJump = Math.max(maxJump, d);
            }
            // 순간이동: 한 프레임 속도가 앞뒤 프레임 평균의 4배 이상이면서 20m/s 이상
            for (let i = 1; i < sp.length - 1; i++) {
              const around = (sp[i - 1] + sp[i + 1]) / 2;
              if (sp[i] > 20 && sp[i] > around * 4) spike = Math.max(spike, sp[i]);
            }
            resolve({ frames: pts.length, maxJump, spike, maxSpeed: Math.max(0, ...sp) });
          }
        };
        requestAnimationFrame(loop);
      }),
    ms,
  );

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
  try {
    const host = await phone(browser, "android", { width: 915, height: 412, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isLandscape: true }, ANDROID_UA);
    const guest = await phone(browser, "iphone", { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isLandscape: true }, IOS_UA);
    const desk = await phone(browser, "desktop", { width: 1280, height: 720 }, null);

    check((await host.evaluate(() => document.body.className)).includes("touch"), "안드로이드: 터치 모드 감지");
    check(!(await desk.evaluate(() => document.body.className)).includes("touch"), "데스크톱: 터치 모드 아님");
    await host.screenshot({ path: path.join(OUT, "01-home-android.png") });
    await guest.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isLandscape: false });
    await guest.screenshot({ path: path.join(OUT, "02-home-iphone-portrait.png") });
    await guest.setViewport({ width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isLandscape: true });

    // 방장: 방 만들기
    await host.type("#nick", "방장폰");
    await tap(host, "#create");
    check(await waitVisible(host, "#lobby"), "방장: 대기실 진입");
    const code = (await host.$eval("#lobby-code", (e) => e.textContent)).trim();
    check(/^[A-Z2-9]{6}$/.test(code), `방 코드 표시 (${code})`);
    const hs = await state(host);
    console.log("   방장 전체화면 상태:", hs.fullscreen);

    // 게스트(아이폰): 코드로 참가
    await guest.type("#nick", "게스트폰");
    await guest.type("#code", code.toLowerCase());
    await tap(guest, "#join");
    check(await waitVisible(guest, "#lobby"), "게스트: 코드로 대기실 진입");
    check(await visible(guest, "#ios-tip"), "아이폰: 홈 화면 추가 안내 표시");
    check(!(await visible(host, "#ios-tip")), "안드로이드: 홈 화면 추가 안내 숨김");
    check(!(await visible(guest, "#start")), "게스트: 시작 버튼 숨김");

    // 데스크톱 참가
    await desk.type("#nick", "데스크톱");
    await desk.type("#code", code);
    await desk.click("#join");
    check(await waitVisible(desk, "#lobby"), "데스크톱: 대기실 진입");
    await wait(400);
    const count = await host.$eval("#player-count", (e) => e.textContent);
    check(count === "3/8", `참가자 수 표시 (${count})`);
    check(!(await host.$eval("#start", (e) => e.disabled)), "방장: 시작 버튼 활성화");
    await host.screenshot({ path: path.join(OUT, "03-lobby-android.png") });
    await guest.screenshot({ path: path.join(OUT, "04-lobby-iphone.png") });

    // 게임 시작 + 시점 전환(대기실 → 3인칭) 카메라 튐 확인
    const camRec = recordCamera(guest, 2000);
    await tap(host, "#start");
    check(await waitVisible(guest, "#hud"), "게스트: 게임 화면 전환");
    check(await waitVisible(host, "#hud"), "방장: 게임 화면 전환");
    const cr = await camRec;
    check(cr.spike === 0, `게임 시작 시점 전환에 순간이동 없음 (최고 속도 ${cr.maxSpeed.toFixed(0)}m/s, 프레임당 최대 ${cr.maxJump.toFixed(2)}m, ${cr.frames}프레임)`);
    await wait(800);

    let g = await state(guest);
    check(g.phase === "playing" && !!g.myId && g.predReady, "게스트: 내 캐릭터 지정·위치 동기화");
    check(g.body.includes("touch-active") && g.body.includes("touch-actions"), "게스트: 터치 조작 표시");
    check(await visible(guest, "#btn-punch"), "주먹 버튼 표시");
    check(await visible(guest, "#joy"), "조이스틱 표시");
    check(!(await visible(guest, "#click-to-play")), "터치: '클릭해서 조작 시작' 숨김");
    check(await visible(desk, "#click-to-play"), "데스크톱: '클릭해서 조작 시작' 표시");
    check(!(await visible(desk, "#touch-actions")), "데스크톱: 터치 버튼 숨김");
    check(!(await visible(guest, "#rotate")), "가로 화면: 회전 안내 없음");
    await guest.screenshot({ path: path.join(OUT, "05-game-iphone.png") });
    await host.screenshot({ path: path.join(OUT, "06-game-android.png") });

    // 조이스틱: 왼쪽 화면을 눌러 위로 끌기(앞으로) 1.5초
    g = await state(guest);
    const x0 = g.x;
    const z0 = g.z;
    const tMove0 = Date.now();
    await touch(guest, "touchStart", 1, 140, 290);
    for (let i = 1; i <= 6; i++) {
      await touch(guest, "touchMove", 1, 140, 290 - i * 12);
      await wait(16);
    }
    await wait(150);
    const held = await state(guest);
    check(held.joyTransform.includes("translate3d"), `조이스틱이 손가락 자리로 이동 (${held.joyTransform})`);
    await guest.screenshot({ path: path.join(OUT, "07-joystick-held.png") });
    await wait(1300);
    // 동시에 오른쪽에서 시점 드래그 (멀티터치)
    const yaw0 = (await state(guest)).yaw;
    await touch(guest, "touchStart", 2, 620, 200);
    for (let i = 1; i <= 10; i++) {
      await touch(guest, "touchMove", 2, 620 + i * 10, 200);
      await wait(16);
    }
    await wait(300);
    const mid = await state(guest);
    const moved = Math.hypot(mid.x - x0, mid.z - z0);
    const speed = moved / ((Date.now() - tMove0) / 1000);
    check(moved > 0.8 && speed <= 1.6, `조이스틱으로 걷기 (${moved.toFixed(2)}m, 평균 ${speed.toFixed(2)}m/s, 걷기 1.5m/s 이하)`);
    const dyaw = Math.abs(((mid.yaw - yaw0 + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    check(dyaw > 0.4 && dyaw < 0.8, `조이스틱을 누른 채 오른쪽 드래그로 시점 회전 (${dyaw.toFixed(2)}rad, 기대 ≈ 0.62)`);
    // 손가락 떼기 (시점 손가락 먼저, 그다음 조이스틱)
    await touch(guest, "touchEnd", 2);
    await touch(guest, "touchEnd", 1);
    await wait(400);
    const after = await state(guest);
    await wait(400);
    const after2 = await state(guest);
    check(Math.hypot(after2.x - after.x, after2.z - after.z) < 0.02, "손가락을 떼면 멈춤");
    check(after2.joyTransform === "", "조이스틱이 제자리로 돌아감");

    // 화면 왼쪽 아래 구석을 누르기만 하면(끌지 않으면) 움직이지 않아야 한다
    const e0 = await state(guest);
    await touch(guest, "touchStart", 3, 10, 385);
    await wait(700);
    const e1 = await state(guest);
    await touch(guest, "touchEnd", 3);
    check(Math.hypot(e1.x - e0.x, e1.z - e0.z) < 0.02, `가장자리를 누르기만 하면 제자리 (${Math.hypot(e1.x - e0.x, e1.z - e0.z).toFixed(3)}m)`);

    // 버튼: 웅크리기 → 달리기(웅크리기 해제) → 주먹
    await tap(guest, "#btn-crouch");
    await wait(100);
    let s = await state(guest);
    check(s.crouch && (await guest.$eval("#btn-crouch", (e) => e.classList.contains("on"))), "웅크리기 버튼 켜짐");
    await tap(guest, "#btn-run");
    await wait(100);
    s = await state(guest);
    check(s.run && !s.crouch, "달리기 버튼을 켜면 웅크리기 해제");
    await tap(guest, "#btn-run");
    await wait(1100); // 이전 주먹 쿨다운이 없도록
    const animRec = guest.evaluate(
      () =>
        new Promise((resolve) => {
          const seen = new Set();
          const t0 = performance.now();
          const loop = (t) => {
            seen.add(window.__game.ownState()?.a);
            if (t - t0 < 1500) requestAnimationFrame(loop);
            else resolve([...seen]);
          };
          requestAnimationFrame(loop);
        }),
    );
    await tap(guest, "#btn-punch");
    await wait(60);
    s = await state(guest);
    check(s.cooldown > 0, `주먹 버튼 (쿨다운 ${s.cooldown.toFixed(2)}s)`);
    const anims = await animRec;
    check(anims.includes(5), `서버에 주먹 반영 (본 애니메이션 ${anims})`);

    // 웅크린 채 세로로 돌려도 웅크리기는 유지 (숨어 있다가 일어서면 정체가 드러남)
    await tap(guest, "#btn-crouch");
    await wait(100);
    check((await state(guest)).crouch, "웅크리기 켬");
    // 세로로 돌리면 회전 안내, 다시 가로로 돌리면 사라짐
    await guest.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isLandscape: false });
    await wait(400);
    check(await visible(guest, "#rotate"), "세로: 가로로 돌려 달라는 안내");
    check(!(await guest.evaluate(() => document.body.classList.contains("touch-active"))), "세로: 터치 조작 잠시 멈춤");
    await guest.screenshot({ path: path.join(OUT, "08-portrait-rotate.png") });
    check(!(await visible(guest, "#rotate-fs")), "아이폰: 회전 안내에 전체화면 버튼 없음 (지원 안 함)");
    await guest.setViewport({ width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isLandscape: true });
    await wait(500);
    check(!(await visible(guest, "#rotate")), "가로 복귀: 안내 사라짐");
    check((await state(guest)).crouch, "화면을 돌렸다 와도 웅크리기 유지");
    await tap(guest, "#btn-crouch");
    const size = await guest.evaluate(() => {
      const w = window.__game.world;
      const c = w.renderer.domElement;
      return { vw: w.viewWidth, vh: w.viewHeight, aspect: w.camera.aspect, cw: c.width, ch: c.height };
    });
    check(size.vw === 844 && size.vh === 390 && Math.abs(size.aspect - 844 / 390) < 1e-6, `회전 후 렌더러 크기·비율 갱신 (${size.vw}x${size.vh}, 버퍼 ${size.cw}x${size.ch})`);

    // 잠시 그대로 두고 네트워크 상태
    await wait(2500);
    const net = (await state(guest)).net;
    console.log(`   보간 지연 ${net.delay.toFixed(0)}ms, 흔들림 ${net.jitter.toFixed(1)}ms, 서버 입력 대기 ${net.queue.toFixed(2)}`);
    check(net.queue < 3, `서버 입력 대기열이 짧게 유지됨 (${net.queue.toFixed(2)})`);

    // 결과 화면: 방장·데스크톱이 나가면 게스트 승리. 살아남은 사람의 시점이 튀지 않아야 한다
    const camRec2 = recordCamera(guest, 1800);
    await desk.evaluate(() => window.__game.room.leave(true));
    await host.evaluate(() => window.__game.room.leave(true));
    check(await waitVisible(guest, "#result"), "게스트: 결과 화면");
    const cr2 = await camRec2;
    check(cr2.spike === 0 && cr2.maxJump < 3, `결과 화면 전환 때 시점이 튀지 않음 (프레임당 최대 ${cr2.maxJump.toFixed(2)}m)`);
    await wait(600);
    const title = await guest.$eval("#result-title", (e) => e.textContent);
    check(title.includes("게스트폰"), `승자 표시 (${title})`);
    const labels = await guest.$$eval("#labels div", (els) => els.map((e) => e.textContent));
    console.log("   이름표:", labels);
    await guest.screenshot({ path: path.join(OUT, "09-result-iphone.png") });
    check(await visible(guest, "#joy"), "결과 화면: 조이스틱으로 둘러보기 가능");
    check(!(await visible(guest, "#btn-punch")), "결과 화면: 행동 버튼 숨김");

    // 방장 화면은 처음 화면으로
    check(await waitVisible(host, "#home"), "나간 방장: 처음 화면");
    check(!(await host.evaluate(() => !!document.fullscreenElement)), "나가면 전체화면 해제");

    // 대기실 복귀 (결과 12초)
    check(await waitVisible(guest, "#lobby", 15000), "게스트: 대기실 복귀");
    await wait(1200);
    const back = await state(guest);
    check(!back.body.includes("touch-active"), "대기실: 터치 조작 숨김");
    await guest.screenshot({ path: path.join(OUT, "10-lobby-return.png") });
  } catch (e) {
    console.error("테스트 중단:", e);
    results.push({ ok: false, label: "예외: " + e.message });
  } finally {
    console.log("\n콘솔 오류/경고:", errors.length ? "\n  " + errors.join("\n  ") : "없음");
    const failed = results.filter((r) => !r.ok).length;
    console.log(failed ? `\n${failed}개 실패` : "\n모두 통과");
    await browser.close();
    process.exit(failed ? 1 : 0);
  }
})();
