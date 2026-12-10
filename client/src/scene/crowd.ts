/**
 * 똑같이 생긴 캐릭터 무리를 인스턴싱으로 그린다.
 * 최적화:
 *  - 몸통·머리·팔·다리·그림자 InstancedMesh 5개 → 캐릭터 수와 상관없이 드로우콜 5개
 *  - 스키닝 없이 부위별 행렬로 절차적 애니메이션
 *  - 프레임마다 시야 밖 캐릭터를 빼고 보이는 것만 채운다
 *  - 계산용 객체를 재사용해서 프레임마다 메모리를 새로 만들지 않는다
 */
import * as THREE from "three";
import { Anim } from "@lookalike/shared";

export interface Pose {
  x: number;
  z: number;
  rot: number;
  anim: number;
  /** 걸음 주기 (이동 거리로 누적) */
  phase: number;
  /** 현재 애니메이션이 시작된 시각 (ms) */
  animStart: number;
}

const HIP = 0.9;
const COAT = 0x56688c;
const SKIN = 0xe2b996;
const PANTS = 0x3a3e48;

export class Crowd {
  private torso: THREE.InstancedMesh;
  private head: THREE.InstancedMesh;
  private arms: THREE.InstancedMesh;
  private legs: THREE.InstancedMesh;
  private shadows: THREE.InstancedMesh;
  private n = 0;
  visibleCount = 0;

  private frustum = new THREE.Frustum();
  private pv = new THREE.Matrix4();
  private sphere = new THREE.Sphere(new THREE.Vector3(), 1.3);
  private root = new THREE.Matrix4();
  private upper = new THREE.Matrix4();
  private out = new THREE.Matrix4();
  private local = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3();

  constructor(scene: THREE.Scene, private capacity = 160) {
    const mat = (c: number) => new THREE.MeshLambertMaterial({ color: c });

    const torsoGeo = new THREE.CapsuleGeometry(0.2, 0.3, 3, 8);
    torsoGeo.scale(1.15, 1, 0.72);
    torsoGeo.translate(0, 0.33, 0);
    const headGeo = new THREE.SphereGeometry(0.15, 10, 8);
    headGeo.scale(1, 1.1, 1);
    const armGeo = new THREE.CapsuleGeometry(0.065, 0.46, 2, 6);
    armGeo.translate(0, -0.26, 0);
    const legGeo = new THREE.CapsuleGeometry(0.085, 0.72, 2, 6);
    legGeo.translate(0, -0.44, 0);

    this.torso = this.makeMesh(scene, torsoGeo, mat(COAT), capacity);
    this.head = this.makeMesh(scene, headGeo, mat(SKIN), capacity);
    this.arms = this.makeMesh(scene, armGeo, mat(COAT), capacity * 2);
    this.legs = this.makeMesh(scene, legGeo, mat(PANTS), capacity * 2);
    this.shadows = this.makeMesh(scene, makeShadowGeo(), makeShadowMat(), capacity);
    this.shadows.renderOrder = -1;
  }

