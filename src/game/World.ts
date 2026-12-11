import * as THREE from 'three';
import type { MapDef, MapPoint, MapTheme, StageDef } from './types';

// MECH TACTICS 2: 넓은 지형(언덕·나무·바위·수풀)과 전장의 안개.
// 지형은 스테이지 id로 시드를 정해 같은 스테이지는 늘 같은 모양이다 (목표 위치 후보만 무작위).

/** 안개 격자 한 칸의 크기 (게임 단위) */
const FOG_CELL = 2;
/** 가 본 적 있지만 지금은 보이지 않는 곳의 밝기 (0~255) */
const FOG_EXPLORED = 105;
/** 이 높이 이상이면 고지대 (사거리·시야 보너스) */
export const HIGH_GROUND = 2.6;

export interface Obstacle {
  x: number;
  z: number;
  r: number;
  kind: 'tree' | 'rock';
  /** 높이 (적 탄을 막는 판정) */
  h?: number;
}

export interface Bush {
  x: number;
  z: number;
  r: number;
}

export interface Pickup {
  kind: 'repair' | 'cache';
  pos: THREE.Vector3;
  mesh: THREE.Group;
  taken: boolean;
}

export interface VisionSource {
  x: number;
  z: number;
  r: number;
}

interface Palette {
  ground: number;
  hill: number;
  trunk: number;
  canopy: number;
  rock: number;
  bush: number;
  /** 바늘잎(원뿔) 나무 비율 */
  pine: number;
  /** 나무·바위 수 보정 */
  treeMul: number;
  rockMul: number;
  bg: number;
}

const PALETTES: Record<MapTheme, Palette> = {
  grass: { ground: 0x3f5f2c, hill: 0x71834a, trunk: 0x5a3d26, canopy: 0x2f6e30, rock: 0x7c7c76, bush: 0x2e5f28, pine: 0.35, treeMul: 1, rockMul: 1, bg: 0x0b0f16 },
  dry: { ground: 0x6d6a3b, hill: 0x8f7d4b, trunk: 0x5e452c, canopy: 0x68792c, rock: 0x86796a, bush: 0x5d6b2b, pine: 0.2, treeMul: 0.7, rockMul: 1.3, bg: 0x0f0e0b },
  swamp: { ground: 0x2c3c28, hill: 0x485a39, trunk: 0x3d3326, canopy: 0x2b4b2b, rock: 0x55605a, bush: 0x2a4d33, pine: 0.15, treeMul: 1.2, rockMul: 0.6, bg: 0x090d0b },
  desert: { ground: 0xa9844f, hill: 0xc6a067, trunk: 0x6b5232, canopy: 0x5e7a3a, rock: 0x9a7a58, bush: 0x7a7a3a, pine: 0, treeMul: 0.25, rockMul: 1.8, bg: 0x120e09 },
  snow: { ground: 0xd5dde6, hill: 0xf4f7fb, trunk: 0x4a3a2c, canopy: 0x2f5446, rock: 0x7f8792, bush: 0x56705f, pine: 0.85, treeMul: 1, rockMul: 1.1, bg: 0x0c1016 },
  ash: { ground: 0x3a3532, hill: 0x5c534c, trunk: 0x2e2620, canopy: 0x3b3129, rock: 0x4a4440, bush: 0x47392b, pine: 0.4, treeMul: 0.7, rockMul: 1.4, bg: 0x0d0b0a },
};

/** 시드 고정 난수 (mulberry32) */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 전투 지형. 높이·충돌·은폐·안개·미니맵을 담당한다. */
export class World {
  readonly group = new THREE.Group();
  readonly size: number;
  readonly theme: MapTheme;
  readonly palette: Palette;
  readonly start: THREE.Vector3;
  /** 작전 목표 위치 (적 기지·전초기지). 없으면 null */
  readonly site: THREE.Vector3 | null;
  /** 아군 기지 위치 (방어 작전) */
  readonly base: THREE.Vector3 | null;
  /** 브리핑·미니맵에 표시하는 목표 추정 범위 (실제 위치를 포함하는 원) */
  readonly siteHint: { x: number; z: number; r: number } | null;
  readonly obstacles: Obstacle[] = [];
  readonly bushes: Bush[] = [];
  readonly pickups: Pickup[] = [];

