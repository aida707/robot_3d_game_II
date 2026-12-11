import * as THREE from 'three';
import type { Arena } from '../engine/Arena';
import { buildEnemy, buildRobot, makeShieldMaterial, setShieldOpacity, type EnemyModel, type RobotModel } from '../engine/models';
import { Effects, makeBeam, setBeam } from '../engine/effects';
import { HealthBar } from '../engine/HealthBar';
import { DamageNumbers, type NumberKind } from '../engine/DamageNumbers';
import { ENEMY_MAP, ENEMY_SHOTS } from '../data/enemies';
import { WEAPON_MAP } from '../data/weapons';
import { LEG_SPEED, PARTS, ROBOT, ROBOT_FLY_HEIGHT, SLOTS } from '../data/robot';
import type { Sfx } from '../audio/sfx';
import { applyDamage } from './damage';
import { HIGH_GROUND, World } from './World';
import { moveInput } from './input';
import type {
  BattleResult,
  BattleSetup,
  DamageType,
  EnemyDef,
  MapPoint,
  PartId,
  RobotStats,
  ShotType,
  SlotId,
  StageDef,
  TargetChip,
  TargetLayer,
  WeaponDef,
} from './types';

/** 로봇 실드가 다시 차오르기 시작하기까지 피격 없이 버텨야 하는 시간(초) */
const ROBOT_SHIELD_DELAY = 2;

/** 이동 칩 특수 능력 (src/data/research.ts의 칩 설명과 맞춘다) */
/** 지형 효과 */
const TERRAIN = {
  /** 고지대: 사거리 배율과 시야 보너스 */
  highRange: 1.1,
  highVision: 6,
  /** 수풀 은폐: 적이 로봇을 알아채는 거리 배율 */
  bushDetect: 0.5,
};

/** 적 경계병이 로봇을 알아채는 거리, 경보가 옆 무리로 번지는 거리 */
const GUARD_DETECT = 17;
const ALERT_SPREAD = 16;
/** 단말 조사 시간(초)과 거리 */
const HACK_TIME = 3;
const HACK_RANGE = 3.6;
/** 귀환 지점 반경 */
const EXTRACT_RANGE = 5;
/** 아군 기지 주변 수리 (초당, 반경) */
const BASE_REPAIR = { rate: 12, range: 10 };
/**
 * 방어 작전의 지원 로봇: 아군 기지 주변(반경 leash, 화면에는 표시하지 않음)을 돌아다니며
 * 기관포(강화·연구 없는 Lv1) 두 정으로 적을 자동 공격한다. 파괴되면 respawn초 뒤 기지에서 다시 나온다.
 */
const ALLY = { hp: 350, speed: 4.2, radius: 0.75, scale: 0.8, leash: 16, respawn: 20, vision: 18 };

/** 아군 기지 시야 */
const BASE_VISION = 22;
/** 보급품 */
const PICKUP_RANGE = 2.2;
const REPAIR_KIT = 0.3;
/** 섬멸 작전: 웨이브가 끝난 뒤 남은 적 위치를 미니맵에 알려 주는 간격(초) */
const RADAR_INTERVAL = 12;
const RADAR_SHOW = 4;

const ROBOT_CHEST_Y = 2.1;

/** 부서진 부위가 지직거리는 간격: 1·2·3초 중 무작위 */
function crackleInterval(): number {
  return 1 + Math.floor(Math.random() * 3);
}
/** 제트팩은 주변 이 거리 안에 다른 적이 JET_MAX_CROWD기보다 많이 있는 적에게는 뛰어들지 않는다 */
const JET_CROWD_RADIUS = 4;
const JET_MAX_CROWD = 2;
/** 피해 숫자를 모아서 띄우는 간격(초). 연사 무기가 숫자로 화면을 덮지 않게 한다. */
const NUMBER_WINDOW = 0.25;

/** 짧은 시간 동안 받은 피해를 합산한다 */
interface DamageAcc {
  shield: number;
  hp: number;
  raw: number;
  timer: number;
}

const newAcc = (): DamageAcc => ({ shield: 0, hp: 0, raw: 0, timer: 0 });

const bulletGeo = new THREE.SphereGeometry(0.09, 6, 4);
const missileGeo = new THREE.ConeGeometry(0.1, 0.45, 6).rotateX(Math.PI / 2);
const enemyShotGeo = new THREE.SphereGeometry(0.18, 8, 6);
/** 포탄 낙하 경고 원 (반경 1, 폭발 반경만큼 키운다) */
const shellMarkerGeo = new THREE.RingGeometry(0.8, 1, 32).rotateX(-Math.PI / 2);
const projectileMats = new Map<number, THREE.MeshBasicMaterial>();

function projectileMat(color: number): THREE.MeshBasicMaterial {
  let m = projectileMats.get(color);
  if (!m) {
    m = new THREE.MeshBasicMaterial({ color });
    projectileMats.set(color, m);
  }
  return m;
}

function layerMatches(layer: TargetLayer, e: { def: EnemyDef }): boolean {
  return layer === 'both' || (layer === 'air') === !!e.def.flying;
}

/** a에서 b로 가는 가장 짧은 각도 차 (-π~π) */
function angleDiff(a: number, b: number): number {
  const d = a - b;
  return Math.atan2(Math.sin(d), Math.cos(d));
}

