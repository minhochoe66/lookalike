/**
 * 렌더러·조명·정적 맵.
 * 최적화: 정적 맵 전체를 정점 색으로 칠해 메시 1개로 병합한다(드로우콜 1개). 그림자 맵은 쓰지 않는다.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { MAP, MAP_HALF } from "@lookalike/shared";
import { onViewportChange } from "../screen";

const MAX_PIXEL_RATIO = 1.5;
const MIN_PIXEL_RATIO = 0.6;

export class World {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(65, 1, 0.1, 140);
  private crystals: THREE.Mesh[] = [];
  private crystalMats: THREE.MeshLambertMaterial[] = [];
  private pixelRatio: number;
  private slowTime = 0;
  private fastTime = 0;
  private width = 0;
  private height = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: window.devicePixelRatio < 2,
      powerPreference: "high-performance",
    });
    this.pixelRatio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
    this.renderer.setPixelRatio(this.pixelRatio);

    const sky = new THREE.Color(0xbfd4e6);
    this.scene.background = sky;
    this.scene.fog = new THREE.Fog(sky, 35, 95);
    this.scene.add(new THREE.HemisphereLight(0xdfeaff, 0x6b5b45, 1.4));
    const sun = new THREE.DirectionalLight(0xfff1d6, 1.8);
    sun.position.set(20, 35, 12);
    this.scene.add(sun);

    this.buildGround();
    this.buildStatic();
    this.buildBeacons();
    this.resize();
    // 회전·전체화면 전환·모바일 주소창 표시/숨김 모두 캔버스 크기 변화로 잡는다.
    // 크기가 바뀌었는데 렌더러를 그대로 두면 화면이 늘어나 보이거나 시점이 찌그러진다.
    onViewportChange(() => this.resize());
    if ("ResizeObserver" in window) new ResizeObserver(() => this.resize()).observe(canvas);
  }

  /** 캔버스가 실제로 차지하는 크기 (CSS px) */
  get viewWidth() {
    return this.width;
  }

  get viewHeight() {
    return this.height;
  }

  resize() {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    const max = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    if (this.pixelRatio > max) {
      this.pixelRatio = max;
      this.renderer.setPixelRatio(max);
    }
    if (w === this.width && h === this.height && this.renderer.getPixelRatio() === this.pixelRatio) return;
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // 세로로 긴 화면에서는 좌우가 너무 좁아지지 않게 세로 시야각을 넓힌다
    this.camera.fov = w >= h ? 65 : Math.min(90, 65 * Math.min(1.35, h / w));
    this.camera.updateProjectionMatrix();
  }

  /** 프레임이 계속 느리면 해상도를 낮추고, 여유가 생기면 다시 올린다 */
  adaptQuality(frameMs: number, dt: number) {
    if (document.hidden) return;
    if (frameMs > 24) {
      this.slowTime += dt;
      this.fastTime = 0;
    } else if (frameMs < 13) {
      this.fastTime += dt;
      this.slowTime = 0;
    } else {
      this.slowTime = this.fastTime = 0;
    }
    const max = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    if (this.slowTime > 2 && this.pixelRatio > MIN_PIXEL_RATIO) this.setPixelRatio(Math.max(MIN_PIXEL_RATIO, this.pixelRatio - 0.2));
    else if (this.fastTime > 5 && this.pixelRatio < max) this.setPixelRatio(Math.min(max, this.pixelRatio + 0.2));
  }

  private setPixelRatio(pr: number) {
    this.pixelRatio = pr;
    this.slowTime = this.fastTime = 0;
    this.renderer.setPixelRatio(pr);
    this.width = this.height = 0; // 크기가 같아도 버퍼를 새 비율로 다시 잡게 한다
    this.resize();
  }

  get currentPixelRatio() {
    return this.pixelRatio;
  }

  /** 내가 활성화한 신호탑은 금색, 아직이면 하늘색 */
  setBeaconsActivated(ids: number[]) {
    MAP.beacons.forEach((b, i) => {
      const on = ids.includes(b.id);
      this.crystalMats[i].color.set(on ? 0xf2b544 : 0x6fd3ff);
      this.crystalMats[i].emissive.set(on ? 0x6b4700 : 0x0b4a66);
    });
  }

  update(time: number) {
    for (const c of this.crystals) {
      c.rotation.y = time * 0.0012;
      c.position.y = 3.0 + Math.sin(time * 0.002) * 0.08;
    }
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  private buildGround() {
    const size = 256;
    const cv = document.createElement("canvas");
    cv.width = cv.height = size;
    const g = cv.getContext("2d")!;
    g.fillStyle = "#b9b0a0";
    g.fillRect(0, 0, size, size);
    g.strokeStyle = "rgba(80,70,55,0.35)";
    g.lineWidth = 3;
    for (let i = 0; i <= 4; i++) {
      g.beginPath();
      g.moveTo(0, (i * size) / 4);
      g.lineTo(size, (i * size) / 4);
      g.stroke();
      for (let j = 0; j < 4; j++) {
        const off = i % 2 ? size / 8 : 0;
        g.beginPath();
        g.moveTo(off + (j * size) / 4, (i * size) / 4);
        g.lineTo(off + (j * size) / 4, ((i + 1) * size) / 4);
        g.stroke();
      }
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(MAP_HALF / 2, MAP_HALF / 2);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());

    const plaza = new THREE.Mesh(
      new THREE.PlaneGeometry(MAP_HALF * 2 + 2, MAP_HALF * 2 + 2).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ map: tex }),
    );
    this.scene.add(plaza);

    const grass = new THREE.Mesh(
      new THREE.PlaneGeometry(300, 300).rotateX(-Math.PI / 2).translate(0, -0.02, 0),
      new THREE.MeshLambertMaterial({ color: 0x7c9a5c }),
    );
    this.scene.add(grass);
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rotY = 0) => {
      geo.rotateY(rotY);
      geo.translate(x, y, z);
      const g = geo.index ? geo.toNonIndexed() : geo;
      g.deleteAttribute("uv");
      const c = new THREE.Color(color);
      const n = g.getAttribute("position").count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        arr[i * 3] = c.r;
        arr[i * 3 + 1] = c.g;
        arr[i * 3 + 2] = c.b;
      }
      g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
      parts.push(g);
    };
    const canopy = [0xc0504d, 0x4f81bd, 0x9bbb59, 0xf79646, 0x8064a2];
    let stallIdx = 0;

    for (const s of MAP.solids) {
      if (s.kind === "box") {
        if (s.look === "wall") {
          add(new THREE.BoxGeometry(s.hw * 2, s.h, s.hd * 2), 0x8d8a83, s.x, s.h / 2, s.z);
        } else if (s.look === "crate") {
          add(new THREE.BoxGeometry(s.hw * 2, s.h, s.hd * 2), 0x8a6239, s.x, s.h / 2, s.z);
        } else {
          // 노점: 판매대 + 기둥 + 천막
          const w = s.hw * 2;
          const d = s.hd * 2;
          add(new THREE.BoxGeometry(w, 1.0, d), 0x9c7046, s.x, 0.5, s.z);
          for (const [px, pz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
            add(new THREE.BoxGeometry(0.1, 2.1, 0.1), 0x5e4630, s.x + (px * (w - 0.1)) / 2, 1.05, s.z + (pz * (d - 0.1)) / 2);
          }
          add(new THREE.BoxGeometry(w + 0.4, 0.14, d + 0.4), canopy[stallIdx++ % canopy.length], s.x, 2.17, s.z);
        }
      } else {
        switch (s.look) {
          case "fountain":
            add(new THREE.CylinderGeometry(s.r, s.r + 0.15, s.h, 24), 0xa9a49a, s.x, s.h / 2, s.z);
            add(new THREE.CylinderGeometry(s.r - 0.35, s.r - 0.35, 0.05, 24), 0x5aa9d6, s.x, s.h + 0.01, s.z);
            add(new THREE.CylinderGeometry(0.35, 0.5, 2.0, 10), 0xa9a49a, s.x, 1.0, s.z);
            break;
          case "tree":
            add(new THREE.CylinderGeometry(0.2, 0.3, 1.8, 6), 0x6b4a2f, s.x, 0.9, s.z);
            add(new THREE.ConeGeometry(1.5, 2.4, 7), 0x4f7d3a, s.x, 2.6, s.z);
            add(new THREE.ConeGeometry(1.1, 1.8, 7), 0x5c8c44, s.x, 3.6, s.z);
            break;
          case "lamp":
            add(new THREE.CylinderGeometry(0.07, 0.1, s.h, 6), 0x2f3237, s.x, s.h / 2, s.z);
            add(new THREE.BoxGeometry(0.35, 0.35, 0.35), 0xf3e3a6, s.x, s.h + 0.1, s.z);
            break;
          case "beacon":
            add(new THREE.CylinderGeometry(0.45, 0.6, 2.4, 8), 0x4c5563, s.x, 1.2, s.z);
            add(new THREE.CylinderGeometry(0.75, 0.75, 0.15, 8), 0x3b424d, s.x, 0.075, s.z);
            break;
        }
      }
    }
    for (const b of MAP.bushes) {
      const g = new THREE.IcosahedronGeometry(1, 1);
      g.scale(b.r, 0.8, b.r);
      add(g, 0x48703a, b.x, 0.45, b.z);
    }

    const merged = mergeGeometries(parts, false);
    if (!merged) throw new Error("맵 병합 실패");
    merged.computeVertexNormals();
    for (const p of parts) p.dispose();
    this.scene.add(new THREE.Mesh(merged, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
  }

  private buildBeacons() {
    const geo = new THREE.OctahedronGeometry(0.45, 0);
    for (const b of MAP.beacons) {
      const mat = new THREE.MeshLambertMaterial({ color: 0x6fd3ff, emissive: 0x0b4a66 });
      const m = new THREE.Mesh(geo, mat);
      m.position.set(b.x, 3.0, b.z);
      this.scene.add(m);
      this.crystals.push(m);
      this.crystalMats.push(mat);
    }
  }
}