  /** 안개 격자 */
  readonly fogN: number;
  private explored: Uint8Array;
  private exploredCount = 0;
  private fogData: Uint8Array<ArrayBuffer>;
  private fogTex: THREE.DataTexture;
  private fogUniforms: Record<string, THREE.IUniform>;
  private visionSources: VisionSource[] = [];
  /** 미니맵용 칸별 지형 색 (RGB) */
  readonly mapColors: Uint8Array;

  private hills: { x: number; z: number; a: number; s: number }[] = [];
  private flats: { x: number; z: number; r: number }[] = [];
  /** 장애물 공간 분할 (칸 8) */
  private grid = new Map<number, Obstacle[]>();
  private disposables: { dispose(): void }[] = [];

  constructor(stage: StageDef) {
    const def: MapDef = stage.map;
    this.size = def.size;
    this.theme = def.theme;
    this.palette = PALETTES[def.theme];
    const rand = rng(stage.id * 7919 + 17);
    const S = this.size;
    const toWorld = (p: MapPoint) => new THREE.Vector3(p[0] * S * 0.88, 0, p[1] * S * 0.88);

    // ─ 주요 지점 (목표 후보만 매번 무작위) ─
    this.start = toWorld(def.start ?? [0, 0.85]);
    const m = stage.mission;
    const sites = m.sites ?? [];
    this.site = sites.length ? toWorld(sites[Math.floor(Math.random() * sites.length)]) : null;
    if (this.site && sites.length > 1) {
      // 후보 전체를 감싸는 원을 추정 범위로 보여 준다
      const pts = sites.map(toWorld);
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const cz = pts.reduce((s, p) => s + p.z, 0) / pts.length;
      const r = Math.max(...pts.map((p) => Math.hypot(p.x - cx, p.z - cz))) + 12;
      this.siteHint = { x: cx, z: cz, r };
    } else if (this.site) {
      this.siteHint = { x: this.site.x + (rand() - 0.5) * 10, z: this.site.z + (rand() - 0.5) * 10, r: 16 };
    } else {
      this.siteHint = null;
    }
    this.base = m.type === 'defend' ? toWorld(m.base ?? [0, 0.6]) : null;

    this.flats.push({ x: this.start.x, z: this.start.z, r: 9 });
    if (this.site) this.flats.push({ x: this.site.x, z: this.site.z, r: 15 });
    // 목표 후보 지점은 모두 평평하게 비워 둔다 (어느 곳이 골라져도 지형이 같도록)
    for (const p of sites.map(toWorld)) this.flats.push({ x: p.x, z: p.z, r: 15 });
    if (this.base) this.flats.push({ x: this.base.x, z: this.base.z, r: 10 });

    // ─ 언덕 ─
    for (let i = 0; i < def.hills; i++) {
      this.hills.push({
        x: (rand() * 2 - 1) * S,
        z: (rand() * 2 - 1) * S,
        a: 2.5 + rand() * 3.5,
        s: 6 + rand() * 7,
      });
    }

    // ─ 장애물 배치 ─
    const pal = this.palette;
    const clear = (x: number, z: number, pad: number) => {
      if (Math.abs(x) > S - 2 || Math.abs(z) > S - 2) return false;
      for (const f of this.flats) if (Math.hypot(x - f.x, z - f.z) < f.r + pad) return false;
      return true;
    };
    const farFromObstacles = (x: number, z: number, r: number) => {
      for (const o of this.nearbyObstacles(x, z, r + 4)) if (Math.hypot(o.x - x, o.z - z) < o.r + r + 0.4) return false;
      return true;
    };
    const treeData: { x: number; z: number; s: number; pine: boolean }[] = [];
    const treeTotal = Math.round(def.trees * pal.treeMul);
    // 나무는 숲(무리)으로 모으고 일부만 흩어 놓는다
    const forests = Array.from({ length: Math.max(2, Math.round(treeTotal / 22)) }, () => ({
      x: (rand() * 2 - 1) * S * 0.9,
      z: (rand() * 2 - 1) * S * 0.9,
      r: 5 + rand() * 9,
    }));
    for (let i = 0, tries = 0; i < treeTotal && tries < treeTotal * 20; tries++) {
      let x: number;
      let z: number;
      if (rand() < 0.75) {
        const f = forests[Math.floor(rand() * forests.length)];
        const a = rand() * Math.PI * 2;
        const d = Math.sqrt(rand()) * f.r;
        x = f.x + Math.cos(a) * d;
        z = f.z + Math.sin(a) * d;
      } else {
        x = (rand() * 2 - 1) * S;
        z = (rand() * 2 - 1) * S;
      }
      const s = 0.8 + rand() * 0.6;
      const r = 0.55 * s;
      if (!clear(x, z, 1) || !farFromObstacles(x, z, r + 0.6)) continue;
      this.addObstacle({ x, z, r, kind: 'tree', h: 5 * s });
      treeData.push({ x, z, s, pine: rand() < pal.pine });
      i++;
    }
    const rockData: { x: number; z: number; sx: number; sy: number; sz: number; rot: number }[] = [];
    const rockTotal = Math.round(def.rocks * pal.rockMul);
    for (let i = 0, tries = 0; i < rockTotal && tries < rockTotal * 20; tries++) {
      const x = (rand() * 2 - 1) * S;
      const z = (rand() * 2 - 1) * S;
      const big = rand() < 0.25;
      const sx = (big ? 2 : 0.9) + rand() * (big ? 1.6 : 1);
      const sz = sx * (0.7 + rand() * 0.5);
      const sy = (0.5 + rand() * 0.6) * Math.min(sx, 2.4);
      const r = (sx + sz) * 0.45;
      if (!clear(x, z, 2) || !farFromObstacles(x, z, r)) continue;
      this.addObstacle({ x, z, r, kind: 'rock', h: sy * 1.1 });
      rockData.push({ x, z, sx, sy, sz, rot: rand() * Math.PI * 2 });
      i++;
    }
    for (let i = 0, tries = 0; i < def.bushes && tries < def.bushes * 20; tries++) {
      // 수풀도 숲 가장자리에 많이 둔다
      let x: number;
      let z: number;
      if (rand() < 0.5) {
        const f = forests[Math.floor(rand() * forests.length)];
        const a = rand() * Math.PI * 2;
        x = f.x + Math.cos(a) * (f.r + rand() * 4);
        z = f.z + Math.sin(a) * (f.r + rand() * 4);
      } else {
        x = (rand() * 2 - 1) * S;
        z = (rand() * 2 - 1) * S;
      }
      const r = 1.6 + rand() * 1.4;
      if (!clear(x, z, 0) || !farFromObstacles(x, z, 0.2)) continue;
      this.bushes.push({ x, z, r });
      i++;
    }

    // ─ 안개 ─
    this.fogN = Math.ceil((S * 2) / FOG_CELL);
    const n = this.fogN;
    this.explored = new Uint8Array(n * n);
    this.fogData = new Uint8Array(n * n);
    this.fogTex = new THREE.DataTexture(this.fogData, n, n, THREE.RedFormat, THREE.UnsignedByteType);
    this.fogTex.magFilter = THREE.LinearFilter;
    this.fogTex.minFilter = THREE.LinearFilter;
    this.fogTex.wrapS = this.fogTex.wrapT = THREE.ClampToEdgeWrapping;
    this.fogTex.needsUpdate = true;
    this.fogUniforms = {
      uFowTex: { value: this.fogTex },
      uFowRect: { value: new THREE.Vector4(-S, -S, S * 2, S * 2) },
      uFowColor: { value: new THREE.Color(pal.bg) },
    };
    this.disposables.push(this.fogTex);

    this.mapColors = new Uint8Array(n * n * 3);
    this.buildMeshes(treeData, rockData);
    this.buildMapColors();
    this.placePickups(def.pickups, rand);
  }