  private makeMesh(scene: THREE.Scene, g: THREE.BufferGeometry, m: THREE.Material, count: number) {
    const mesh = new THREE.InstancedMesh(g, m, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false; // 컬링은 add()에서 캐릭터 단위로 직접 한다
    mesh.count = 0;
    scene.add(mesh);
    return mesh;
  }

  begin(camera: THREE.Camera) {
    this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    this.n = 0;
  }

  add(pose: Pose, now: number) {
    if (this.n >= this.capacity) return;
    this.sphere.center.set(pose.x, 0.9, pose.z);
    if (!this.frustum.intersectsSphere(this.sphere)) return;

    const i = this.n++;
    const t = (now - pose.animStart) / 1000;
    let hip = HIP;
    let lean = 0;
    let swing = 0;
    let armAmp = 0.8;
    let legScale = 1;
    let wobble = 0;
    let armOut = 0.06;
    let armL = 0;
    let armR = 0;
    let bob = 0;
    const dead = pose.anim === Anim.Dead;

    switch (pose.anim) {
      case Anim.Walk:
        swing = Math.sin(pose.phase) * 0.5;
        bob = Math.abs(Math.cos(pose.phase)) * 0.03;
        break;
      case Anim.Run:
        swing = Math.sin(pose.phase) * 0.95;
        armAmp = 0.9;
        lean = 0.25;
        bob = Math.abs(Math.cos(pose.phase)) * 0.07;
        break;
      case Anim.CrouchIdle:
      case Anim.CrouchWalk:
        hip = 0.56;
        legScale = 0.62;
        lean = 0.45;
        armAmp = 0.5;
        if (pose.anim === Anim.CrouchWalk) swing = Math.sin(pose.phase) * 0.35;
        break;
      case Anim.Punch: {
        const k = t < 0.08 ? t / 0.08 : Math.max(0, 1 - (t - 0.22) / 0.15);
        armR = -1.6 * k;
        lean = 0.12 * k;
        break;
      }
      case Anim.Interact:
        armL = armR = -1.15;
        bob = Math.sin(t * 10) * 0.02;
        break;
      case Anim.Stunned:
        wobble = Math.sin(t * 14) * 0.18;
        armOut = 0.5;
        break;
    }

    // 루트: 발 위치 기준
    if (dead) {
      this.e.set(-Math.PI / 2, pose.rot, 0, "YXZ");
      this.set(this.root, null, pose.x, 0.16, pose.z, this.e, 1, 1, 1);
    } else {
      this.e.set(0, pose.rot, 0);
      this.set(this.root, null, pose.x, bob, pose.z, this.e, 1, 1, 1);
    }

    // 다리 (왼쪽 = +X)
    for (let k = 0; k < 2; k++) {
      const side = k === 0 ? 1 : -1;
      const ang = side === 1 ? -swing : swing;
      this.e.set(ang, 0, 0);
      this.set(this.out, this.root, side * 0.11, hip, 0, this.e, 1, legScale, 1);
      this.legs.setMatrixAt(i * 2 + k, this.out);
    }

    // 상체
    this.e.set(lean, 0, wobble);
    this.set(this.upper, this.root, 0, hip, 0, this.e, 1, 1, 1);
    this.torso.setMatrixAt(i, this.upper);
    this.e.set(0, 0, 0);
    this.set(this.out, this.upper, 0, 0.8, 0, this.e, 1, 1, 1);
    this.head.setMatrixAt(i, this.out);

    // 팔: 반대쪽 다리와 같이 흔든다
    for (let k = 0; k < 2; k++) {
      const side = k === 0 ? 1 : -1;
      const ang = (side === 1 ? swing : -swing) * armAmp + (side === 1 ? armL : armR);
      this.e.set(ang, 0, side * armOut);
      this.set(this.out, this.upper, side * 0.29, 0.6, 0, this.e, 1, 1, 1);
      this.arms.setMatrixAt(i * 2 + k, this.out);
    }

    // 바닥 그림자
    this.e.set(0, 0, 0);
    const sh = dead ? 1.4 : 1;
    this.set(this.out, null, pose.x, 0.02, pose.z, this.e, sh, 1, sh);
    this.shadows.setMatrixAt(i, this.out);
  }

  end() {
    const n = this.n;
    this.visibleCount = n;
    this.torso.count = this.head.count = this.shadows.count = n;
    this.arms.count = this.legs.count = n * 2;
    // 전체 용량(160명분) 대신 이번 프레임에 채운 만큼만 GPU로 올린다
    upload(this.torso, n);
    upload(this.head, n);
    upload(this.shadows, n);
    upload(this.arms, n * 2);
    upload(this.legs, n * 2);
  }

  /** out = parent × (이동 · 회전 · 크기) */
  private set(
    out: THREE.Matrix4,
    parent: THREE.Matrix4 | null,
    x: number,
    y: number,
    z: number,
    e: THREE.Euler,
    sx: number,
    sy: number,
    sz: number,
  ) {
    this.p.set(x, y, z);
    this.q.setFromEuler(e);
    this.s.set(sx, sy, sz);
    if (!parent) {
      out.compose(this.p, this.q, this.s);
      return;
    }
    this.local.compose(this.p, this.q, this.s);
    out.multiplyMatrices(parent, this.local);
  }
}

function upload(mesh: THREE.InstancedMesh, count: number) {
  if (count === 0) return; // 그릴 게 없으면 올릴 것도 없다
  const attr = mesh.instanceMatrix;
  attr.clearUpdateRanges();
  attr.addUpdateRange(0, count * 16);
  attr.needsUpdate = true;
}

function makeShadowGeo() {
  return new THREE.PlaneGeometry(0.9, 0.9).rotateX(-Math.PI / 2);
}

function makeShadowMat() {
  const size = 64;
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  const g = cv.getContext("2d")!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "rgba(0,0,0,0.55)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(cv);
  return new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
}