/** current에서 target 쪽으로 최대 maxStep만큼 회전 */
function turnToward(current: number, target: number, maxStep: number): number {
  const d = angleDiff(target, current);
  return Math.abs(d) <= maxStep ? target : current + Math.sign(d) * maxStep;
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/**
 * 적 행동:
 * - guard: 배치된 자리를 지킨다. 로봇을 알아채거나 공격받으면 hunt로 바뀐다
 * - hunt: 로봇을 쫓는다
 * - assault: 아군 기지를 노린다. 로봇이 가까이 오거나 로봇에게 공격받으면 잠시 로봇을 노린다
 */
type EnemyMode = 'guard' | 'hunt' | 'assault';

interface Enemy {
  def: EnemyDef;
  model: EnemyModel;
  pos: THREE.Vector3;
  /** 발밑 지면 높이 */
  groundY: number;
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
  cooldown: number;
  alive: boolean;
  bar: HealthBar;
  flash: number;
  shieldPulse: number;
  phase: number;
  acc: DamageAcc;
  /** 남은 화상 시간(초)과 초당 피해 */
  burn: number;
  burnDps: number;
  summonTimer: number;
  /** 남은 기절 시간(초) */
  stun: number;
  mode: EnemyMode;
  home: THREE.Vector3;
  alerted: boolean;
  /** 로봇에게 공격받은 뒤 로봇을 노리는 남은 시간 (assault용) */
  aggro: number;
  /** 지원 로봇에게 공격받은 뒤 지원 로봇을 노리는 남은 시간 */
  allyAggro: number;
  /** 작전 목표(적 기지) 수비대: 알아채면 기지 경보가 울린다 */
  siteGuard: boolean;
  /** 지금 시야 안에 있는지 */
  visible: boolean;
}

interface WeaponState {
  slot: SlotId;
  def: WeaponDef;
  /** 원래 무기 (비행 중에는 def가 지상 전용 → 지상·공중으로 바뀐 사본) */
  base: WeaponDef;
  mesh: THREE.Object3D;
  muzzle: THREE.Object3D;
  cooldown: number;
  beam: THREE.Mesh | null;
  beamTarget: Enemy | null;
  recoil: number;
}

interface Projectile {
  kind: 'bullet' | 'missile' | 'enemy' | 'mortar' | 'flak';
  /** 광역 피해가 닿는 층 (미사일은 쏜 대상의 층을 따른다) */
  layer: TargetLayer;
  /** 박격포 포물선 비행용 */
  arc?: { from: THREE.Vector3; to: THREE.Vector3; t: number; duration: number; height: number };
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  speed: number;
  target: Enemy | null;
  aim: THREE.Vector3;
  weapon: WeaponDef | null;
  damage: number;
  life: number;
  trail: number;
  done: boolean;
  /** 적 탄이 아군 기지를 노리는지 */
  toBase?: boolean;
  /** 적 탄이 지원 로봇을 노리는지 */
  toAlly?: boolean;
  /** 지원 로봇이 쏜 탄 */
  fromAlly?: boolean;
  /** 적 탄의 성격 */
  shot?: ShotType;
  /** 포탄 폭발 반경 */
  radius?: number;
  /** 포탄이 떨어질 곳의 바닥 경고 표시 */
  marker?: THREE.Mesh;
  /** 곧은 탄이 무엇에 맞았는지 (impact에서 피해를 줄 대상) */
  hit?: 'robot' | 'ally' | 'base' | null;
}

interface Terminal {
  pos: THREE.Vector3;
  mesh: THREE.Group;
  screen: THREE.MeshStandardMaterial;
  ring: THREE.Mesh;
  progress: number;
  done: boolean;
  hasItem: boolean;
}

export type MarkerKind =
  | 'enemy'
  | 'boss'
  | 'hq'
  | 'turret'
  | 'terminal'
  | 'terminal-done'
  | 'base'
  | 'ally'
  | 'extract'
  | 'repair'
  | 'cache'
  | 'ping';

export interface MapMarker {
  x: number;
  z: number;
  kind: MarkerKind;
}

export interface MapView {
  world: World;
  robot: { x: number; z: number; yaw: number };
  markers: MapMarker[];
  /** 목표 추정 범위 (아직 찾지 못했을 때) */
  hint: { x: number; z: number; r: number } | null;
  /** 지금 향해야 할 곳 */
  objective: { x: number; z: number } | null;
}

export interface PartState {
  id: PartId;
  label: string;
  hp: number;
  max: number;
  /** 방금 맞았을 때 1에서 0으로 줄어드는 깜빡임 */
  flash: number;
}

export interface HudState {
  /** 몸통 체력 (0이면 패배) */
  hp: number;
  maxHp: number;
  parts: PartState[];
  /** TP-34 비행 상태 (비행 기체가 아니면 null) */
  flight: { active: boolean; left: number; duration: number; cooldown: number; maxCooldown: number } | null;
  shield: number;
  maxShield: number;
  elapsed: number;
  objectives: { text: string; done: boolean }[];
  /** 진행 중인 조사 등 */
  progress: { label: string; value: number } | null;
  /** 방어 작전의 아군 기지 */
  base: { hp: number; maxHp: number } | null;
  /** 살아 있는 보스 (여럿이면 체력이 가장 많은 쪽) 또는 발견한 적 사령부 */
  boss: { name: string; hp: number; maxHp: number; shield: number; maxShield: number } | null;
  /** 지형 상태 (은폐·고지대) */
  status: string[];
  toast: { id: number; text: string; kind: 'info' | 'good' | 'warn' } | null;
  map: MapView;
}

export interface BattleCallbacks {
  onHud(state: HudState): void;
  onEnd(result: BattleResult): void;
}

/** 한 스테이지의 전투: 플레이어가 이동을 조종하고, 공격은 자동이다. */
export class Battle {
  private effects: Effects;
  private enemies: Enemy[] = [];
  private projectiles: Projectile[] = [];
  private weapons: WeaponState[] = [];
  /** 부서진 팔·다리의 지직거림: 다음 지직거림까지 남은 시간과 바로 이어지는 짧은 메아리 */
  private crackles: { part: 'armL' | 'armR' | 'legL' | 'legR'; next: number; echo: number }[] = [];
  /** 팔이 부서져 잃은 무기 (정리할 때만 쓴다) */
  private lostWeapons: WeaponState[] = [];
  private spawnQueue: { time: number; enemyId: string; angle: number; from: MapPoint | null; spread: number; offset: number }[] = [];
  private spawnIndex = 0;
  private killed = 0;
  private elapsed = 0;
  private stats: RobotStats;
  private targetChip: TargetChip;
  /** 조준 방향(게임 규칙): 전방 무기는 이 방향 ±fireArc/2 안의 적만 쏜다 */
  private aimYaw = 0;
  /** 다리 방향(연출): 이동 방향을 향한다 */
  private legsYaw = 0;
  /** 발밑의 전방 사격 각도 표시 */
  private arcIndicator: THREE.Mesh | null = null;
  /** 상체만 조준 방향으로 돌리는 연출 (설정에서 켜고 끈다) */
  static torsoAim = true;
  private parts: Record<PartId, PartState>;
  /** 기체 크기에 따른 충돌 반경과 가슴 높이 */
  private robotRadius: number;
  private chestY: number;
  /** TP-34 비행: 나는 중인지, 남은 비행 시간, 재사용 대기, 현재 높이 */
  private flightActive = false;
  private flightLeft = 0;
  private flightCooldown = 0;
  private altitude = 0;
  /** 비행이 끝난 뒤 Space를 한 번 떼야 다시 날 수 있다 (계속 누르고 있으면 저절로 다시 뜨지 않게) */
  private flightNeedsRelease = false;
  /** 로봇의 최근 이동 속도 (적의 예측 사격용, 부드럽게 평균) */
  private robotVel = new THREE.Vector3();
  /** 로봇이 최근 1초쯤 머문 곳의 중심 (좌우로 오가는 회피를 노리는 사격용) */
  private robotCenter = new THREE.Vector3();
  private shield: number;
  private lastHitAt = -Infinity;
  private shieldBubble: THREE.Mesh | null = null;
  private shieldPulse = 0;
  private walkPhase = 0;
  private walkAmount = 0;
  private robotFlash = 0;
  private robotDead = false;
  private finished = false;
  private endTimer = 0;
  private result: BattleResult | null = null;
  private endSent = false;
  private numbers: DamageNumbers | null;
  private robotAcc = newAcc();
  private hpScale: number;
  /** 제트팩 다음 돌진까지 남은 시간 (전투 시작 직후 바로 뛰지 않도록 조금 기다린다) */
  private jetCooldown = 2;
  /** 진행 중인 제트팩 돌진. 이 동안 로봇은 target만 노리고, 적은 로봇을 노리지 못한다 */
  private dash: { target: Enemy; from: THREE.Vector3; land: THREE.Vector3; t: number } | null = null;

  // ─── 지형·미션 ─────────────────────────────────────────
  private concealed = false;
  private highGround = false;
  private visionTimer = 0;
  private salvage = 0;
  private cacheValue: number;
  private toast: HudState['toast'] = null;
  private toastId = 0;
  private hq: Enemy | null = null;
  private siteFound = false;
  private alarm = false;
  private reinforceTimer = 0;
  private reinforceLeft = 0;
  private terminals: Terminal[] = [];
  private itemFound = false;
  private extractBeacon: THREE.Group | null = null;
  private baseHp = 0;
  private baseMaxHp = 0;
  private baseGroup: THREE.Group | null = null;
  private baseBar: HealthBar | null = null;
  private baseFlash = 0;
  private radarTimer = RADAR_INTERVAL;
  private radarShow = 0;
  private arrow: THREE.Mesh;
  /** 방어 작전의 지원 로봇 */
  private ally: {
    model: RobotModel;
    pos: THREE.Vector3;
    hp: number;
    alive: boolean;
    respawn: number;
    cooldown: number;
    yaw: number;
    walkPhase: number;
    walk: number;
    wander: THREE.Vector3;
    wanderTimer: number;
    flash: number;
    bar: HealthBar;
    ring: THREE.Mesh;
    target: Enemy | null;
  } | null = null;
  private objective: { x: number; z: number } | null = null;

  constructor(
    private arena: Arena,
    private robot: RobotModel,
    private stage: StageDef,
    setup: BattleSetup,
    private world: World,
    private sfx: Sfx,
    private cb: BattleCallbacks,
  ) {
    this.effects = new Effects(arena.scene);
    this.numbers = arena.overlay ? new DamageNumbers(arena.overlay) : null;
    this.hpScale = stage.hpScale ?? 1;
    this.stats = setup.robot;
    this.robotRadius = ROBOT.radius * setup.robot.size;
    this.chestY = ROBOT_CHEST_Y * setup.robot.size;
    this.parts = {} as Record<PartId, PartState>;
    for (const part of PARTS) {
      const max = part.id === 'torso' ? setup.robot.maxHp : setup.robot.limbHp;
      this.parts[part.id] = { id: part.id, label: part.label, hp: max, max, flash: 0 };
    }
    this.shield = setup.robot.shield;
    this.targetChip = setup.chips.target;
    this.cacheValue = Math.max(50, Math.round((stage.reward * 0.08) / 10) * 10);

    // 출발: 지도 남쪽에서 북쪽(-z)을 바라본다
    const start = world.start;
    robot.group.position.set(start.x, world.height(start.x, start.z), start.z);
    this.robotCenter.copy(robot.group.position);
    this.aimYaw = this.legsYaw = Math.PI;
    robot.group.rotation.set(0, Math.PI, 0);
    robot.group.visible = true;
    robot.setLoadout(setup.loadout);
    robot.setLegVisible('legL', true);
    robot.setLegVisible('legR', true);
    robot.group.updateMatrixWorld(true);
    moveInput.clear();

    if (this.stats.shield > 0) {
      this.shieldBubble = new THREE.Mesh(new THREE.SphereGeometry(2.2, 24, 16), makeShieldMaterial(0x4fb3ff));
      this.shieldBubble.position.y = 1.6;
      robot.group.add(this.shieldBubble);
    }

    for (const slot of SLOTS) {
      const def = setup.weapons[slot.id];
      const mesh = robot.weaponMeshes[slot.id];
      if (!def || !mesh) continue;
      const beam = def.fireMode === 'beam' ? makeBeam(def.color) : null;
      if (beam) {
        beam.visible = false;
        arena.scene.add(beam);
      }
      this.weapons.push({
        slot: slot.id,
        def,
        base: def,
        mesh,
        muzzle: mesh.userData.muzzle as THREE.Object3D,
        cooldown: Math.random() * 0.3,
        beam,
        beamTarget: null,
        recoil: 0,
      });
    }
    // 전방 무기가 있으면 발밑에 사격 각도를 옅게 표시한다
    if (this.weapons.some((w) => !w.def.omni)) {
      const half = THREE.MathUtils.degToRad(ROBOT.fireArc / 2);
      const geo = new THREE.RingGeometry(2.1, 2.5, 32, 1, -Math.PI / 2 - half, half * 2).rotateX(-Math.PI / 2);
      this.arcIndicator = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({ color: 0x5ce1ff, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      arena.scene.add(this.arcIndicator);
    }

    // 목표 방향 화살표 (로봇 주위를 돈다)
    this.arrow = new THREE.Mesh(
      new THREE.ConeGeometry(0.35, 1, 3).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.85, depthWrite: false }),
    );
    this.arrow.visible = false;
    arena.scene.add(this.arrow);

    this.setupMission();
    this.queueWaves();
    this.updateVision();
    this.say(this.openingLine(), 'info');
  }

  // ─── 준비 ──────────────────────────────────────────────

  private toWorld(p: MapPoint, scale = 0.88): THREE.Vector3 {
    return new THREE.Vector3(p[0] * this.world.size * scale, 0, p[1] * this.world.size * scale);
  }

  private openingLine(): string {
    switch (this.stage.mission.type) {
      case 'annihilate':
        return 'WASD로 이동 · 지역의 적을 모두 처치하라';
      case 'destroy':
        return '적 기지를 찾아라 · 미니맵의 붉은 원이 추정 위치';
      case 'retrieve':
        return `적 거점의 단말에서 ${this.stage.mission.item ?? '정보'}를 찾아라`;
      case 'defend':
        return '아군 기지를 지켜라 · 기지 근처에서는 기체가 수리된다';
    }
  }

  private setupMission(): void {
    const m = this.stage.mission;
    const site = this.world.site;
    if (m.type === 'destroy' && site) {
      const hqDef: EnemyDef = { ...ENEMY_MAP.hq, hp: m.hqHp ?? ENEMY_MAP.hq.hp };
      this.hq = this.spawnEnemy(hqDef, site.clone(), 'guard', true);
    }
    if (site && m.turrets) {
      for (let i = 0; i < m.turrets; i++) {
        const a = (i / m.turrets) * Math.PI * 2 + 0.4;
        const r = m.type === 'destroy' ? 7.5 : 10;
        this.spawnEnemy(ENEMY_MAP.turret, this.world.freeSpot(site.x + Math.cos(a) * r, site.z + Math.sin(a) * r, 1.2), 'guard', true);
      }
    }
    if (m.type === 'retrieve' && site) {
      const n = m.terminals ?? 1;
      const itemIndex = Math.floor(Math.random() * n);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + Math.random() * 0.6;
        const r = n === 1 ? 0 : 5 + Math.random() * 2;
        this.terminals.push(this.buildTerminal(new THREE.Vector3(site.x + Math.cos(a) * r, 0, site.z + Math.sin(a) * r), i === itemIndex));
      }
    }
    if (m.reinforce) this.reinforceLeft = m.reinforce.max;
    if (m.type === 'defend' && this.world.base) {
      this.baseHp = this.baseMaxHp = m.baseHp ?? 2000;
      this.buildAlliedBase(this.world.base);
      this.buildAlly(this.world.base);
    }

    for (const g of this.stage.groups ?? []) {
      const center = g.at === 'site' ? site ?? this.world.start : this.toWorld(g.at);
      const spread = g.spread ?? 4;
      for (let i = 0; i < g.count; i++) {
        let x: number;
        let z: number;
        if (g.at === 'site') {
          // 기지 주변: 사령부·단말과 겹치지 않게 고리 모양으로
          const a = Math.random() * Math.PI * 2;
          const d = 4.5 + Math.random() * spread;
          x = center.x + Math.cos(a) * d;
          z = center.z + Math.sin(a) * d;
        } else {
          const a = Math.random() * Math.PI * 2;
          const d = Math.sqrt(Math.random()) * spread;
          x = center.x + Math.cos(a) * d;
          z = center.z + Math.sin(a) * d;
        }
        const def = ENEMY_MAP[g.enemy];
        this.spawnEnemy(def, this.world.freeSpot(x, z, def.radius), 'guard', g.at === 'site');
      }
    }
  }

  private queueWaves(): void {
    for (const wave of this.stage.waves) {
      const baseAngle = Math.random() * Math.PI * 2;
      const spread = wave.spread ?? 1.2;
      for (let i = 0; i < wave.count; i++) {
        this.spawnQueue.push({
          time: wave.start + i * wave.interval,
          enemyId: wave.enemy,
          angle: baseAngle + (Math.random() - 0.5) * spread,
          from: wave.from ?? null,
          spread,
          offset: Math.random() - 0.5,
        });
      }
    }
    this.spawnQueue.sort((a, b) => a.time - b.time);
  }

  private buildTerminal(at: THREE.Vector3, hasItem: boolean): Terminal {
    const w = this.world;
    const p = w.freeSpot(at.x, at.z, 1);
    p.y = w.height(p.x, p.z);
    const mesh = new THREE.Group();
    const dark = w.patch(new THREE.MeshStandardMaterial({ color: 0x2a3038, metalness: 0.5, roughness: 0.5 }));
    const screen = w.patch(new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffd166, emissiveIntensity: 2 }));
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.3, 0.9), dark);
    base.position.y = 0.15;
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.4, 0.4), dark);
    post.position.y = 0.95;
    post.castShadow = true;
    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.45, 0.05), screen);
    panel.position.set(0, 1.3, 0.23);
    const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.9, 5), dark);
    antenna.position.set(0.25, 2, 0);
    mesh.add(base, post, panel, antenna);
    mesh.position.copy(p);
    mesh.rotation.y = Math.random() * Math.PI * 2;
    this.world.group.add(mesh);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(HACK_RANGE - 0.25, HACK_RANGE, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.35, depthWrite: false }),
    );
    ring.position.set(p.x, p.y + 0.08, p.z);
    ring.visible = false;
    this.arena.scene.add(ring);
    return { pos: p, mesh, screen, ring, progress: 0, done: false, hasItem };
  }

  private buildAlliedBase(at: THREE.Vector3): void {
    const w = this.world;
    const g = new THREE.Group();
    const wall = w.patch(new THREE.MeshStandardMaterial({ color: 0x4a5866, metalness: 0.4, roughness: 0.6 }));
    const light = w.patch(new THREE.MeshStandardMaterial({ color: 0x0a2530, emissive: 0x33ddff, emissiveIntensity: 2 }));
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    };
    add(new THREE.CylinderGeometry(3.4, 3.8, 1.2, 8), wall, 0, 0.6, 0);
    add(new THREE.BoxGeometry(3.6, 2.4, 3.6), wall, 0, 2.4, 0);
    add(new THREE.BoxGeometry(3.7, 0.18, 3.7), light, 0, 3.2, 0);
    add(new THREE.CylinderGeometry(0.1, 0.1, 3, 6), wall, 1.2, 5, 1.2);
    add(new THREE.SphereGeometry(0.25, 10, 8), light, 1.2, 6.6, 1.2);
    const pad = new THREE.Mesh(
      new THREE.RingGeometry(BASE_REPAIR.range - 0.2, BASE_REPAIR.range, 64).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x33ddff, transparent: true, opacity: 0.25, depthWrite: false }),
    );
    pad.position.y = 0.08;
    g.add(pad);
    g.position.set(at.x, w.height(at.x, at.z), at.z);
    w.group.add(g);
    this.baseGroup = g;
    this.baseBar = new HealthBar(4, false);
    this.arena.scene.add(this.baseBar.group);
    // 기지는 장애물처럼 막는다 (반경 3.6)
    w.addObstacle({ x: at.x, z: at.z, r: 3.6, kind: 'rock', h: 5 });
  }

  private buildAlly(base: THREE.Vector3): void {
    const model = buildRobot('fx132');
    model.setLoadout({ armL: 'autocannon', armR: 'autocannon', shoulder: null, shoulder2: null, core: null });
    model.group.scale.setScalar(ALLY.scale);
    const pos = this.world.freeSpot(base.x + 6, base.z + 2, ALLY.radius);
    model.group.position.set(pos.x, this.world.height(pos.x, pos.z), pos.z);
    this.arena.scene.add(model.group);
    // 발밑의 파란 고리로 아군임을 표시한다 (활동 범위는 표시하지 않음)
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.1, 1.35, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x5ce1ff, transparent: true, opacity: 0.6, depthWrite: false }),
    );
    this.arena.scene.add(ring);
    const bar = new HealthBar(1.4, false);
    this.arena.scene.add(bar.group);
    this.ally = {
      model,
      pos,
      hp: ALLY.hp,
      alive: true,
      respawn: 0,
      cooldown: 0,
      yaw: Math.PI,
      walkPhase: 0,
      walk: 0,
      wander: pos.clone(),
      wanderTimer: 0,
      flash: 0,
      bar,
      ring,
      target: null,
    };
  }

  /** 지원 로봇: 기지 주변을 돌아다니다 범위 안의 적을 기관포로 쏜다 */
  private updateAlly(dt: number): void {
    const a = this.ally;
    const base = this.world.base;
    if (!a || !base) return;
    const g = a.model.group;
    if (!a.alive) {
      a.respawn -= dt;
      if (a.respawn <= 0 && !this.finished) {
        // 기지에서 수리를 마치고 다시 나온다
        a.alive = true;
        a.hp = ALLY.hp;
        a.pos.copy(this.world.freeSpot(base.x + 5, base.z + 3, ALLY.radius));
        g.visible = a.ring.visible = true;
        this.say('지원 로봇 재출격', 'info');
      }
      return;
    }
    const gun = WEAPON_MAP.autocannon;
    const range = gun.range;

    // 목표: 기지 활동 범위 근처(범위 + 사거리)에 있는 가장 가까운 적
    let target: Enemy | null = null;
    let best = Infinity;
    for (const e of this.enemies) {
      if (!e.alive || Math.hypot(e.pos.x - base.x, e.pos.z - base.z) > ALLY.leash + range) continue;
      const d = Math.hypot(e.pos.x - a.pos.x, e.pos.z - a.pos.z) - e.def.radius;
      if (d < best && d <= ALLY.vision + range) {
        best = d;
        target = e;
      }
    }
    a.target = target;

    // 이동: 적이 있으면 사거리 70% 거리까지 다가가고, 없으면 범위 안의 아무 곳이나 돌아다닌다
    let goal: THREE.Vector3;
    if (target) {
      const dir = new THREE.Vector3(a.pos.x - target.pos.x, 0, a.pos.z - target.pos.z).normalize();
      goal = new THREE.Vector3(target.pos.x, 0, target.pos.z).addScaledVector(dir, range * 0.7 + target.def.radius);
    } else {
      a.wanderTimer -= dt;
      if (a.wanderTimer <= 0 || Math.hypot(a.wander.x - a.pos.x, a.wander.z - a.pos.z) < 1) {
        a.wanderTimer = 3 + Math.random() * 3;
        const ang = Math.random() * Math.PI * 2;
        const r = 5 + Math.random() * (ALLY.leash - 5);
        a.wander = this.world.freeSpot(base.x + Math.cos(ang) * r, base.z + Math.sin(ang) * r, ALLY.radius);
      }
      goal = a.wander;
    }
    // 활동 범위 밖의 목표 지점은 범위 경계로 당긴다
    const gx = goal.x - base.x;
    const gz = goal.z - base.z;
    const gd = Math.hypot(gx, gz);
    if (gd > ALLY.leash) goal = new THREE.Vector3(base.x + (gx / gd) * ALLY.leash, 0, base.z + (gz / gd) * ALLY.leash);

    const to = new THREE.Vector3(goal.x - a.pos.x, 0, goal.z - a.pos.z);
    const dist = to.length();
    let moving = false;
    if (dist > 0.6) {
      to.divideScalar(dist);
      const dir = this.world.steer(a.pos, to, ALLY.radius);
      a.pos.addScaledVector(dir, Math.min(dist, ALLY.speed * dt));
      moving = true;
    }
    this.world.collide(a.pos, ALLY.radius);
    // 기지에서 너무 멀어지지 않게 (밀려나도 범위 안으로)
    const dx = a.pos.x - base.x;
    const dz = a.pos.z - base.z;
    const dd = Math.hypot(dx, dz);
    if (dd > ALLY.leash + 1) {
      a.pos.x = base.x + (dx / dd) * (ALLY.leash + 1);
      a.pos.z = base.z + (dz / dd) * (ALLY.leash + 1);
    }

    // 방향: 적이 있으면 적을, 없으면 이동 방향을 본다
    const faceYaw = target
      ? Math.atan2(target.pos.x - a.pos.x, target.pos.z - a.pos.z)
      : moving
        ? Math.atan2(to.x, to.z)
        : a.yaw;
    a.yaw = turnToward(a.yaw, faceYaw, Math.PI * 1.5 * dt);
    g.position.set(a.pos.x, this.world.height(a.pos.x, a.pos.z), a.pos.z);
    g.rotation.y = a.yaw;
    a.walk += ((moving ? 1 : 0) - a.walk) * Math.min(1, dt * 8);
    if (moving) a.walkPhase += dt * 10;
    a.model.animateWalk(a.walkPhase, a.walk);
    a.flash = Math.max(0, a.flash - dt * 5);
    a.model.setHitFlash(a.flash);
    a.model.update(dt);
    g.updateMatrixWorld(true);
    a.ring.position.set(a.pos.x, g.position.y + 0.07, a.pos.z);

    // 사격: 정면 ±40° 안, 사거리 안이면 두 팔의 기관포를 번갈아 쏜다
    a.cooldown -= dt;
    if (target && a.cooldown <= 0) {
      const d = Math.hypot(target.pos.x - a.pos.x, target.pos.z - a.pos.z) - target.def.radius;
      const facing = Math.abs(angleDiff(faceYaw, a.yaw)) < THREE.MathUtils.degToRad(40);
      if (d <= range && facing) {
        a.cooldown = 1 / (gun.fireRate * 2);
        const meshes = [a.model.weaponMeshes.armL, a.model.weaponMeshes.armR].filter(Boolean) as THREE.Object3D[];
        const mesh = meshes[Math.floor(this.elapsed * gun.fireRate * 2) % meshes.length];
        const muzzle = (mesh?.userData.muzzle as THREE.Object3D | undefined) ?? g;
        this.fireBullet(gun, muzzle.getWorldPosition(new THREE.Vector3()), target, true);
      }
    }
  }

  private damageAlly(amount: number): void {
    const a = this.ally;
    if (!a || !a.alive || this.finished) return;
    a.hp -= amount;
    a.flash = 1;
    this.sfx.play('hit');
    if (a.hp <= 0) {
      a.hp = 0;
      a.alive = false;
      a.respawn = ALLY.respawn;
      a.model.group.visible = a.ring.visible = false;
      a.bar.group.visible = false;
      this.effects.explosion(new THREE.Vector3(a.pos.x, a.model.group.position.y + 1.5, a.pos.z), 2.5, 0xffaa44);
      this.sfx.play('bigExplosion');
      this.say(`지원 로봇 파괴 · ${ALLY.respawn}초 뒤 재출격`, 'warn');
    }
  }

  // ─── 매 프레임 ─────────────────────────────────────────

  update(dt: number): void {
    // 판정이 안정적이도록 고정 스텝으로 나눈다
    let remaining = dt;
    while (remaining > 1e-6) {
      const step = Math.min(remaining, 1 / 60);
      this.step(step);
      remaining -= step;
    }
    if (this.numbers) {
      const canvas = this.arena.renderer.domElement;
      this.numbers.render(this.arena.camera, canvas.clientWidth, canvas.clientHeight);
    }
    this.cb.onHud(this.hudState());
  }

  private hudState(): HudState {
    let boss: Enemy | null = null;
    for (const e of this.enemies) {
      if (e.alive && e.visible && e.def.boss && (!boss || e.hp > boss.hp)) boss = e;
    }
    if (!boss && this.hq?.alive && this.siteFound) boss = this.hq;
    let progress: HudState['progress'] = null;
    for (const t of this.terminals) {
      if (!t.done && t.progress > 0 && this.distXZ(this.robot.group.position, t.pos) <= HACK_RANGE) {
        progress = { label: '단말 조사 중', value: t.progress };
      }
    }
    const status: string[] = [];
    if (this.airborne) status.push('🚀 비행 중 (지상 무기로 공중 공격)');
    if (this.concealed) status.push('🌿 은폐');
    if (this.highGround) status.push('⛰ 고지대 (사거리·시야 ↑)');
    if (this.world.base && this.distXZ(this.robot.group.position, this.world.base) <= BASE_REPAIR.range) status.push('🔧 기지 수리');
    if (this.alarm) status.push('🚨 경보');
    return {
      hp: this.hp,
      maxHp: this.stats.maxHp,
      parts: PARTS.map((part) => ({ ...this.parts[part.id] })),
      flight: this.stats.flight
        ? {
            active: this.flightActive,
            left: this.flightLeft,
            duration: this.stats.flight.duration,
            cooldown: this.flightCooldown,
            maxCooldown: this.stats.flight.cooldown,
          }
        : null,
      shield: this.shield,
      maxShield: this.stats.shield,
      elapsed: this.elapsed,
      objectives: this.objectives(),
      progress,
      base: this.baseMaxHp ? { hp: this.baseHp, maxHp: this.baseMaxHp } : null,
      boss: boss
        ? { name: boss.def.name, hp: boss.hp, maxHp: boss.maxHp, shield: boss.shield, maxShield: boss.maxShield }
        : null,
      status,
      toast: this.toast,
      map: this.mapView(),
    };
  }

  private objectives(): { text: string; done: boolean }[] {
    const m = this.stage.mission;
    const mobile = this.enemies.filter((e) => e.alive && !e.def.structure).length;
    const pending = this.spawnQueue.length - this.spawnIndex;
    switch (m.type) {
      case 'annihilate':
        return [{ text: `적 섬멸 · 남은 적 ${mobile + pending}`, done: mobile + pending === 0 }];
      case 'destroy':
        return [
          { text: '적 기지 발견', done: this.siteFound },
          { text: `사령부 파괴${this.hq ? ` (${Math.round((Math.max(0, this.hq.hp) / this.hq.maxHp) * 100)}%)` : ''}`, done: !!this.hq && !this.hq.alive },
        ];
      case 'retrieve': {
        const done = this.terminals.filter((t) => t.done).length;
        return [
          { text: '적 거점 발견', done: this.siteFound },
          { text: `${m.item ?? '정보'} 확보 · 단말 ${done}/${this.terminals.length}`, done: this.itemFound },
          { text: '출발 지점으로 귀환', done: false },
        ];
      }
      case 'defend':
        return [{ text: `공격 부대 저지 · 남은 적 ${mobile + pending}`, done: mobile + pending === 0 }];
    }
  }

  private mapView(): MapView {
    const p = this.robot.group.position;
    const markers: MapMarker[] = [];
    const w = this.world;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      if (e.def.structure) {
        if (w.isExplored(e.pos.x, e.pos.z)) markers.push({ x: e.pos.x, z: e.pos.z, kind: e === this.hq ? 'hq' : 'turret' });
      } else if (e.visible) {
        markers.push({ x: e.pos.x, z: e.pos.z, kind: e.def.boss ? 'boss' : 'enemy' });
      } else if (this.radarShow > 0) {
        markers.push({ x: e.pos.x, z: e.pos.z, kind: 'ping' });
      }
    }
    for (const t of this.terminals) {
      if (w.isExplored(t.pos.x, t.pos.z)) markers.push({ x: t.pos.x, z: t.pos.z, kind: t.done ? 'terminal-done' : 'terminal' });
    }
    for (const k of w.pickups) {
      if (!k.taken && w.isExplored(k.pos.x, k.pos.z)) markers.push({ x: k.pos.x, z: k.pos.z, kind: k.kind });
    }
    if (w.base) markers.push({ x: w.base.x, z: w.base.z, kind: 'base' });
    if (this.ally?.alive) markers.push({ x: this.ally.pos.x, z: this.ally.pos.z, kind: 'ally' });
    if (this.itemFound) markers.push({ x: w.start.x, z: w.start.z, kind: 'extract' });
    return {
      world: w,
      robot: { x: p.x, z: p.z, yaw: this.legsYaw },
      markers,
      hint: !this.siteFound ? w.siteHint : null,
      objective: this.objective,
    };
  }

  private say(text: string, kind: 'info' | 'good' | 'warn' = 'info'): void {
    this.toast = { id: ++this.toastId, text, kind };
  }

  dispose(): void {
    const scene = this.arena.scene;
    for (const e of this.enemies) if (e.alive) this.removeEnemy(e);
    for (const p of this.projectiles) this.removeProjectile(p);
    // 로봇 모델은 격납고·다음 전투에서 다시 쓰므로 부서진 부위를 되돌려 놓는다
    for (const w of this.lostWeapons) w.mesh.visible = true;
    this.robot.setLegVisible('legL', true);
    this.robot.setLegVisible('legR', true);
    for (const w of [...this.weapons, ...this.lostWeapons]) {
      if (w.beam) {
        scene.remove(w.beam);
        (w.beam.material as THREE.Material).dispose();
      }
    }
    for (const t of this.terminals) {
      scene.remove(t.ring);
      t.ring.geometry.dispose();
      (t.ring.material as THREE.Material).dispose();
    }
    if (this.baseBar) {
      scene.remove(this.baseBar.group);
      this.baseBar.dispose();
    }
    if (this.ally) {
      scene.remove(this.ally.model.group, this.ally.ring, this.ally.bar.group);
      this.ally.ring.geometry.dispose();
      (this.ally.ring.material as THREE.Material).dispose();
      this.ally.bar.dispose();
    }
    scene.remove(this.arrow);
    this.arrow.geometry.dispose();
    (this.arrow.material as THREE.Material).dispose();
    this.effects.clear();
    this.numbers?.clear();
    if (this.arcIndicator) {
      scene.remove(this.arcIndicator);
      this.arcIndicator.geometry.dispose();
      (this.arcIndicator.material as THREE.Material).dispose();
    }
    this.robot.setTorsoYaw(0);
    if (this.shieldBubble) {
      this.robot.group.remove(this.shieldBubble);
      this.shieldBubble.geometry.dispose();
      (this.shieldBubble.material as THREE.Material).dispose();
    }
    this.robot.group.visible = true;
    this.robot.group.position.y = 0;
    this.robot.setHitFlash(0);
    this.robot.resetPose();
    this.robot.animateWalk(0, 0);
  }

  // ─── 메인 스텝 ──────────────────────────────────────────

  private step(dt: number): void {
    this.elapsed += dt;
    if (!this.finished) {
      this.spawnDue();
      this.updateRobot(dt);
      this.updateWeapons(dt);
      this.updateMission(dt);
      this.updateAlly(dt);
    }
    this.visionTimer -= dt;
    if (this.visionTimer <= 0) {
      this.visionTimer = 0.1;
      this.updateVision();
    }
    this.updateEnemies(dt);
    this.updateProjectiles(dt);
    this.updateCrackles(dt);
    this.effects.update(dt);
    this.updateBars();
    this.updatePickups(dt);
    this.robot.update(dt);

    this.robotFlash = Math.max(0, this.robotFlash - dt * 5);
    this.robot.setHitFlash(this.robotFlash);

    if (this.robotAcc.timer > 0) {
      this.robotAcc.timer -= dt;
      if (this.robotAcc.timer <= 0) this.flushRobotNumber();
    }
    this.numbers?.tick(dt);

    if (!this.finished) {
      this.checkEnd();
    } else if (!this.endSent) {
      this.endTimer -= dt;
      if (this.endTimer <= 0 && this.result) {
        this.endSent = true;
        this.cb.onEnd(this.result);
      }
    }
  }

  private checkEnd(): void {
    const m = this.stage.mission;
    const allSpawned = this.spawnIndex >= this.spawnQueue.length;
    const mobileLeft = this.enemies.some((e) => e.alive && !e.def.structure);
    switch (m.type) {
      case 'annihilate':
      case 'defend':
        if (allSpawned && !mobileLeft) this.finish(true);
        break;
      case 'destroy':
        if (this.hq && !this.hq.alive) this.finish(true);
        break;
      case 'retrieve':
        if (this.itemFound && this.distXZ(this.robot.group.position, this.world.start) <= EXTRACT_RANGE) this.finish(true);
        break;
    }
  }

  private finish(victory: boolean, reason?: string): void {
    if (this.finished) return;
    this.finished = true;
    this.endTimer = victory ? 1.5 : 2.5;
    for (const w of this.weapons) if (w.beam) w.beam.visible = false;
    if (this.arcIndicator) this.arcIndicator.visible = false;
    this.arrow.visible = false;
    this.dash = null;
    this.flightActive = false;
    this.altitude = 0;
    const p = this.robot.group.position;
    p.y = this.world.height(p.x, p.z);
    this.robot.group.rotation.y = this.aimYaw;
    this.robot.setTorsoYaw(0);
    this.robot.animateWalk(0, 0);
    if (victory) {
      this.say(this.stage.mission.type === 'destroy' ? '적 사령부 파괴! 작전 성공' : '작전 성공', 'good');
      // 기지 파괴: 남은 적은 무너진다
      if (this.stage.mission.type === 'destroy') {
        for (const e of this.enemies) if (e.alive && e.def.structure) this.killEnemy(e);
      }
    }
    // 로봇 내구도: 모든 부위 체력의 합
    const all = Object.values(this.parts);
    const robotRatio = all.reduce((a, pt) => a + pt.hp, 0) / all.reduce((a, pt) => a + pt.max, 0);
    // 방어 작전은 아군 기지 체력으로 별점을 매긴다
    const ratio = this.baseMaxHp ? this.baseHp / this.baseMaxHp : robotRatio;
    const stars = victory ? (ratio >= 0.6 ? 3 : ratio >= 0.3 ? 2 : 1) : 0;
    this.result = {
      victory,
      hpRatio: ratio,
      stars,
      time: this.elapsed,
      kills: this.killed,
      explored: this.world.exploredRatio,
      salvage: this.salvage,
      reason,
    };
    this.sfx.play(victory ? 'win' : 'lose');
  }

  // ─── 시야 ─────────────────────────────────────────────

  private updateVision(): void {
    const p = this.robot.group.position;
    const sources = [{ x: p.x, z: p.z, r: ROBOT.vision + (this.highGround ? TERRAIN.highVision : 0) }];
    if (this.world.base) sources.push({ x: this.world.base.x, z: this.world.base.z, r: BASE_VISION });
    this.world.updateVision(sources);
    for (const e of this.enemies) {
      if (!e.alive) continue;
      e.visible = this.world.isVisible(e.pos.x, e.pos.z, e.def.radius);
      e.model.group.visible = e.visible;
    }
    const site = this.world.site;
    if (!this.siteFound && site && this.world.isVisible(site.x, site.z, -4)) {
      this.siteFound = true;
      this.say(this.stage.mission.type === 'destroy' ? '적 기지 발견! 사령부를 파괴하라' : '적 거점 발견! 단말을 조사하라', 'warn');
    }
  }

  // ─── 스폰 ──────────────────────────────────────────────

  private spawnDue(): void {
    while (this.spawnIndex < this.spawnQueue.length && this.spawnQueue[this.spawnIndex].time <= this.elapsed) {
      const s = this.spawnQueue[this.spawnIndex++];
      const def = ENEMY_MAP[s.enemyId];
      const defend = this.stage.mission.type === 'defend';
      let x: number;
      let z: number;
      if (s.from) {
        // 지정된 방향(지도 가장자리)에서 등장. spread만큼 옆으로 흩어진다
        const c = this.toWorld(s.from, 0.95);
        const side = new THREE.Vector3(-c.z, 0, c.x).normalize();
        const off = s.offset * s.spread * 14;
        x = c.x + side.x * off;
        z = c.z + side.z * off;
      } else if (defend) {
        const r = this.world.size * 0.95;
        x = Math.cos(s.angle) * r;
        z = Math.sin(s.angle) * r;
      } else {
        // 로봇의 시야 바로 바깥에서 나타난다
        const p = this.robot.group.position;
        const r = ROBOT.vision + 8;
        x = p.x + Math.cos(s.angle) * r;
        z = p.z + Math.sin(s.angle) * r;
      }
      const lim = this.world.size - 2;
      x = THREE.MathUtils.clamp(x, -lim, lim);
      z = THREE.MathUtils.clamp(z, -lim, lim);
      this.spawnEnemy(def, this.world.freeSpot(x, z, def.radius), defend ? 'assault' : 'hunt', false);
    }
  }

  private spawnEnemy(def: EnemyDef, pos: THREE.Vector3, mode: EnemyMode, siteGuard: boolean): Enemy {
    const model = buildEnemy(def);
    const groundY = this.world.height(pos.x, pos.z);
    model.group.position.set(pos.x, groundY, pos.z);
    model.group.rotation.y = Math.random() * Math.PI * 2;
    this.arena.scene.add(model.group);
    const bar = new HealthBar(Math.max(0.8, def.radius * 1.4), def.shield > 0);
    bar.group.visible = false;
    this.arena.scene.add(bar.group);
    const hp = def.hp * this.hpScale;
    const shield = def.shield * this.hpScale;
    const e: Enemy = {
      def,
      model,
      pos,
      groundY,
      hp,
      maxHp: hp,
      shield,
      maxShield: shield,
      cooldown: def.attackCooldown * Math.random(),
      alive: true,
      bar,
      flash: 0,
      shieldPulse: 0,
      phase: Math.random() * 10,
      acc: newAcc(),
      burn: 0,
      burnDps: 0,
      stun: 0,
      summonTimer: def.summon ? def.summon.interval * 0.5 : 0,
      mode,
      home: pos.clone(),
      alerted: mode !== 'guard',
      aggro: 0,
      allyAggro: 0,
      siteGuard,
      visible: this.world.isVisible(pos.x, pos.z, def.radius),
    };
    model.group.visible = e.visible;
    this.enemies.push(e);
    if (e.visible) this.effects.flash(new THREE.Vector3(pos.x, groundY + model.hitHeight, pos.z), def.color, def.radius * 1.5);
    return e;
  }

  /** 보스가 부하를 불러낸다 */
  private summon(e: Enemy): void {
    const s = e.def.summon!;
    const def = ENEMY_MAP[s.enemy];
    for (let i = 0; i < s.count; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = e.def.radius + 1 + Math.random();
      const spot = this.world.freeSpot(e.pos.x + Math.cos(a) * d, e.pos.z + Math.sin(a) * d, def.radius);
      this.spawnEnemy(def, spot, this.stage.mission.type === 'defend' ? 'assault' : 'hunt', false);
    }
    if (e.visible) this.effects.explosion(this.hitPoint(e), 1.5, e.def.color);
  }

  // ─── 경보 ─────────────────────────────────────────────

  /** 적이 로봇을 알아챈다. 근처의 경계병에게 번지고, 기지 수비대면 기지 경보가 울린다 */
  private alert(first: Enemy): void {
    const queue = [first];
    while (queue.length) {
      const e = queue.pop()!;
      if (e.alerted) continue;
      e.alerted = true;
      if (e.mode === 'guard' && !e.def.structure) e.mode = 'hunt';
      if (e.siteGuard) this.raiseAlarm();
      for (const o of this.enemies) {
        if (o.alive && !o.alerted && Math.hypot(o.pos.x - e.pos.x, o.pos.z - e.pos.z) <= ALERT_SPREAD) queue.push(o);
      }
    }
  }

  private raiseAlarm(): void {
    if (this.alarm) return;
    this.alarm = true;
    this.reinforceTimer = 4;
    const m = this.stage.mission;
    if (m.type === 'destroy' || m.type === 'retrieve') {
      this.say(m.reinforce ? '경보 발령! 적 증원 부대가 출동한다' : '경보 발령! 수비대가 움직인다', 'warn');
      // 기지 수비대 전체가 깨어난다
      for (const e of this.enemies) if (e.alive && e.siteGuard && !e.alerted) this.alert(e);
    }
  }

  // ─── 미션 진행 ─────────────────────────────────────────

  private updateMission(dt: number): void {
    const m = this.stage.mission;
    const p = this.robot.group.position;

    // 증원: 경보가 울리면 목표 지점에서 주기적으로 나온다
    if (this.alarm && m.reinforce && this.reinforceLeft > 0 && this.world.site && (!this.hq || this.hq.alive)) {
      this.reinforceTimer -= dt;
      if (this.reinforceTimer <= 0) {
        this.reinforceTimer = m.reinforce.interval;
        this.reinforceLeft--;
        const def = ENEMY_MAP[m.reinforce.enemy];
        const site = this.world.site;
        for (let i = 0; i < m.reinforce.count; i++) {
          const a = Math.random() * Math.PI * 2;
          const spot = this.world.freeSpot(site.x + Math.cos(a) * 5, site.z + Math.sin(a) * 5, def.radius);
          this.spawnEnemy(def, spot, 'hunt', false);
        }
      }
    }

    // 단말 조사
    for (const t of this.terminals) {
      const near = !t.done && !this.dash && this.distXZ(p, t.pos) <= HACK_RANGE;
      t.ring.visible = !t.done && this.world.isExplored(t.pos.x, t.pos.z);
      (t.ring.material as THREE.MeshBasicMaterial).opacity = near ? 0.75 : 0.3;
      if (!near) continue;
      if (t.progress === 0) {
        this.say('단말 조사 시작 · 자리를 지켜라', 'info');
        this.raiseAlarm();
      }
      t.progress = Math.min(1, t.progress + dt / HACK_TIME);
      if (t.progress >= 1) {
        t.done = true;
        t.screen.emissive.set(t.hasItem ? 0x3ddc84 : 0x555555);
        t.ring.visible = false;
        this.sfx.play('buy');
        if (t.hasItem) {
          this.itemFound = true;
          this.say(`${m.item ?? '정보'} 확보! 출발 지점(초록 표시)으로 귀환하라`, 'good');
          this.buildExtractBeacon();
        } else {
          this.salvage += Math.round(this.cacheValue / 2);
          this.say(`빈 단말 · 남은 단말을 조사하라 (자료 회수 +${Math.round(this.cacheValue / 2)} CR)`, 'info');
        }
      }
    }
    if (this.extractBeacon) {
      this.extractBeacon.rotation.y += dt * 1.5;
      const s = 1 + Math.sin(this.elapsed * 4) * 0.05;
      this.extractBeacon.scale.set(s, 1, s);
    }

    // 섬멸: 웨이브가 끝나면 남은 적 위치를 주기적으로 알려 준다
    if (m.type === 'annihilate' && this.spawnIndex >= this.spawnQueue.length) {
      this.radarShow = Math.max(0, this.radarShow - dt);
      this.radarTimer -= dt;
      if (this.radarTimer <= 0) {
        this.radarTimer = RADAR_INTERVAL;
        if (this.enemies.some((e) => e.alive && !e.visible && !e.def.structure)) {
          this.radarShow = RADAR_SHOW;
          this.say('레이더 탐지: 남은 적 위치를 미니맵에 표시', 'info');
        }
      }
    }

    // 아군 기지: 근처에서 로봇 수리, 피해 깜빡임, 체력 막대
    if (this.world.base && this.baseGroup && this.baseBar) {
      if (this.distXZ(p, this.world.base) <= BASE_REPAIR.range) this.repairParts((BASE_REPAIR.rate * dt) / this.stats.maxHp);
      this.baseFlash = Math.max(0, this.baseFlash - dt * 4);
      const b = this.world.base;
      this.baseBar.group.position.set(b.x, this.baseGroup.position.y + 7.4, b.z);
      this.baseBar.group.quaternion.copy(this.arena.camera.quaternion);
      this.baseBar.set(this.baseHp / this.baseMaxHp, 0);
    }

    this.updateObjectiveArrow(dt);
  }

  private buildExtractBeacon(): void {
    const s = this.world.start;
    const g = new THREE.Group();
    // 빛기둥: 가장자리만 은은하게 (카메라 가까이 와도 화면을 덮지 않게)
    const mat = new THREE.MeshBasicMaterial({
      color: 0x3ddc84,
      transparent: true,
      opacity: 0.13,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const column = new THREE.Mesh(new THREE.CylinderGeometry(EXTRACT_RANGE * 0.5, EXTRACT_RANGE, 9, 32, 1, true), mat);
    column.position.y = 4.5;
    g.add(column);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(EXTRACT_RANGE - 0.3, EXTRACT_RANGE, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x3ddc84, transparent: true, opacity: 0.8, depthWrite: false }),
    );
    ring.position.y = 0.1;
    g.add(ring);
    g.position.set(s.x, this.world.height(s.x, s.z), s.z);
    this.world.group.add(g);
    this.extractBeacon = g;
  }

  /** 지금 향해야 할 목표와 로봇 주위의 방향 화살표 */
  private updateObjectiveArrow(dt: number): void {
    const p = this.robot.group.position;
    const m = this.stage.mission;
    const w = this.world;
    let target: { x: number; z: number } | null = null;
    const hint = w.siteHint;
    const inHint = hint ? Math.hypot(p.x - hint.x, p.z - hint.z) < hint.r * 0.6 : false;
    if (m.type === 'destroy') {
      if (this.siteFound && this.hq?.alive) target = this.hq.pos;
      else if (!this.siteFound && hint && !inHint) target = hint;
    } else if (m.type === 'retrieve') {
      if (this.itemFound) target = w.start;
      else if (this.siteFound) {
        let best = Infinity;
        for (const t of this.terminals) {
          const d = this.distXZ(p, t.pos);
          if (!t.done && d < best) {
            best = d;
            target = t.pos;
          }
        }
      } else if (hint && !inHint) target = hint;
    } else if (m.type === 'defend' && w.base) {
      if (this.distXZ(p, w.base) > 28) target = w.base;
    } else if (m.type === 'annihilate' && this.radarShow > 0) {
      let best = Infinity;
      for (const e of this.enemies) {
        if (!e.alive || e.def.structure) continue;
        const d = this.distXZ(p, e.pos);
        if (d < best) {
          best = d;
          target = e.pos;
        }
      }
    }
    this.objective = target ? { x: target.x, z: target.z } : null;
    const show = !!target && Math.hypot(target.x - p.x, target.z - p.z) > 6;
    this.arrow.visible = show;
    if (show && target) {
      const yaw = Math.atan2(target.x - p.x, target.z - p.z);
      const bob = 3.3 + Math.sin(this.elapsed * 5) * 0.15;
      this.arrow.position.set(p.x + Math.sin(yaw) * bob, p.y + 0.4, p.z + Math.cos(yaw) * bob);
      this.arrow.rotation.set(0, yaw, 0);
    }
    void dt;
  }

  private updatePickups(dt: number): void {
    const p = this.robot.group.position;
    for (const k of this.world.pickups) {
      if (k.taken) continue;
      k.mesh.rotation.y += dt * 1.2;
      k.mesh.position.y = k.pos.y + 0.6 + Math.sin(this.elapsed * 2 + k.pos.x) * 0.15;
      if (this.finished || this.dash || this.distXZ(p, k.pos) > PICKUP_RANGE) continue;
      if (k.kind === 'repair' && !this.robotDamaged()) continue; // 체력이 가득하면 남겨 둔다
      k.taken = true;
      k.mesh.visible = false;
      this.sfx.play('buy');
      this.effects.shockwave(new THREE.Vector3(k.pos.x, k.pos.y + 0.5, k.pos.z), 2, k.kind === 'repair' ? 0x3ddc84 : 0xffc23d);
      if (k.kind === 'repair') {
        this.repairParts(REPAIR_KIT);
        this.say(`수리 키트 · 모든 부위 내구도 +${Math.round(REPAIR_KIT * 100)}%`, 'good');
      } else {
        this.salvage += this.cacheValue;
        this.say(`보급 상자 · +${this.cacheValue} CR`, 'good');
      }
    }
  }

  // ─── 로봇 ──────────────────────────────────────────────

  private updateRobot(dt: number): void {
    const s = this.stats;
    if (s.repair > 0) this.repairParts((s.repair * dt) / s.maxHp);
    for (const pt of Object.values(this.parts)) pt.flash = Math.max(0, pt.flash - dt * 3);
    if (s.shield > 0 && this.elapsed - this.lastHitAt >= ROBOT_SHIELD_DELAY) {
      this.shield = Math.min(s.shield, this.shield + s.shieldRegen * dt);
    }
    if (this.shieldBubble) {
      this.shieldPulse = Math.max(0, this.shieldPulse - dt * 4);
      const ratio = this.shield / s.shield;
      this.shieldBubble.visible = ratio > 0.02;
      setShieldOpacity(this.shieldBubble, 0.05 + ratio * 0.15 + this.shieldPulse * 0.3);
    }

    const g = this.robot.group;
    const p = g.position;

    this.updateFlight(dt);

    // 제트팩: 돌진 중이면 비행만 하고, 아니면 돌진할 적을 찾는다 (TP-34가 날고 있을 때는 쓰지 않는다)
    if (s.jet && (this.dash || (this.legSpeed > 0 && !this.flightActive && this.altitude < 0.3))) {
      if (!this.dash) {
        this.jetCooldown -= dt;
        const target = this.jetCooldown <= 0 ? this.pickDashTarget(p) : null;
        if (target) {
          this.dash = { target, from: p.clone(), land: this.landPoint(target, p), t: 0 };
          this.sfx.play('missile');
          this.arena.addShake(0.1);
        }
      }
      if (this.dash) {
        this.updateDash(dt);
        return;
      }
    }

    // 플레이어 입력: 화면 기준 방향을 카메라 방향에 맞춰 월드 방향으로 바꾼다
    const input = moveInput.vector;
    const camYaw = this.arena.cameraYaw;
    const fx = Math.sin(camYaw);
    const fz = Math.cos(camYaw);
    const move = new THREE.Vector3(fx * input.y - fz * input.x, 0, fz * input.y + fx * input.x);
    let moving = false;
    let moveYaw: number | null = null;
    const startPos = p.clone();
    const amount = Math.min(1, move.length());
    if (amount > 0.05 && this.legSpeed > 0) {
      move.normalize();
      let speed = s.speed * amount * this.legSpeed;
      const before = p.clone();
      p.addScaledVector(move, speed * dt);
      this.collideWorld(p);
      moving = p.distanceToSquared(before) > 1e-6;
      moveYaw = Math.atan2(move.x, move.z);
    } else {
      this.collideWorld(p);
    }
    const groundY = this.world.height(p.x, p.z);
    p.y = groundY + this.altitude;
    if (dt > 0) {
      const v = new THREE.Vector3((p.x - startPos.x) / dt, 0, (p.z - startPos.z) / dt);
      this.robotVel.lerp(v, Math.min(1, dt * 6));
      this.robotCenter.lerp(p, Math.min(1, dt * 1.2));
    }
    this.concealed = !this.airborne && this.world.inBush(p.x, p.z);
    this.highGround = groundY >= HIGH_GROUND;

    // 조준: 조준 칩이 고른 목표를 향해 초당 turnSpeed도까지만 돈다 (게임 규칙)
    const aim = this.pickAimTarget(p);
    const turn = THREE.MathUtils.degToRad(ROBOT.turnSpeed) * dt;
    if (aim) this.aimYaw = turnToward(this.aimYaw, Math.atan2(aim.pos.x - p.x, aim.pos.z - p.z), turn);
    else if (moveYaw !== null) this.aimYaw = turnToward(this.aimYaw, moveYaw, turn * 1.5);
    this.updateBodyFacing(moveYaw, dt);

    this.walkAmount += ((moving && !this.airborne ? 1 : 0) - this.walkAmount) * Math.min(1, dt * 8);
    if (moving) this.walkPhase += dt * 9 * ((s.speed * this.legSpeed) / 3.5);
    this.robot.animateWalk(this.walkPhase, this.walkAmount);
    g.updateMatrixWorld(true);
  }

  /** 땅에서는 장애물·구조물에 막히고, 날고 있으면 지도 경계만 지킨다 */
  private collideWorld(p: THREE.Vector3): void {
    if (this.airborne) {
      this.world.clampBounds(p, this.robotRadius);
      return;
    }
    this.world.collide(p, this.robotRadius);
    this.collideStructures(p);
  }

  /** 땅에서 충분히 떠 있는지 (지상 근접 공격·포탄·장애물을 피하고, 지상 무기로 공중을 쏜다) */
  private get airborne(): boolean {
    return this.altitude > 1.5;
  }

  /**
   * TP-34 비행: Space(휴대폰은 비행 버튼)를 누르고 있는 동안 최대 duration초 날아오른다.
   * 손을 떼거나 시간이 다 되면 내려오고, 그때부터 cooldown초 뒤에 다시 날 수 있다.
   */
  private updateFlight(dt: number): void {
    const f = this.stats.flight;
    if (!f) return;
    if (this.flightCooldown > 0 && !this.flightActive) this.flightCooldown = Math.max(0, this.flightCooldown - dt);
    const want = moveInput.fly && !this.robotDead && !this.dash;
    if (!moveInput.fly) this.flightNeedsRelease = false;
    if (!this.flightActive && want && this.flightCooldown <= 0 && !this.flightNeedsRelease) {
      this.flightActive = true;
      this.flightLeft = f.duration;
      this.sfx.play('missile');
    }
    if (this.flightActive) {
      this.flightLeft -= dt;
      if (!want || this.flightLeft <= 0) {
        this.flightActive = false;
        this.flightLeft = 0;
        this.flightCooldown = f.cooldown;
        this.flightNeedsRelease = want;
      }
    }
    const wasAirborne = this.airborne;
    const goal = this.flightActive ? ROBOT_FLY_HEIGHT : 0;
    // 오를 때는 부드럽게, 내려올 때는 조금 더 빨리
    this.altitude += (goal - this.altitude) * Math.min(1, dt * (this.flightActive ? 2.5 : 3.5));
    if (!this.flightActive && this.altitude < 0.02) this.altitude = 0;
    if (wasAirborne !== this.airborne) this.setAirWeapons(this.airborne);
    // 분사 불꽃: 나는 동안 등 아래 분사구에서 아래로
    if (this.flightActive || this.altitude > 0.2) {
      const down = new THREE.Vector3(0, -1, 0);
      const at = new THREE.Vector3();
      for (const t of this.robot.thrusters) {
        t.getWorldPosition(at);
        this.effects.thrust(at, down);
        if (this.flightActive) this.effects.thrust(at, down);
      }
    }
  }

  /** 날고 있는 동안에는 지상 전용 무기도 공중 유닛을 노린다 */
  private setAirWeapons(on: boolean): void {
    for (const w of this.weapons) {
      w.def = on && w.base.targets === 'ground' ? { ...w.base, targets: 'both' } : w.base;
    }
  }

  /** 구조물(포탑·사령부)은 밀리지 않으므로 로봇을 밀어낸다 */
  private collideStructures(p: THREE.Vector3): void {
    for (const e of this.enemies) {
      if (!e.alive || !e.def.structure) continue;
      const dx = p.x - e.pos.x;
      const dz = p.z - e.pos.z;
      const min = e.def.radius + this.robotRadius;
      const d = Math.hypot(dx, dz);
      if (d < min && d > 1e-4) {
        p.x = e.pos.x + (dx / d) * min;
        p.z = e.pos.z + (dz / d) * min;
      }
    }
  }

  // ─── 제트팩 돌진 ───────────────────────────────────────

  /**
   * 돌진할 적: 돌진 거리 안의 보이는 지상 적 중 조준 칩 우선순위가 가장 높은 적 (동률이면 가까운 순).
   * 비행체 앞에는 착지할 수 없고, 적이 떼로 뭉쳐 있는 곳에는 뛰어들지 않는다.
   */
  private pickDashTarget(p: THREE.Vector3): Enemy | null {
    const jet = this.stats.jet!;
    let best: Enemy | null = null;
    let bestKey = Infinity;
    let bestD = Infinity;
    for (const e of this.enemies) {
      if (!e.alive || !e.visible || e.def.flying || e.def.structure) continue;
      const d = this.distanceTo(p, e);
      if (d < jet.minRange || d > jet.range) continue;
      if (this.crowdAround(e) > JET_MAX_CROWD) continue;
      const key = this.priorityKey(e);
      if (key < bestKey || (key === bestKey && d < bestD)) {
        best = e;
        bestKey = key;
        bestD = d;
      }
    }
    return best;
  }

  private crowdAround(target: Enemy): number {
    let n = 0;
    for (const e of this.enemies) {
      if (e === target || !e.alive) continue;
      if (Math.hypot(e.pos.x - target.pos.x, e.pos.z - target.pos.z) - e.def.radius <= JET_CROWD_RADIUS + target.def.radius) n++;
    }
    return n;
  }

  /** 출발점에서 본 적의 바로 앞 (서로 닿을락 말락 한 거리) */
  private landPoint(e: Enemy, from: THREE.Vector3): THREE.Vector3 {
    const dir = new THREE.Vector3(e.pos.x - from.x, 0, e.pos.z - from.z);
    const len = dir.length();
    if (len > 1e-4) dir.divideScalar(len);
    const gap = e.def.radius + this.robotRadius + 0.2;
    const land = new THREE.Vector3(e.pos.x - dir.x * gap, 0, e.pos.z - dir.z * gap);
    this.world.collide(land, this.robotRadius);
    return land;
  }

  private updateDash(dt: number): void {
    const jet = this.stats.jet!;
    const d = this.dash!;
    const g = this.robot.group;
    const p = g.position;
    d.t = Math.min(1, d.t + dt / jet.duration);
    if (d.target.alive) d.land.copy(this.landPoint(d.target, d.from));

    const e = 1 - (1 - d.t) * (1 - d.t);
    p.x = d.from.x + (d.land.x - d.from.x) * e;
    p.z = d.from.z + (d.land.z - d.from.z) * e;
    p.y = this.world.height(p.x, p.z) + Math.sin(d.t * Math.PI) * jet.height;

    const look = d.target.alive ? d.target.pos : d.land;
    const yaw = Math.atan2(look.x - p.x, look.z - p.z);
    this.aimYaw = turnToward(this.aimYaw, yaw, Math.PI * 4 * dt);
    this.legsYaw = this.aimYaw;
    g.rotation.y = this.aimYaw;
    this.robot.setTorsoYaw(0);
    if (this.arcIndicator) {
      this.arcIndicator.position.set(p.x, this.world.height(p.x, p.z) + 0.06, p.z);
      this.arcIndicator.rotation.y = this.aimYaw;
    }

    this.walkAmount += (0 - this.walkAmount) * Math.min(1, dt * 8);
    this.robot.animateWalk(this.walkPhase, this.walkAmount);
    g.updateMatrixWorld(true);

    if (d.t < 0.92) {
      const tilt = 0.6;
      const dir = new THREE.Vector3(-Math.sin(this.aimYaw) * Math.cos(tilt), -Math.sin(tilt), -Math.cos(this.aimYaw) * Math.cos(tilt));
      const nozzles = (this.robot.weaponMeshes.core?.userData.nozzles as THREE.Object3D[] | undefined) ?? [];
      const fallback = new THREE.Vector3(p.x - Math.sin(this.aimYaw) * 0.7, p.y + 1.6, p.z - Math.cos(this.aimYaw) * 0.7);
      const sources = nozzles.length ? nozzles.map((n) => n.getWorldPosition(new THREE.Vector3())) : [fallback];
      for (const src of sources) {
        this.effects.thrust(src, dir);
        if (d.t < 0.25) this.effects.thrust(src, dir);
      }
      if (Math.random() < dt * 25) this.effects.smoke(sources[0]);
    }

    if (d.t >= 1) this.landDash();
  }

  private landDash(): void {
    const jet = this.stats.jet!;
    const d = this.dash!;
    this.dash = null;
    this.jetCooldown = jet.cooldown;
    const p = this.robot.group.position;
    p.y = this.world.height(p.x, p.z);
    this.robot.group.updateMatrixWorld(true);
    const ground = new THREE.Vector3(p.x, p.y + 0.3, p.z);
    this.effects.shockwave(ground, 2.2, 0xff8a3d);
    this.effects.smoke(ground);
    this.arena.addShake(0.25);
    if (d.target.alive) {
      this.effects.sparks(this.hitPoint(d.target), 0xffc04a, 8);
      this.damageEnemy(d.target, jet.damage, 'kinetic', jet.pierce);
      if (d.target.alive && jet.stun > 0) {
        d.target.stun = Math.max(d.target.stun, d.target.def.boss ? jet.stun / 2 : jet.stun);
      }
    }
    this.sfx.play('explosion');
  }

  // ─── 조준 방향 ─────────────────────────────────────────

  /**
   * 로봇이 바라볼 목표: 전방 무기가 노릴 수 있는 보이는 적 중 조준 칩 우선순위가 가장 높은 적.
   * 사거리 안에 없으면 가까이(사거리 + 6) 있는 적을 미리 바라본다. 그것도 없으면 null (이동 방향을 본다).
   */
  private pickAimTarget(p: THREE.Vector3): Enemy | null {
    const forward = this.weapons.filter((w) => !w.def.omni);
    let best: Enemy | null = null;
    let bestKey = Infinity;
    let bestD = Infinity;
    for (const e of this.enemies) {
      if (!e.alive || !e.visible) continue;
      const d = this.distanceTo(p, e);
      const usable = forward.some((w) => layerMatches(w.def.targets, e) && d <= this.rangeOf(w.def) && d >= (w.def.minRange ?? 0));
      if (!usable) continue;
      const key = this.priorityKey(e);
      if (key < bestKey || (key === bestKey && d < bestD)) {
        best = e;
        bestKey = key;
        bestD = d;
      }
    }
    if (best) return best;
    const near = this.nearestEnemy(p, true);
    const maxRange = Math.max(0, ...this.weapons.map((w) => this.rangeOf(w.def)));
    return near && this.distanceTo(p, near) <= maxRange + 6 ? near : null;
  }

  private inFireArc(e: Enemy): boolean {
    const p = this.robot.group.position;
    const dist = Math.hypot(e.pos.x - p.x, e.pos.z - p.z);
    const diff = Math.abs(angleDiff(Math.atan2(e.pos.x - p.x, e.pos.z - p.z), this.aimYaw));
    const margin = Math.atan2(e.def.radius, Math.max(0.5, dist));
    return diff <= THREE.MathUtils.degToRad(ROBOT.fireArc / 2) + margin;
  }

  /**
   * 몸 방향 연출 (게임 규칙에는 영향 없음).
   * 상체 회전을 켜면 다리는 이동 방향(또는 뒷걸음질 방향)을, 상체는 조준 방향을 향한다.
   */
  private updateBodyFacing(moveYaw: number | null, dt: number): void {
    const g = this.robot.group;
    if (!Battle.torsoAim) {
      g.rotation.y = this.aimYaw;
      this.legsYaw = this.aimYaw;
      this.robot.setTorsoYaw(0);
    } else {
      if (moveYaw !== null) {
        const back = moveYaw + Math.PI;
        const target = Math.abs(angleDiff(moveYaw, this.aimYaw)) <= Math.PI / 2 ? moveYaw : back;
        this.legsYaw = turnToward(this.legsYaw, target, Math.PI * 3 * dt);
      } else {
        this.legsYaw = turnToward(this.legsYaw, this.aimYaw, THREE.MathUtils.degToRad(ROBOT.turnSpeed) * dt);
      }
      g.rotation.y = this.legsYaw;
      this.robot.setTorsoYaw(THREE.MathUtils.clamp(angleDiff(this.aimYaw, this.legsYaw), -Math.PI / 2, Math.PI / 2));
    }
    if (this.arcIndicator) {
      this.arcIndicator.position.set(g.position.x, g.position.y + 0.06, g.position.z);
      this.arcIndicator.rotation.y = this.aimYaw;
    }
  }

  // ─── 이동 칩·지형 능력 ─────────────────────────────────

  private fireRateMult(): number {
    return 1;
  }

  /** 고지대에서는 사거리가 늘어난다 */
  private rangeOf(w: WeaponDef): number {
    let r = w.range;
    if (this.highGround) r *= TERRAIN.highRange;
    return r;
  }

  /** 부서진 팔·다리가 1·2·3초 중 무작위 간격으로 이음매에서 살짝 지직거리며 불씨를 튀긴다 */
  private updateCrackles(dt: number): void {
    if (!this.crackles.length || !this.robot.group.visible) return;
    const at = new THREE.Vector3();
    for (const c of this.crackles) {
      c.next -= dt;
      const now = c.next <= 0;
      if (c.echo > 0) c.echo -= dt;
      const echo = c.echo < 0;
      if (!now && !echo) continue;
      this.robot.jointPosition(c.part, at);
      if (now) {
        c.next = crackleInterval();
        c.echo = 0.12; // 바로 뒤에 한 번 더 튀어 지직거리는 느낌을 낸다
        this.effects.flash(at, 0xbfe6ff, 0.28);
        this.effects.sparks(at, 0x9fd8ff, 4);
        this.effects.sparks(at, 0xffaa33, 3);
        this.sfx.play('crackle');
      } else {
        c.echo = 0;
        this.effects.sparks(at, 0xffc266, 2);
      }
    }
  }

  /** 몸통 체력 */
  private get hp(): number {
    return this.parts.torso.hp;
  }

  /** 다리 상태에 따른 이동 속도 배율 */
  private get legSpeed(): number {
    const broken = (this.parts.legL.hp <= 0 ? 1 : 0) + (this.parts.legR.hp <= 0 ? 1 : 0);
    return LEG_SPEED[broken];
  }

  /** 부서지지 않은 부위 중 하나라도 체력이 깎였는지 */
  private robotDamaged(): boolean {
    return Object.values(this.parts).some((pt) => pt.hp > 0 && pt.hp < pt.max - 0.5);
  }

  /** 부서지지 않은 모든 부위를 각자 최대 체력의 fraction만큼 고친다. 부서진 부위는 되살리지 않는다 */
  private repairParts(fraction: number): void {
    for (const pt of Object.values(this.parts)) {
      if (pt.hp > 0) pt.hp = Math.min(pt.max, pt.hp + pt.max * fraction);
    }
  }

  private pickHitPart(): PartState {
    const alive = PARTS.filter((part) => this.parts[part.id].hp > 0);
    let r = Math.random() * alive.reduce((a, part) => a + part.hitWeight, 0);
    for (const part of alive) {
      r -= part.hitWeight;
      if (r <= 0) return this.parts[part.id];
    }
    return this.parts.torso;
  }

  /** 팔·다리 파괴: 팔이면 그 팔의 무기를 잃고, 다리면 이동 속도가 줄어든다 */
  private breakPart(pt: PartState): void {
    pt.hp = 0;
    const limb = pt.id as 'armL' | 'armR' | 'legL' | 'legR';
    // 팔·다리 파괴는 작은 폭발 (몸통 파괴는 damageRobot의 큰 폭발)
    this.robot.group.updateMatrixWorld(true);
    const joint = this.robot.jointPosition(limb, new THREE.Vector3());
    this.effects.explosion(joint, 0.9, 0xffaa44);
    this.effects.smoke(joint);
    this.sfx.play('explosion');
    this.arena.addShake(0.15);
    this.crackles.push({ part: limb, next: crackleInterval(), echo: 0 });
    if (pt.id === 'armL' || pt.id === 'armR') {
      const lost = this.weapons.filter((w) => w.slot === pt.id);
      for (const w of lost) {
        w.mesh.visible = false;
        if (w.beam) w.beam.visible = false;
      }
      this.weapons = this.weapons.filter((w) => w.slot !== pt.id);
      this.lostWeapons.push(...lost);
      if (this.arcIndicator && !this.weapons.some((w) => !w.def.omni)) this.arcIndicator.visible = false;
      this.say(`${pt.label} 파괴!${lost.length ? ` ${lost.map((w) => w.def.name).join(', ')} 상실` : ''}`, 'warn');
    } else {
      this.robot.setLegVisible(pt.id as 'legL' | 'legR', false);
      this.say(this.legSpeed > 0 ? `${pt.label} 파괴! 이동 속도 -50%` : `${pt.label} 파괴! 양다리를 잃어 이동 불가`, 'warn');
    }
  }

  private damageRobot(amount: number): void {
    if (this.finished) return;
    amount *= this.stats.damageTaken; // 기체 방어력
    this.lastHitAt = this.elapsed;
    if (this.robotAcc.timer <= 0) this.robotAcc.timer = NUMBER_WINDOW;
    this.robotAcc.raw += amount;
    if (this.shield > 0) {
      const absorbed = Math.min(this.shield, amount);
      this.shield -= absorbed;
      this.robotAcc.shield += absorbed;
      amount -= absorbed;
      this.shieldPulse = 1;
      this.sfx.play('shieldHit');
      if (amount <= 0) return;
    }
    // 맞은 부위: 부서지지 않은 부위 중 가중치로 고른다. 팔·다리가 견디지 못한 나머지 피해는 몸통이 받는다
    const hit = this.pickHitPart();
    let rest = amount;
    if (hit.id !== 'torso') {
      const dealt = Math.min(hit.hp, rest);
      hit.hp -= dealt;
      hit.flash = 1;
      rest -= dealt;
      if (hit.hp <= 0) this.breakPart(hit);
    }
    if (rest > 0) {
      this.parts.torso.hp -= rest;
      this.parts.torso.flash = 1;
    }
    this.robotAcc.hp += amount;
    this.robotFlash = 1;
    this.sfx.play('robotHit');
    this.arena.addShake(Math.min(0.3, amount * 0.012));
    if (this.parts.torso.hp <= 0) {
      this.parts.torso.hp = 0;
      this.robotDead = true;
      // 몸통 파괴는 큰 폭발: 화염구 두 겹과 충격파
      const pos = this.robot.group.position;
      const chest = new THREE.Vector3(pos.x, pos.y + this.chestY, pos.z);
      this.effects.explosion(chest, 4.5, 0xffaa44);
      this.effects.explosion(chest.clone().setY(pos.y + 1), 3, 0xff6622);
      this.effects.shockwave(new THREE.Vector3(pos.x, pos.y + 0.3, pos.z), 7, 0xffaa44);
      this.sfx.play('bigExplosion');
      this.arena.addShake(1.5);
      if (!this.robot.playSpecial('death')) this.robot.group.visible = false;
      this.finish(false, '기체 파괴');
    }
  }

  private damageBase(amount: number): void {
    if (this.finished || !this.world.base) return;
    this.baseHp -= amount;
    this.baseFlash = 1;
    if (this.baseHp <= 0) {
      this.baseHp = 0;
      const b = this.world.base;
      this.effects.explosion(new THREE.Vector3(b.x, (this.baseGroup?.position.y ?? 0) + 3, b.z), 6, 0xffaa44);
      this.sfx.play('bigExplosion');
      this.arena.addShake(1);
      if (this.baseGroup) this.baseGroup.visible = false;
      this.finish(false, '아군 기지 함락');
    }
  }

  // ─── 무기 ──────────────────────────────────────────────

  private updateWeapons(dt: number): void {
    const p = this.robot.group.position;
    for (const w of this.weapons) {
      w.recoil = Math.max(0, w.recoil - dt * 6);
      w.mesh.position.z = -w.recoil * 0.25;
      const muzzlePos = w.muzzle.getWorldPosition(new THREE.Vector3());

      if (w.def.fireMode === 'beam' || w.def.fireMode === 'flame') {
        this.updateBeam(w, muzzlePos, dt);
        continue;
      }

      w.cooldown -= dt * this.fireRateMult();
      if (w.cooldown > 0) continue;
      if (this.dash && w.def.fireMode === 'emp') {
        w.cooldown = 0;
        continue;
      }
      const targets = this.enemiesInRange(p, w.def, w.def.burst);
      if (targets.length === 0) {
        w.cooldown = 0;
        continue;
      }
      w.cooldown = 1 / w.def.fireRate;
      w.recoil = 1;

      switch (w.def.fireMode) {
        case 'bullet':
          this.fireBullet(w.def, muzzlePos, targets[0]);
          break;
        case 'missile':
          if (w.def.salvo) {
            for (let i = 0; i < w.def.burst; i++) this.fireMissile(w.def, muzzlePos, targets[0]);
          } else {
            for (const t of targets) this.fireMissile(w.def, muzzlePos, t);
          }
          break;
        case 'rail':
          this.fireRail(w.def, muzzlePos, targets[0]);
          break;
        case 'mortar':
          this.fireMortar(w.def, muzzlePos, targets[0]);
          break;
        case 'flak':
          this.fireFlak(w.def, muzzlePos, targets[0]);
          break;
        case 'gauss':
          this.fireGauss(w.def, muzzlePos, targets[0]);
          break;
        case 'emp':
          this.fireEmp(w.def);
          break;
      }
    }
  }

  private fireGauss(def: WeaponDef, from: THREE.Vector3, target: Enemy): void {
    const p = this.robot.group.position;
    const dir = new THREE.Vector3(target.pos.x - p.x, 0, target.pos.z - p.z).normalize();
    const range = this.rangeOf(def);
    const line = def.lineShot ?? { width: 1, falloff: 0 };
    const hits: { e: Enemy; along: number }[] = [];
    for (const e of this.enemies) {
      if (!e.alive || e.def.flying) continue;
      const rel = new THREE.Vector3(e.pos.x - p.x, 0, e.pos.z - p.z);
      const along = rel.dot(dir);
      if (along < 0 || along > range + e.def.radius) continue;
      const side = rel.addScaledVector(dir, -along).length();
      if (side <= line.width + e.def.radius) hits.push({ e, along });
    }
    hits.sort((a, b) => a.along - b.along);
    hits.forEach((h, i) => this.damageEnemy(h.e, def.damage * Math.pow(1 - line.falloff, i), def.damageType, def.pierce));

    const end = new THREE.Vector3(p.x + dir.x * range, from.y, p.z + dir.z * range);
    this.effects.beam(from, end, def.color, 0.25, 0.4);
    this.effects.beam(from, end, 0xffffff, 0.08, 0.25);
    this.effects.flash(from, def.color, 0.8);
    for (const h of hits) this.effects.sparks(this.hitPoint(h.e), def.color, 6);
    this.arena.addShake(0.25);
    this.sfx.play('rail');
  }

  private fireEmp(def: WeaponDef): void {
    const p = this.robot.group.position;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      if (Math.hypot(e.pos.x - p.x, e.pos.z - p.z) - e.def.radius > def.aoeRadius) continue;
      this.damageEnemy(e, def.damage, def.damageType, def.pierce);
      if (e.alive && def.stun) e.stun = Math.max(e.stun, e.def.boss ? def.stun / 2 : def.stun);
    }
    this.effects.shockwave(new THREE.Vector3(p.x, p.y + 1.2, p.z), def.aoeRadius, def.color);
    this.arena.addShake(0.15);
    this.sfx.play('shieldHit');
  }

  private fireMortar(def: WeaponDef, from: THREE.Vector3, target: Enemy): void {
    const mesh = new THREE.Mesh(enemyShotGeo, projectileMat(def.color));
    mesh.position.copy(from);
    this.arena.scene.add(mesh);
    const to = new THREE.Vector3(target.pos.x, target.groundY + 0.1, target.pos.z);
    const dist = from.distanceTo(to);
    this.projectiles.push({
      kind: 'mortar',
      layer: 'ground',
      arc: { from: from.clone(), to, t: 0, duration: dist / def.projectileSpeed, height: Math.max(4, dist * 0.45) },
      mesh,
      vel: new THREE.Vector3(),
      speed: def.projectileSpeed,
      target: null,
      aim: to,
      weapon: def,
      damage: def.damage,
      life: 10,
      trail: 0,
      done: false,
    });
    this.effects.flash(from, def.color, 0.5);
    this.arena.addShake(0.05);
    this.sfx.play('missile');
  }

  private fireFlak(def: WeaponDef, from: THREE.Vector3, target: Enemy): void {
    const mesh = new THREE.Mesh(bulletGeo, projectileMat(def.color));
    mesh.scale.setScalar(1.6);
    mesh.position.copy(from);
    this.arena.scene.add(mesh);
    const aim = this.hitPoint(target);
    this.projectiles.push({
      kind: 'flak',
      layer: 'air',
      mesh,
      vel: aim.clone().sub(from).normalize().multiplyScalar(def.projectileSpeed),
      speed: def.projectileSpeed,
      target,
      aim,
      weapon: def,
      damage: def.damage,
      life: 2,
      trail: 0,
      done: false,
    });
    this.effects.flash(from, def.color, 0.3);
    this.sfx.play('autocannon');
  }

  private splash(at: THREE.Vector3, w: WeaponDef, damage: number, layer: TargetLayer): void {
    for (const e of this.enemies) {
      if (!e.alive || !layerMatches(layer, e)) continue;
      const d = Math.hypot(e.pos.x - at.x, e.pos.z - at.z) - e.def.radius;
      if (d > w.aoeRadius) continue;
      const falloff = 1 - (0.5 * Math.max(0, d)) / w.aoeRadius;
      this.damageEnemy(e, damage * falloff, w.damageType, w.pierce);
    }
  }

  private flameTick(w: WeaponState, aimAt: Enemy): void {
    const p = this.robot.group.position;
    const dir = Math.atan2(aimAt.pos.x - p.x, aimAt.pos.z - p.z);
    const half = ((w.def.coneAngle ?? 40) * Math.PI) / 360;
    for (const e of this.enemies) {
      if (!e.alive || e.def.flying) continue;
      if (this.distanceTo(p, e) > this.rangeOf(w.def)) continue;
      let diff = Math.atan2(e.pos.x - p.x, e.pos.z - p.z) - dir;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      if (Math.abs(diff) > half + Math.atan2(e.def.radius, Math.max(0.5, this.distanceTo(p, e)))) continue;
      this.damageEnemy(e, w.def.damage, w.def.damageType, w.def.pierce);
      if (w.def.burn && e.alive) {
        e.burn = Math.max(e.burn, w.def.burn.duration);
        e.burnDps = Math.max(e.burnDps, w.def.burn.dps);
      }
    }
  }

  private fireBullet(def: WeaponDef, from: THREE.Vector3, target: Enemy, fromAlly = false): void {
    const mesh = new THREE.Mesh(bulletGeo, projectileMat(def.color));
    mesh.position.copy(from);
    this.arena.scene.add(mesh);
    const aim = this.hitPoint(target);
    this.projectiles.push({
      kind: 'bullet',
      layer: 'both',
      mesh,
      vel: aim.clone().sub(from).normalize().multiplyScalar(def.projectileSpeed),
      speed: def.projectileSpeed,
      target,
      aim,
      weapon: def,
      damage: def.damage,
      life: 2,
      trail: 0,
      done: false,
      fromAlly,
    });
    this.effects.flash(from, def.color, 0.25);
    this.sfx.play('autocannon');
  }

  private fireMissile(def: WeaponDef, from: THREE.Vector3, target: Enemy): void {
    const mesh = new THREE.Mesh(missileGeo, projectileMat(def.color));
    mesh.position.copy(from);
    this.arena.scene.add(mesh);
    const aim = this.hitPoint(target);
    const dir = aim.clone().sub(from).setY(0).normalize();
    const vel = dir
      .multiplyScalar(0.4)
      .add(new THREE.Vector3((Math.random() - 0.5) * 0.8, 1, (Math.random() - 0.5) * 0.8))
      .normalize()
      .multiplyScalar(def.projectileSpeed * 0.6);
    this.projectiles.push({
      kind: 'missile',
      layer: target.def.flying ? 'air' : 'ground',
      mesh,
      vel,
      speed: def.projectileSpeed,
      target,
      aim,
      weapon: def,
      damage: def.damage,
      life: 4,
      trail: 0,
      done: false,
    });
    this.sfx.play('missile');
  }

  private fireRail(def: WeaponDef, from: THREE.Vector3, target: Enemy): void {
    const hit = this.hitPoint(target);
    this.effects.beam(from, hit, def.color, 0.14, 0.3);
    this.effects.beam(from, hit, 0xffffff, 0.05, 0.18);
    this.effects.flash(from, def.color, 0.5);
    this.effects.sparks(hit, def.color, 8);
    this.arena.addShake(0.12);
    this.sfx.play('rail');
    this.damageEnemy(target, def.damage, def.damageType, def.pierce);
  }

  private updateBeam(w: WeaponState, from: THREE.Vector3, dt: number): void {
    const flame = w.def.fireMode === 'flame';
    const p = this.robot.group.position;
    let t = w.beamTarget;
    if (
      !t ||
      !t.alive ||
      !t.visible ||
      (this.dash && t !== this.dash.target) ||
      this.distanceTo(p, t) > this.rangeOf(w.def) ||
      (!w.def.omni && !this.inFireArc(t))
    ) {
      t = this.enemiesInRange(p, w.def, 1)[0] ?? null;
    }
    w.beamTarget = t;
    if (!t) {
      if (w.beam) w.beam.visible = false;
      w.cooldown = Math.max(0, w.cooldown - dt);
      return;
    }

    const hit = this.hitPoint(t);
    if (w.beam) {
      w.beam.visible = true;
      setBeam(w.beam, from, hit, 0.06 + Math.random() * 0.03);
    }
    if (flame) this.effects.flame(from, hit, w.def.range);
    w.cooldown -= dt * this.fireRateMult();
    while (w.cooldown <= 0 && t.alive) {
      if (flame) this.flameTick(w, t);
      else this.damageEnemy(t, w.def.damage, w.def.damageType, w.def.pierce);
      w.cooldown += 1 / w.def.fireRate;
    }
    if (w.cooldown < 0) w.cooldown = 0;
    if (flame) {
      this.sfx.play('flame');
      return;
    }
    if (Math.random() < dt * 20) this.effects.sparks(hit, w.def.color, 2);
    this.sfx.play('laser');
  }

  // ─── 적 ────────────────────────────────────────────────

  private damageEnemy(e: Enemy, amount: number, type: DamageType, pierce: number, fromAlly = false): void {
    if (!e.alive) return;
    const hadShield = e.shield > 0;
    const dealt = applyDamage(e, e.def.armor, amount, type, pierce);
    e.acc.shield += dealt.shield;
    e.acc.hp += dealt.hp;
    e.acc.raw += amount;
    if (e.acc.timer <= 0) e.acc.timer = NUMBER_WINDOW;
    e.flash = 0.08;
    // 맞은 적은 쏜 쪽(로봇 / 지원 로봇)을 잠시 노린다
    if (fromAlly) e.allyAggro = 4;
    else e.aggro = 4;
    if (hadShield) e.shieldPulse = 1;
    if (!e.alerted) this.alert(e);
    if (e === this.hq) this.raiseAlarm();
    this.sfx.play(hadShield ? 'shieldHit' : 'hit');
    if (e.hp <= 0) this.killEnemy(e);
  }

  private flushEnemyNumber(e: Enemy): void {
    const a = e.acc;
    const total = a.shield + a.hp;
    if (this.numbers && a.raw > 0 && e.visible) {
      const efficiency = total / a.raw;
      const kind: NumberKind =
        total >= 60 ? 'big' : a.hp < 0.01 && a.shield > 0 ? 'shield' : efficiency < 0.4 ? 'weak' : 'normal';
      this.numbers.spawn(new THREE.Vector3(e.pos.x, e.groundY + e.model.barHeight + 0.2, e.pos.z), total, kind);
    }
    e.acc = newAcc();
  }

  private flushRobotNumber(): void {
    const p = this.robot.group.position;
    this.numbers?.spawn(new THREE.Vector3(p.x, p.y + 3.6, p.z), this.robotAcc.hp + this.robotAcc.shield, 'player');
    this.robotAcc = newAcc();
  }

  private killEnemy(e: Enemy): void {
    e.alive = false;
    this.killed++;
    this.flushEnemyNumber(e);
    const big = e.def.radius > 1;
    this.effects.explosion(this.hitPoint(e), e.def.radius * 1.6, big ? 0xffaa44 : e.def.color);
    this.sfx.play(big ? 'bigExplosion' : 'explosion');
    this.arena.addShake(big ? 0.5 : 0.05);
    this.removeEnemy(e);
  }

  private removeEnemy(e: Enemy): void {
    this.arena.scene.remove(e.model.group);
    e.model.dispose();
    this.arena.scene.remove(e.bar.group);
    e.bar.dispose();
  }

  /** 적이 노릴 대상과 갈 곳 */
  private goalOf(e: Enemy, rp: THREE.Vector3): { x: number; z: number; target: 'robot' | 'base' | 'ally' | null; reach: number } {
    const robotReach = e.def.attackRange + e.def.radius + this.robotRadius;
    if (e.def.structure) return { x: rp.x, z: rp.z, target: e.alerted ? 'robot' : null, reach: robotReach };
    if (e.mode === 'guard') return { x: e.home.x, z: e.home.z, target: null, reach: 1 };
    const base = this.world.base;
    if (e.mode === 'assault' && base && this.baseHp > 0) {
      const dRobot = Math.hypot(rp.x - e.pos.x, rp.z - e.pos.z);
      // 지원 로봇이 가까이 있거나 지원 로봇에게 맞았으면 (로봇에게 맞은 게 아니라면) 지원 로봇을 노린다
      const a = this.ally;
      if (a?.alive && e.aggro <= 0 && (e.allyAggro > 0 || Math.hypot(a.pos.x - e.pos.x, a.pos.z - e.pos.z) < 7) && dRobot > 10) {
        return { x: a.pos.x, z: a.pos.z, target: 'ally', reach: e.def.attackRange + e.def.radius + ALLY.radius };
      }
      if (dRobot > 10 && e.aggro <= 0) {
        return { x: base.x, z: base.z, target: 'base', reach: e.def.attackRange + e.def.radius + 3.6 };
      }
    }
    return { x: rp.x, z: rp.z, target: 'robot', reach: robotReach };
  }

  private updateEnemies(dt: number): void {
    const rp = this.robot.group.position;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const def = e.def;

      // 경계병: 로봇을 알아채는지 (수풀에 숨으면 거리가 절반)
      if (!e.alerted && !this.robotDead) {
        const detect = (def.structure ? def.attackRange + 3 : GUARD_DETECT) * (this.concealed ? TERRAIN.bushDetect : 1);
        if (def.attackRange > 0 && Math.hypot(rp.x - e.pos.x, rp.z - e.pos.z) <= detect) this.alert(e);
      }
      e.aggro = Math.max(0, e.aggro - dt);
      e.allyAggro = Math.max(0, e.allyAggro - dt);

      const goal = this.goalOf(e, rp);
      const to = new THREE.Vector3(goal.x - e.pos.x, 0, goal.z - e.pos.z);
      const d = to.length();
      if (d > 1e-4) to.divideScalar(d);

      const stunned = e.stun > 0;
      if (stunned) {
        e.stun -= dt;
        if (e.visible && Math.random() < dt * 10) this.effects.sparks(this.hitPoint(e), 0x7aa8ff, 1);
      }

      if (!stunned && !this.robotDead && !def.structure && d > goal.reach * 0.9) {
        const dir = def.flying ? to : this.world.steer(e.pos, to, def.radius);
        e.pos.addScaledVector(dir, def.speed * dt);
      }
      const turnRate = def.model === 'tank' || def.model === 'juggernaut' ? 2.5 : 8;
      if (!stunned && (!def.structure || goal.target) && (d > 0.5 || goal.target)) {
        const faceX = goal.target === 'robot' ? rp.x - e.pos.x : goal.target === 'ally' ? goal.x - e.pos.x : to.x;
        const faceZ = goal.target === 'robot' ? rp.z - e.pos.z : goal.target === 'ally' ? goal.z - e.pos.z : to.z;
        if (def.model !== 'hq') e.model.group.rotation.y = lerpAngle(e.model.group.rotation.y, Math.atan2(faceX, faceZ), Math.min(1, dt * turnRate));
      }

      if (!stunned) e.cooldown -= dt;
      // 날고 있는 로봇에게는 지상 근접 공격(드론·자폭 로버)이 닿지 않는다
      const reachAir = def.ranged || !!def.flying || !this.airborne;
      const canHit = goal.target === 'base' || goal.target === 'ally' || (goal.target === 'robot' && !this.dash && reachAir);
      if (!stunned && !this.finished && canHit && d <= goal.reach && e.cooldown <= 0 && def.attackDamage + (def.explode?.damage ?? 0) > 0) {
        e.cooldown = def.attackCooldown;
        this.enemyAttack(e, goal.target === 'base' ? 'base' : goal.target === 'ally' ? 'ally' : 'robot');
      }

      if (!e.alive) continue;
      if (e.maxShield > 0 && !stunned) e.shield = Math.min(e.maxShield, e.shield + def.shieldRegen * this.hpScale * dt);

      if (e.burn > 0) {
        e.burn -= dt;
        const dmg = e.burnDps * dt;
        e.hp -= dmg;
        e.acc.hp += dmg;
        e.acc.raw += dmg;
        if (e.acc.timer <= 0) e.acc.timer = NUMBER_WINDOW;
        if (e.visible && Math.random() < dt * 8) this.effects.sparks(this.hitPoint(e), 0xff6a1a, 1);
        if (e.hp <= 0) {
          this.killEnemy(e);
          continue;
        }
      } else if (def.hpRegen && e.hp < e.maxHp) {
        e.hp = Math.min(e.maxHp, e.hp + def.hpRegen * this.hpScale * dt);
        if (e.visible && Math.random() < dt * 4) this.effects.sparks(this.hitPoint(e), 0x3ddc84, 1);
      }

      // 보스는 로봇을 알아챈 뒤에만 부하를 부른다
      if (def.summon && e.alerted && !this.finished && !stunned) {
        e.summonTimer -= dt;
        if (e.summonTimer <= 0) {
          e.summonTimer = def.summon.interval;
          this.summon(e);
        }
      }

      if (e.acc.timer > 0) {
        e.acc.timer -= dt;
        if (e.acc.timer <= 0) this.flushEnemyNumber(e);
      }
      e.flash = Math.max(0, e.flash - dt);
      e.model.setFlash(e.flash > 0);
      if (e.visible) e.model.update(dt);
      if (e.model.shield) {
        e.shieldPulse = Math.max(0, e.shieldPulse - dt * 4);
        const ratio = e.shield / e.maxShield;
        e.model.shield.visible = ratio > 0.02;
        setShieldOpacity(e.model.shield, 0.08 + ratio * 0.25 + e.shieldPulse * 0.35);
        e.model.shield.scale.setScalar(1 + e.shieldPulse * 0.08);
      }
      if (def.flying || def.model === 'drone' || def.model === 'shielder') {
        e.model.body.position.y = e.model.bobBase + Math.sin(this.elapsed * 4 + e.phase) * (def.flying ? 0.3 : 0.12);
      }
      if (def.explode) {
        const beacon = e.model.group.getObjectByName('beacon');
        if (beacon) beacon.visible = Math.sin(this.elapsed * (d < 6 ? 30 : 10)) > 0;
      }
    }

    this.separateEnemies();
    for (const e of this.enemies) {
      if (!e.alive) continue;
      e.groundY = this.world.height(e.pos.x, e.pos.z);
      e.model.group.position.set(e.pos.x, e.groundY, e.pos.z);
    }
    this.enemies = this.enemies.filter((e) => e.alive);
  }

  private enemyAttack(e: Enemy, at: 'robot' | 'base' | 'ally'): void {
    const atBase = at === 'base';
    const atAlly = at === 'ally' && !!this.ally;
    const rp = this.robot.group.position;
    const base = this.world.base;
    if (e.def.explode) {
      this.effects.explosion(this.hitPoint(e), e.def.explode.radius, 0xff5a36);
      this.sfx.play('bigExplosion');
      if (atBase) this.damageBase(e.def.explode.damage);
      else if (atAlly) this.damageAlly(e.def.explode.damage);
      else {
        this.arena.addShake(0.4);
        this.damageRobot(e.def.explode.damage);
      }
      e.alive = false;
      this.killed++;
      this.removeEnemy(e);
      return;
    }
    if (!e.def.ranged) {
      if (atBase) this.damageBase(e.def.attackDamage);
      else if (atAlly) this.damageAlly(e.def.attackDamage);
      else {
        this.damageRobot(e.def.attackDamage);
        this.effects.sparks(new THREE.Vector3(rp.x, rp.y + 1.5, rp.z), 0xffaa55, 3);
      }
      return;
    }
    const from = e.model.muzzle.getWorldPosition(new THREE.Vector3());
    const shot: ShotType = e.def.shot ?? 'aimed';
    const cfg = ENEMY_SHOTS[shot];
    // 노릴 곳: 기지는 그대로, 지원 로봇은 지금 위치, 로봇은 탄 성격에 따라 지금 위치 또는 예측 위치
    let aim: THREE.Vector3;
    if (atBase && base) aim = new THREE.Vector3(base.x, (this.baseGroup?.position.y ?? 0) + 2.4, base.z);
    else if (atAlly) aim = new THREE.Vector3(this.ally!.pos.x, this.ally!.model.group.position.y + 1.6, this.ally!.pos.z);
    else {
      aim = new THREE.Vector3(rp.x, rp.y + this.chestY, rp.z);
      if (cfg.center && Math.random() < cfg.center) {
        const c = this.robotCenter;
        aim.set(c.x, c.y + this.chestY, c.z);
      } else if (cfg.accuracy) {
        const [lo, hi] = cfg.accuracy;
        aim = this.leadPoint(from, aim, this.robotVel, cfg.speed, lo + Math.random() * (hi - lo));
      }
    }
    const heavy = e.def.model === 'tank' || e.def.model === 'juggernaut' || e.def.model === 'turret';
    const color = shot === 'homing' ? 0xd07bff : heavy ? 0xff5522 : 0x7fd0ff;
    const mesh = new THREE.Mesh(enemyShotGeo, projectileMat(color));
    mesh.position.copy(from);
    if (heavy) mesh.scale.setScalar(e.def.model === 'juggernaut' ? 2 : 1.5);
    if (shot === 'homing') mesh.scale.setScalar(1.8);
    this.arena.scene.add(mesh);
    const pr: Projectile = {
      kind: 'enemy',
      layer: 'both',
      mesh,
      vel: aim.clone().sub(from).normalize().multiplyScalar(cfg.speed),
      speed: cfg.speed,
      target: null,
      aim,
      weapon: null,
      damage: e.def.attackDamage,
      // 곧은 탄은 사거리의 1.6배쯤 날아가면 사라진다
      life: shot === 'homing' ? (cfg.life ?? 4) : (e.def.attackRange * 1.6) / cfg.speed + 0.3,
      trail: 0,
      done: false,
      toBase: atBase,
      toAlly: atAlly,
      shot,
      hit: null,
    };
    if (shot === 'shell') {
      // 포탄: 예측 위치의 바닥으로 포물선을 그리며 떨어지고, 떨어질 곳에 경고 원이 보인다
      const to = new THREE.Vector3(aim.x, this.world.height(aim.x, aim.z) + 0.2, aim.z);
      const dist = Math.hypot(to.x - from.x, to.z - from.z);
      pr.arc = { from: from.clone(), to, t: 0, duration: Math.max(0.5, dist / cfg.speed), height: 2 + dist * (cfg.arc ?? 0.25) };
      pr.radius = e.def.shotRadius ?? 2;
      pr.marker = new THREE.Mesh(
        shellMarkerGeo,
        new THREE.MeshBasicMaterial({ color: 0xff4422, transparent: true, opacity: 0.35, depthWrite: false }),
      );
      pr.marker.scale.setScalar(pr.radius);
      pr.marker.position.set(to.x, to.y + 0.05, to.z);
      this.arena.scene.add(pr.marker);
    }
    this.projectiles.push(pr);
    if (e.visible) this.effects.flash(from, 0xffaa55, heavy ? 0.6 : 0.3);
    if (heavy && e.visible) this.arena.addShake(0.05);
    if (e.visible) this.sfx.play('enemyShot');
  }

  /** 적끼리, 적과 로봇이 겹치지 않게 밀어낸다 (반경² 비례 질량, 구조물은 움직이지 않음). */
  private separateEnemies(): void {
    const list = this.enemies;
    const rp = this.robot.group.position;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (!b.alive || !!a.def.flying !== !!b.def.flying) continue;
        if (a.def.structure && b.def.structure) continue;
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        const min = a.def.radius + b.def.radius;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min || d2 < 1e-8) continue;
        const d = Math.sqrt(d2);
        const overlap = min - d;
        let ma = a.def.radius ** 2;
        let mb = b.def.radius ** 2;
        if (a.def.structure) {
          ma = 1;
          mb = 0;
        } else if (b.def.structure) {
          ma = 0;
          mb = 1;
        }
        const nx = dx / d;
        const nz = dz / d;
        a.pos.x -= nx * overlap * (mb / (ma + mb));
        a.pos.z -= nz * overlap * (mb / (ma + mb));
        b.pos.x += nx * overlap * (ma / (ma + mb));
        b.pos.z += nz * overlap * (ma / (ma + mb));
      }
      if (a.def.structure) continue;
      if (!this.robotDead && !this.dash && !a.def.flying && !this.airborne) {
        const dx = a.pos.x - rp.x;
        const dz = a.pos.z - rp.z;
        const min = a.def.radius + this.robotRadius;
        const d = Math.hypot(dx, dz);
        if (d < min && d > 1e-4) {
          a.pos.x = rp.x + (dx / d) * min;
          a.pos.z = rp.z + (dz / d) * min;
        }
      }
      const ally = this.ally;
      if (ally?.alive && !a.def.flying) {
        const dx = a.pos.x - ally.pos.x;
        const dz = a.pos.z - ally.pos.z;
        const min = a.def.radius + ALLY.radius;
        const d = Math.hypot(dx, dz);
        if (d < min && d > 1e-4) {
          a.pos.x = ally.pos.x + (dx / d) * min;
          a.pos.z = ally.pos.z + (dz / d) * min;
        }
      }
      if (!a.def.flying) this.world.collide(a.pos, a.def.radius);
      else {
        const lim = this.world.size - 1;
        a.pos.x = THREE.MathUtils.clamp(a.pos.x, -lim, lim);
        a.pos.z = THREE.MathUtils.clamp(a.pos.z, -lim, lim);
      }
    }
  }

  private updateBars(): void {
    const q = this.arena.camera.quaternion;
    const a = this.ally;
    if (a) {
      a.bar.group.visible = a.alive && a.hp < ALLY.hp;
      if (a.bar.group.visible) {
        a.bar.group.position.set(a.pos.x, a.model.group.position.y + 3.2, a.pos.z);
        a.bar.group.quaternion.copy(q);
        a.bar.set(a.hp / ALLY.hp, 0);
      }
    }
    for (const e of this.enemies) {
      const damaged = e.hp < e.maxHp || (e.maxShield > 0 && e.shield < e.maxShield - 0.5);
      e.bar.group.visible = damaged && e.visible;
      if (!e.bar.group.visible) continue;
      e.bar.group.position.set(e.pos.x, e.groundY + e.model.barHeight, e.pos.z);
      e.bar.group.quaternion.copy(q);
      e.bar.set(e.hp / e.maxHp, e.maxShield > 0 ? e.shield / e.maxShield : 0);
    }
  }

  // ─── 투사체 ────────────────────────────────────────────

  /** 로봇이 지금 속도 그대로 움직일 때 탄과 만나는 곳 (accuracy만큼만 앞을 본다) */
  private leadPoint(from: THREE.Vector3, target: THREE.Vector3, vel: THREE.Vector3, speed: number, accuracy: number): THREE.Vector3 {
    let t = from.distanceTo(target) / speed;
    let p = target;
    for (let i = 0; i < 3; i++) {
      p = target.clone().addScaledVector(vel, t * accuracy);
      t = from.distanceTo(p) / speed;
    }
    return p;
  }

  /**
   * 적의 곧은 탄·유도탄: 쏜 뒤로는 방향을 바꾸지 않고(유도탄만 천천히 틂) 날아가다가
   * 로봇·지원 로봇·기지·나무·바위·언덕에 닿으면 터진다. 사거리를 넘으면 사라진다.
   */
  private updateEnemyShot(pr: Projectile, dt: number): void {
    const rp = this.robot.group.position;
    const robotOk = !this.robotDead && !this.dash && !this.finished;
    if (pr.shot === 'homing' && !pr.toBase) {
      const a = this.ally;
      const chase = pr.toAlly
        ? a?.alive
          ? new THREE.Vector3(a.pos.x, a.model.group.position.y + 1.6, a.pos.z)
          : null
        : robotOk
          ? new THREE.Vector3(rp.x, rp.y + this.chestY, rp.z)
          : null;
      if (chase) {
        const want = chase.sub(pr.mesh.position).normalize().multiplyScalar(pr.speed);
        pr.vel.lerp(want, Math.min(1, (ENEMY_SHOTS.homing.turn ?? 1.5) * dt)).setLength(pr.speed);
      }
      pr.trail -= dt;
      if (pr.trail <= 0) {
        pr.trail = 0.05;
        this.effects.smoke(pr.mesh.position);
      }
    }
    if (pr.life <= 0) {
      pr.done = true; // 빗나간 탄은 조용히 사라진다
      return;
    }
    const pos = pr.mesh.position;
    pos.addScaledVector(pr.vel, dt);

    // 맞은 대상 판정 (탄이 빠르지 않아 한 프레임에 몸통을 건너뛰지 않는다)
    const ground = this.world.height(pos.x, pos.z);
    if (robotOk && Math.hypot(pos.x - rp.x, pos.z - rp.z) < this.robotRadius + 0.3 && pos.y >= rp.y - 0.2 && pos.y <= rp.y + 3.4) {
      pr.hit = 'robot';
    } else if (this.ally?.alive && Math.hypot(pos.x - this.ally.pos.x, pos.z - this.ally.pos.z) < ALLY.radius + 0.35 && pos.y <= this.ally.model.group.position.y + 3) {
      pr.hit = 'ally';
    } else if (pr.toBase && this.world.base && Math.hypot(pos.x - this.world.base.x, pos.z - this.world.base.z) < 4.5) {
      pr.hit = 'base';
    } else if (pos.y <= ground || this.shotBlocked(pos, ground)) {
      pr.hit = null;
    } else {
      return;
    }
    this.impact(pr);
  }

  /** 나무·바위가 탄을 막는지 (엄폐) */
  private shotBlocked(pos: THREE.Vector3, ground: number): boolean {
    for (const o of this.world.nearbyObstacles(pos.x, pos.z, 1)) {
      const reach = o.kind === 'tree' ? o.r + 0.3 : o.r;
      if (Math.hypot(pos.x - o.x, pos.z - o.z) < reach && pos.y < ground + (o.h ?? 3)) return true;
    }
    return false;
  }

  /** 포탄 폭발: 반경 안이면 가까울수록 세게 (가장자리 50%) */
  private shellBlast(pr: Projectile, at: THREE.Vector3): void {
    const r = pr.radius ?? 2;
    this.effects.explosion(at, r * 0.6, 0xff6633);
    this.sfx.play('explosion');
    const scale = (d: number) => (d <= r ? 1 - 0.5 * (d / r) : 0);
    const rp = this.robot.group.position;
    if (!this.robotDead && !this.dash && !this.finished && !this.airborne) {
      const k = scale(Math.max(0, Math.hypot(at.x - rp.x, at.z - rp.z) - this.robotRadius * 0.5));
      if (k > 0) {
        this.damageRobot(pr.damage * k);
        this.arena.addShake(0.15);
      }
    }
    const a = this.ally;
    if (a?.alive) {
      const k = scale(Math.max(0, Math.hypot(at.x - a.pos.x, at.z - a.pos.z) - ALLY.radius * 0.5));
      if (k > 0) this.damageAlly(pr.damage * k);
    }
    const b = this.world.base;
    if (pr.toBase && b && Math.hypot(at.x - b.x, at.z - b.z) < r + 4) this.damageBase(pr.damage);
  }

  private removeProjectile(pr: Projectile): void {
    this.arena.scene.remove(pr.mesh);
    if (pr.marker) {
      this.arena.scene.remove(pr.marker);
      (pr.marker.material as THREE.Material).dispose();
    }
  }

  private updateProjectiles(dt: number): void {
    const rp = this.robot.group.position;
    for (const pr of this.projectiles) {
      pr.life -= dt;
      if (pr.arc) {
        const a = pr.arc;
        a.t += dt / a.duration;
        if (a.t >= 1) {
          pr.mesh.position.copy(a.to);
          this.impact(pr);
          continue;
        }
        pr.mesh.position.lerpVectors(a.from, a.to, a.t);
        pr.mesh.position.y += Math.sin(a.t * Math.PI) * a.height;
        if (pr.marker) (pr.marker.material as THREE.MeshBasicMaterial).opacity = 0.25 + a.t * 0.45;
        pr.trail -= dt;
        if (pr.trail <= 0) {
          pr.trail = 0.05;
          this.effects.smoke(pr.mesh.position);
        }
        continue;
      }
      if (pr.kind === 'enemy') {
        this.updateEnemyShot(pr, dt);
        continue;
      }
      if (pr.target?.alive) {
        pr.aim.copy(this.hitPoint(pr.target));
      }

      const toAim = new THREE.Vector3().subVectors(pr.aim, pr.mesh.position);
      const dist = toAim.length();
      if (pr.kind === 'missile') {
        pr.vel.lerp(toAim.clone().normalize().multiplyScalar(pr.speed), Math.min(1, dt * 3.5));
        pr.trail -= dt;
        if (pr.trail <= 0) {
          pr.trail = 0.03;
          this.effects.smoke(pr.mesh.position);
        }
      } else {
        pr.vel.copy(toAim).normalize().multiplyScalar(pr.speed);
      }

      const stepLen = pr.vel.length() * dt;
      if (dist <= stepLen + (pr.kind === 'missile' || pr.kind === 'flak' ? 0.4 : 0.25) || pr.life <= 0) {
        pr.mesh.position.copy(pr.aim);
        this.impact(pr);
        continue;
      }
      pr.mesh.position.addScaledVector(pr.vel, dt);
      if (pr.kind === 'missile') pr.mesh.lookAt(pr.mesh.position.clone().add(pr.vel));
    }

    const alive: Projectile[] = [];
    for (const pr of this.projectiles) {
      if (pr.done) this.removeProjectile(pr);
      else alive.push(pr);
    }
    this.projectiles = alive;
  }

  private impact(pr: Projectile): void {
    pr.done = true;
    const at = pr.mesh.position;
    switch (pr.kind) {
      case 'bullet':
        this.effects.sparks(at, pr.weapon!.color, 3);
        if (pr.target?.alive) this.damageEnemy(pr.target, pr.damage, pr.weapon!.damageType, pr.weapon!.pierce, pr.fromAlly);
        break;
      case 'missile':
      case 'mortar':
      case 'flak': {
        const w = pr.weapon!;
        this.effects.explosion(at, w.aoeRadius * (pr.kind === 'mortar' ? 0.9 : 0.7), w.color);
        this.sfx.play(pr.kind === 'mortar' ? 'bigExplosion' : 'explosion');
        this.arena.addShake(pr.kind === 'mortar' ? 0.2 : 0.06);
        this.splash(at, w, pr.damage, pr.layer);
        break;
      }
      case 'enemy': {
        if (pr.shot === 'shell') {
          this.shellBlast(pr, at);
          break;
        }
        this.effects.sparks(at, pr.shot === 'homing' ? 0xd07bff : 0xffaa55, pr.shot === 'homing' ? 8 : 4);
        if (pr.shot === 'homing') this.effects.explosion(at, 0.8, 0xd07bff);
        if (pr.hit === 'robot') this.damageRobot(pr.damage);
        else if (pr.hit === 'ally') this.damageAlly(pr.damage);
        else if (pr.hit === 'base') this.damageBase(pr.damage);
        break;
      }
    }
  }

  // ─── 조회 도우미 ───────────────────────────────────────

  private hitPoint(e: Enemy): THREE.Vector3 {
    return new THREE.Vector3(e.pos.x, e.groundY + e.model.hitHeight, e.pos.z);
  }

  private distXZ(a: THREE.Vector3, b: { x: number; z: number }): number {
    return Math.hypot(a.x - b.x, a.z - b.z);
  }

  /** 로봇에서 적 표면까지의 수평 거리 */
  private distanceTo(p: THREE.Vector3, e: Enemy): number {
    return Math.hypot(e.pos.x - p.x, e.pos.z - p.z) - e.def.radius;
  }

  private nearestEnemy(p: THREE.Vector3, visibleOnly: boolean): Enemy | null {
    let best: Enemy | null = null;
    let bestD = Infinity;
    for (const e of this.enemies) {
      if (!e.alive || (visibleOnly && !e.visible)) continue;
      const d = this.distanceTo(p, e);
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    return best;
  }

  /** 무기가 노릴 수 있는 보이는 적을 조준 칩 우선순위대로 max개 고른다 (동률이면 가까운 순). */
  private enemiesInRange(p: THREE.Vector3, w: WeaponDef, max: number): Enemy[] {
    const list: { e: Enemy; d: number; key: number }[] = [];
    const minRange = w.minRange ?? 0;
    for (const e of this.enemies) {
      if (!e.alive || !e.visible || !layerMatches(w.targets, e)) continue;
      if (this.dash && e !== this.dash.target) continue;
      if (!w.omni && !this.inFireArc(e)) continue;
      const d = this.distanceTo(p, e);
      if (d <= this.rangeOf(w) && d >= minRange) list.push({ e, d, key: this.priorityKey(e) });
    }
    list.sort((a, b) => a.key - b.key || a.d - b.d);
    return list.slice(0, max).map((x) => x.e);
  }

  /** 작을수록 먼저 조준한다. 구조물은 움직이는 적보다 뒤로 미룬다 */
  private priorityKey(e: Enemy): number {
    const structure = e.def.structure ? 1e6 : 0;
    switch (this.targetChip) {
      case 'strongest':
        return structure - (e.hp + e.shield);
      case 'weakest':
        return structure + e.hp + e.shield;
      case 'shielded':
        return structure + (e.shield > 0 ? 0 : 1);
      default:
        return structure;
    }
  }
}