  /** 배경색 (안개 색) */
  get background(): number {
    return this.palette.bg;
  }

  // ─── 높이 ─────────────────────────────────────────────

  height(x: number, z: number): number {
    let h = 0;
    for (const k of this.hills) {
      const dx = x - k.x;
      const dz = z - k.z;
      h += k.a * Math.exp(-(dx * dx + dz * dz) / (2 * k.s * k.s));
    }
    let mask = 1;
    for (const f of this.flats) mask = Math.min(mask, smoothstep(f.r, f.r + 9, Math.hypot(x - f.x, z - f.z)));
    return h * mask;
  }

  // ─── 충돌·은폐 ─────────────────────────────────────────

  private key(cx: number, cz: number): number {
    return (cx + 512) * 1024 + (cz + 512);
  }

  addObstacle(o: Obstacle): void {
    this.obstacles.push(o);
    const c = 8;
    const x0 = Math.floor((o.x - o.r) / c);
    const x1 = Math.floor((o.x + o.r) / c);
    const z0 = Math.floor((o.z - o.r) / c);
    const z1 = Math.floor((o.z + o.r) / c);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const k = this.key(cx, cz);
        let list = this.grid.get(k);
        if (!list) this.grid.set(k, (list = []));
        list.push(o);
      }
    }
  }

  /** (x, z) 주변 반경 r 안에 걸칠 수 있는 장애물 */
  nearbyObstacles(x: number, z: number, r: number): Obstacle[] {
    const c = 8;
    const out = new Set<Obstacle>();
    for (let cx = Math.floor((x - r) / c); cx <= Math.floor((x + r) / c); cx++) {
      for (let cz = Math.floor((z - r) / c); cz <= Math.floor((z + r) / c); cz++) {
        const list = this.grid.get(this.key(cx, cz));
        if (list) for (const o of list) out.add(o);
      }
    }
    return [...out];
  }

  /** 반경 radius의 원이 장애물과 지도 경계 밖으로 나가지 않게 밀어낸다. 부딪혔으면 true */
  collide(p: THREE.Vector3, radius: number): boolean {
    let hit = false;
    for (const o of this.nearbyObstacles(p.x, p.z, radius)) {
      const dx = p.x - o.x;
      const dz = p.z - o.z;
      const min = o.r + radius;
      const d2 = dx * dx + dz * dz;
      if (d2 >= min * min) continue;
      const d = Math.sqrt(d2) || 1e-4;
      p.x = o.x + (dx / d) * min;
      p.z = o.z + (dz / d) * min;
      hit = true;
    }
    const lim = this.size - 1 - radius;
    if (Math.abs(p.x) > lim) {
      p.x = Math.sign(p.x) * lim;
      hit = true;
    }
    if (Math.abs(p.z) > lim) {
      p.z = Math.sign(p.z) * lim;
      hit = true;
    }
    return hit;
  }

  /** 지도 경계 밖으로만 나가지 않게 한다 (날고 있을 때는 장애물을 넘는다) */
  clampBounds(p: THREE.Vector3, radius: number): void {
    const lim = this.size - 1 - radius;
    p.x = THREE.MathUtils.clamp(p.x, -lim, lim);
    p.z = THREE.MathUtils.clamp(p.z, -lim, lim);
  }

  /** 앞으로 가는 길이 장애물에 막히면 돌아갈 방향(접선)을 섞어 준다. dir은 정규화된 수평 방향 */
  steer(p: THREE.Vector3, dir: THREE.Vector3, radius: number, look = 3): THREE.Vector3 {
    let best: Obstacle | null = null;
    let bestAlong = Infinity;
    for (const o of this.nearbyObstacles(p.x + dir.x * look * 0.5, p.z + dir.z * look * 0.5, look + radius)) {
      const rx = o.x - p.x;
      const rz = o.z - p.z;
      const along = rx * dir.x + rz * dir.z;
      if (along <= 0 || along > look + o.r) continue;
      const side = Math.abs(rx * dir.z - rz * dir.x);
      if (side < o.r + radius && along < bestAlong) {
        best = o;
        bestAlong = along;
      }
    }
    if (!best) return dir;
    // 장애물 중심의 반대쪽 옆으로 비켜 간다
    const rx = best.x - p.x;
    const rz = best.z - p.z;
    let tx = dir.z;
    let tz = -dir.x;
    if (tx * rx + tz * rz > 0) {
      tx = -tx;
      tz = -tz;
    }
    return new THREE.Vector3(dir.x * 0.4 + tx, 0, dir.z * 0.4 + tz).normalize();
  }

  inBush(x: number, z: number): boolean {
    for (const b of this.bushes) if (Math.hypot(x - b.x, z - b.z) < b.r) return true;
    return false;
  }

  /** 지도 경계 안에서 장애물이 없는 가까운 지점을 찾는다 (적 등장 위치 보정) */
  freeSpot(x: number, z: number, radius: number): THREE.Vector3 {
    const p = new THREE.Vector3(x, 0, z);
    for (let i = 0; i < 4; i++) this.collide(p, radius);
    return p;
  }

  // ─── 안개 ─────────────────────────────────────────────

  /** 시야를 갱신한다. sources 안은 밝게, 가 본 곳은 어둡게, 나머지는 가린다 */
  updateVision(sources: VisionSource[]): void {
    this.visionSources = sources;
    const n = this.fogN;
    const S = this.size;
    const ex = this.explored;
    const data = this.fogData;
    for (let i = 0; i < data.length; i++) data[i] = ex[i] ? FOG_EXPLORED : 0;
    for (const s of sources) {
      const c0 = Math.max(0, Math.floor((s.x - s.r + S) / FOG_CELL));
      const c1 = Math.min(n - 1, Math.floor((s.x + s.r + S) / FOG_CELL));
      const r0 = Math.max(0, Math.floor((s.z - s.r + S) / FOG_CELL));
      const r1 = Math.min(n - 1, Math.floor((s.z + s.r + S) / FOG_CELL));
      for (let r = r0; r <= r1; r++) {
        const cz = -S + (r + 0.5) * FOG_CELL;
        for (let c = c0; c <= c1; c++) {
          const cx = -S + (c + 0.5) * FOG_CELL;
          const d = Math.hypot(cx - s.x, cz - s.z);
          if (d > s.r) continue;
          const i = r * n + c;
          if (!ex[i]) {
            ex[i] = 1;
            this.exploredCount++;
          }
          const v = FOG_EXPLORED + (255 - FOG_EXPLORED) * Math.min(1, (s.r - d) / 4);
          if (v > data[i]) data[i] = v;
        }
      }
    }
    this.fogTex.needsUpdate = true;
  }

  /** 지금 시야 안인지 (적 표시·조준 판정) */
  isVisible(x: number, z: number, margin = 0): boolean {
    for (const s of this.visionSources) if (Math.hypot(x - s.x, z - s.z) <= s.r + margin) return true;
    return false;
  }

  isExplored(x: number, z: number): boolean {
    const n = this.fogN;
    const c = Math.floor((x + this.size) / FOG_CELL);
    const r = Math.floor((z + this.size) / FOG_CELL);
    if (c < 0 || r < 0 || c >= n || r >= n) return false;
    return this.explored[r * n + c] === 1;
  }

  get exploredRatio(): number {
    return this.exploredCount / (this.fogN * this.fogN);
  }

  /** 칸별 안개 밝기 (0~255). 미니맵이 읽는다 */
  get fog(): Uint8Array {
    return this.fogData;
  }

  /** 재질에 안개를 입힌다: 월드 좌표로 안개 텍스처를 읽어 가려진 곳을 배경색으로 덮는다 */
  patch<T extends THREE.Material>(mat: T): T {
    const uniforms = this.fogUniforms;
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vFowXZ;')
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          vec4 fowP = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            fowP = instanceMatrix * fowP;
          #endif
          vFowXZ = (modelMatrix * fowP).xz;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec2 vFowXZ;\nuniform sampler2D uFowTex;\nuniform vec4 uFowRect;\nuniform vec3 uFowColor;',
        )
        .replace(
          '#include <dithering_fragment>',
          `#include <dithering_fragment>
          float fow = texture2D(uFowTex, (vFowXZ - uFowRect.xy) / uFowRect.zw).r;
          gl_FragColor.rgb = mix(uFowColor, gl_FragColor.rgb, fow);`,
        );
    };
    mat.customProgramCacheKey = () => 'fog-of-war';
    this.disposables.push(mat);
    return mat;
  }

  // ─── 메시 ─────────────────────────────────────────────

  private std(color: number, opts: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
    return this.patch(new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0.05, ...opts }));
  }

  private buildMeshes(
    trees: { x: number; z: number; s: number; pine: boolean }[],
    rocks: { x: number; z: number; sx: number; sy: number; sz: number; rot: number }[],
  ): void {
    const S = this.size;
    const pal = this.palette;
    const extra = 14;
    const span = (S + extra) * 2;
    const segs = Math.min(200, Math.round(span / 1.4));

    // 지면: 높이와 테마 색 (높을수록 언덕 색)
    const geo = new THREE.PlaneGeometry(span, span, segs, segs).rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const cg = new THREE.Color(pal.ground);
    const ch = new THREE.Color(pal.hill);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = this.height(x, z);
      pos.setY(i, h);
      const noise = Math.sin(x * 0.37 + z * 0.11) * Math.sin(z * 0.29 - x * 0.07) * 0.06;
      c.copy(cg).lerp(ch, Math.min(1, h / 5));
      c.offsetHSL(0, 0, noise);
      // 지도 밖은 어둡게
      if (Math.abs(x) > S || Math.abs(z) > S) c.multiplyScalar(0.45);
      colors.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const ground = new THREE.Mesh(geo, this.std(0xffffff, { vertexColors: true }));
    ground.receiveShadow = true;
    this.group.add(ground);
    this.disposables.push(geo);

    // 지도 경계선
    const edgeMat = this.std(0x331a0a, { emissive: 0xff8a3d, emissiveIntensity: 1.6 });
    for (const [w, d, x, z] of [
      [S * 2, 0.25, 0, -S + 1],
      [S * 2, 0.25, 0, S - 1],
      [0.25, S * 2, -S + 1, 0],
      [0.25, S * 2, S - 1, 0],
    ]) {
      const b = new THREE.BoxGeometry(w, 0.15, d);
      const mesh = new THREE.Mesh(b, edgeMat);
      // 경계 근처는 언덕이 거의 없으므로 지면 바로 위에 둔다
      mesh.position.set(x, 0.15, z);
      this.group.add(mesh);
      this.disposables.push(b);
    }

    const dummy = new THREE.Object3D();
    const instanced = (g: THREE.BufferGeometry, mat: THREE.Material, count: number) => {
      const m = new THREE.InstancedMesh(g, mat, Math.max(1, count));
      m.count = count;
      m.castShadow = true;
      m.receiveShadow = true;
      this.group.add(m);
      this.disposables.push(g);
      this.disposables.push({ dispose: () => m.dispose() });
      return m;
    };

    // 나무: 줄기 + 원뿔(바늘잎) 또는 둥근(넓은잎) 잎
    const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 1.6, 6).translate(0, 0.8, 0);
    const pineGeo = new THREE.ConeGeometry(1.3, 3.4, 7).translate(0, 2.9, 0);
    const leafGeo = new THREE.IcosahedronGeometry(1.35, 0).translate(0, 2.6, 0);
    const trunks = instanced(trunkGeo, this.std(pal.trunk), trees.length);
    const pines = trees.filter((t) => t.pine);
    const leafs = trees.filter((t) => !t.pine);
    const pineMesh = instanced(pineGeo, this.std(pal.canopy, { flatShading: true }), pines.length);
    const leafColor = new THREE.Color(pal.canopy).offsetHSL(0.02, 0, 0.03).getHex();
    const leafMesh = instanced(leafGeo, this.std(leafColor, { flatShading: true }), leafs.length);
    const tint = new THREE.Color();
    trees.forEach((t, i) => {
      dummy.position.set(t.x, this.height(t.x, t.z) - 0.1, t.z);
      dummy.rotation.set(0, t.x * 13.1 + t.z * 7.7, 0);
      dummy.scale.setScalar(t.s);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
    });
    const placeCanopy = (list: typeof trees, mesh: THREE.InstancedMesh) => {
      list.forEach((t, i) => {
        dummy.position.set(t.x, this.height(t.x, t.z) - 0.1, t.z);
        dummy.rotation.set(0, t.x * 13.1 + t.z * 7.7, 0);
        dummy.scale.set(t.s, t.s * (0.9 + ((t.x * 31.7) % 1 + 1) % 1 * 0.3), t.s);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        tint.setRGB(1, 1, 1).multiplyScalar(0.85 + (((t.z * 17.3) % 1) + 1) % 1 * 0.3);
        mesh.setColorAt(i, tint);
      });
    };
    placeCanopy(pines, pineMesh);
    placeCanopy(leafs, leafMesh);

    // 바위
    const rockGeo = new THREE.DodecahedronGeometry(1, 0);
    const rockMesh = instanced(rockGeo, this.std(pal.rock, { flatShading: true, roughness: 0.95 }), rocks.length);
    rocks.forEach((r, i) => {
      dummy.position.set(r.x, this.height(r.x, r.z) + r.sy * 0.35, r.z);
      dummy.rotation.set(0, r.rot, 0);
      dummy.scale.set(r.sx, r.sy, r.sz);
      dummy.updateMatrix();
      rockMesh.setMatrixAt(i, dummy.matrix);
    });

    // 수풀: 낮은 덩어리 여러 개 (지나갈 수 있고, 안에 있으면 은폐)
    const bushGeo = new THREE.IcosahedronGeometry(1, 0);
    const clumps = this.bushes.length * 3;
    const bushMesh = instanced(bushGeo, this.std(pal.bush, { flatShading: true }), clumps);
    bushMesh.castShadow = false;
    let k = 0;
    for (const b of this.bushes) {
      for (let j = 0; j < 3; j++) {
        const a = j * 2.1 + b.x;
        const d = j === 0 ? 0 : b.r * 0.45;
        const x = b.x + Math.cos(a) * d;
        const z = b.z + Math.sin(a) * d;
        dummy.position.set(x, this.height(x, z) + 0.2, z);
        dummy.rotation.set(0, a, 0);
        const s = b.r * (j === 0 ? 0.75 : 0.55);
        dummy.scale.set(s, s * 0.55, s);
        dummy.updateMatrix();
        bushMesh.setMatrixAt(k++, dummy.matrix);
      }
    }
  }

  /** 미니맵용 칸별 색 */
  private buildMapColors(): void {
    const n = this.fogN;
    const S = this.size;
    const pal = this.palette;
    const cg = new THREE.Color(pal.ground);
    const ch = new THREE.Color(pal.hill);
    const c = new THREE.Color();
    for (let r = 0; r < n; r++) {
      for (let col = 0; col < n; col++) {
        const x = -S + (col + 0.5) * FOG_CELL;
        const z = -S + (r + 0.5) * FOG_CELL;
        const h = this.height(x, z);
        c.copy(cg).lerp(ch, Math.min(1, h / 5));
        // 언덕은 밝게, 미니맵은 화면보다 조금 밝게
        c.multiplyScalar(1.1 + h * 0.06);
        this.setMapColor(r * n + col, c);
      }
    }
    const mark = (x: number, z: number, color: THREE.Color, r: number) => {
      const c0 = Math.floor((x - r + S) / FOG_CELL);
      const c1 = Math.floor((x + r + S) / FOG_CELL);
      const r0 = Math.floor((z - r + S) / FOG_CELL);
      const r1 = Math.floor((z + r + S) / FOG_CELL);
      for (let rr = Math.max(0, r0); rr <= Math.min(n - 1, r1); rr++) {
        for (let cc = Math.max(0, c0); cc <= Math.min(n - 1, c1); cc++) this.setMapColor(rr * n + cc, color);
      }
    };
    const bush = new THREE.Color(pal.bush).multiplyScalar(1.3);
    for (const b of this.bushes) mark(b.x, b.z, bush, b.r * 0.5);
    const tree = new THREE.Color(pal.canopy).multiplyScalar(0.8);
    const rock = new THREE.Color(pal.rock).multiplyScalar(1.2);
    for (const o of this.obstacles) mark(o.x, o.z, o.kind === 'tree' ? tree : rock, o.kind === 'tree' ? 0.4 : o.r * 0.6);
  }

  private setMapColor(i: number, c: THREE.Color): void {
    // Color는 선형 공간이므로 화면용 sRGB로 바꿔 쓴다
    const s = c.clone().convertLinearToSRGB();
    this.mapColors[i * 3] = Math.min(255, s.r * 255);
    this.mapColors[i * 3 + 1] = Math.min(255, s.g * 255);
    this.mapColors[i * 3 + 2] = Math.min(255, s.b * 255);
  }

  // ─── 보급품 ───────────────────────────────────────────

  private placePickups(count: number, rand: () => number): void {
    const S = this.size;
    for (let i = 0, tries = 0; i < count && tries < 400; tries++) {
      const x = (rand() * 2 - 1) * (S - 4);
      const z = (rand() * 2 - 1) * (S - 4);
      if (Math.hypot(x - this.start.x, z - this.start.z) < 18) continue;
      if (this.nearbyObstacles(x, z, 3).some((o) => Math.hypot(o.x - x, o.z - z) < o.r + 1.5)) continue;
      const kind: Pickup['kind'] = i % 5 === 1 || i % 5 === 3 ? 'cache' : 'repair';
      const color = kind === 'repair' ? 0x3ddc84 : 0xffc23d;
      const mesh = new THREE.Group();
      const crate = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.7, 0.9), this.std(0x3a4048, { roughness: 0.6, metalness: 0.4 }));
      crate.castShadow = true;
      mesh.add(crate);
      const band = new THREE.Mesh(
        new THREE.BoxGeometry(0.95, 0.14, 0.95),
        this.std(0x111111, { emissive: color, emissiveIntensity: 2.2 }),
      );
      mesh.add(band);
      if (kind === 'repair') {
        const cross1 = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.06, 0.14), this.std(0x111111, { emissive: color, emissiveIntensity: 3 }));
        cross1.position.y = 0.38;
        const cross2 = cross1.clone();
        cross2.rotation.y = Math.PI / 2;
        mesh.add(cross1, cross2);
      }
      const y = this.height(x, z);
      mesh.position.set(x, y + 0.6, z);
      this.group.add(mesh);
      this.pickups.push({ kind, pos: new THREE.Vector3(x, y, z), mesh, taken: false });
      i++;
    }
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh)) o.geometry.dispose();
    });
    for (const d of this.disposables) d.dispose();
    this.group.removeFromParent();
  }
}
