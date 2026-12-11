export type DamageType = 'kinetic' | 'explosive' | 'energy' | 'thermal';
export type SlotType = 'arm' | 'shoulder' | 'core';
export type SlotId = 'armL' | 'armR' | 'shoulder' | 'shoulder2' | 'core';
export type TargetChip = 'nearest' | 'strongest' | 'weakest' | 'shielded';
export type FireMode = 'bullet' | 'missile' | 'rail' | 'beam' | 'mortar' | 'flame' | 'flak' | 'gauss' | 'emp';
/** 무기가 조준할 수 있는 대상: 지상 / 공중 / 둘 다 */
export type TargetLayer = 'both' | 'ground' | 'air';

export interface WeaponDef {
  /** 구매 전에 필요한 연구 id */
  research?: string;
  targets: TargetLayer;
  /** 전방위 무기: 로봇이 바라보는 방향과 상관없이 쏜다 (기본은 전방 120°만) */
  omni?: boolean;
  /** 일제 사격: burst 발을 모두 조준한 한 적에게 쏜다 (로켓 런처). 없으면 미사일은 서로 다른 적에게 한 발씩 */
  salvo?: boolean;
  /** 이보다 가까운 적은 조준하지 못한다 (박격포) */
  minRange?: number;
  /** 부채꼴 공격 각도(도). 화염방사기 */
  coneAngle?: number;
  /** 명중 시 화상: 장갑·실드를 무시하는 지속 피해이며, 타는 동안 적의 체력 재생이 멈춘다 */
  burn?: { dps: number; duration: number };
  /** 일직선 관통: 사거리 끝까지 선 위의 적을 모두 맞힌다. 뒤로 갈수록 피해가 falloff만큼 줄어든다 (가우스 캐논) */
  lineShot?: { width: number; falloff: number };
  /** 기절(초): 이동·공격·실드 재생이 멈춘다. 보스는 절반만 걸린다 (EMP) */
  stun?: number;
  id: string;
  name: string;
  desc: string;
  slot: SlotType;
  damageType: DamageType;
  fireMode: FireMode;
  damage: number;
  /** 초당 발사(트리거) 횟수 */
  fireRate: number;
  /** 한 번 발사할 때 나가는 탄 수 (미사일 포드 등) */
  burst: number;
  range: number;
  /** 장갑 관통률 0~1 */
  pierce: number;
  aoeRadius: number;
  projectileSpeed: number;
  power: number;
  cost: number;
  tags: string[];
  color: number;
}

export interface EnemyDef {
  id: string;
  name: string;
  desc: string;
  model: 'drone' | 'tank' | 'shielder' | 'flyer' | 'bomber' | 'regen' | 'boss' | 'juggernaut' | 'turret' | 'hq';
  /** 움직이지 않는 구조물 (포탑·적 사령부). 밀리지 않고 로봇과 적을 막는다 */
  structure?: boolean;
  /** 강화형 (금색 테두리 장식) */
  elite?: boolean;
  /** 공중 유닛: 지상 전용 무기로는 맞힐 수 없다 */
  flying?: boolean;
  /** 초당 체력 재생 (화상 중에는 멈춘다) */
  hpRegen?: number;
  /** 로봇에 닿으면 자폭한다 */
  explode?: { damage: number; radius: number };
  /** 일정 간격으로 부하를 불러낸다 */
  summon?: { enemy: string; count: number; interval: number };
  /** 원거리 탄의 성격 (기본 aimed). 수치는 enemies.ts의 ENEMY_SHOTS */
  shot?: ShotType;
  /** shell 탄의 폭발 반경 */
  shotRadius?: number;
  boss?: boolean;
  hp: number;
  armor: number;
  shield: number;
  shieldRegen: number;
  speed: number;
  radius: number;
  attackDamage: number;
  attackRange: number;
  attackCooldown: number;
  ranged: boolean;
  tags: string[];
  color: number;
}

/** 지도 위 위치. -1~1로 정규화한 값이며 지도 크기를 곱해 실제 좌표가 된다 (x: 서→동, z: 북→남) */
export type MapPoint = [number, number];

export interface WaveDef {
  enemy: string;
  count: number;
  /** 전투 시작 후 첫 스폰 시각(초) */
  start: number;
  /** 스폰 간격(초) */
  interval: number;
  /** 등장 방향이 흩어지는 폭(라디안). 기본 1.2. 작으면 한 줄로 늘어서 온다 */
  spread?: number;
  /**
   * 등장 위치.
   * - 섬멸·정보 탈취·기지 파괴: 생략하면 로봇 주변(시야 바깥)의 무작위 방향
   * - 아군 기지 방어: 생략하면 지도 가장자리의 무작위 방향
   */
  from?: MapPoint;
}

/** 지도에 미리 배치된 적 무리. 로봇을 발견하기 전까지는 제자리를 지킨다 */
export interface GroupDef {
  enemy: string;
  count: number;
  /** 배치 위치. 'site'면 작전 목표(적 기지·전초기지) 주변 */
  at: MapPoint | 'site';
  /** 흩어지는 반경. 기본 4 */
  spread?: number;
}

export type MapTheme = 'grass' | 'dry' | 'swamp' | 'desert' | 'snow' | 'ash';

export interface MapDef {
  /** 지도 절반 크기 (가로·세로 = size × 2) */
  size: number;
  theme: MapTheme;
  trees: number;
  rocks: number;
  bushes: number;
  hills: number;
  /** 수리 키트·보급 상자 수 */
  pickups: number;
  /** 로봇 출발 지점 (기본 남쪽 [0, 0.85]) */
  start?: MapPoint;
}

export type MissionType = 'annihilate' | 'destroy' | 'retrieve' | 'defend';

export interface MissionDef {
  type: MissionType;
  /** destroy·retrieve: 목표(적 기지·전초기지) 후보 위치. 전투마다 하나를 무작위로 고른다 */
  sites?: MapPoint[];
  /** destroy: 적 사령부 체력 (hpScale 적용) */
  hqHp?: number;
  /** destroy·retrieve: 목표 주변 방어 포탑 수 */
  turrets?: number;
  /** retrieve: 조사할 단말 수 (그중 하나에 목표물이 있다) */
  terminals?: number;
  /** retrieve: 찾아야 할 목표물 이름 */
  item?: string;
  /** defend: 아군 기지 체력과 위치 (기본: 출발 지점 바로 북쪽) */
  baseHp?: number;
  base?: MapPoint;
  /** destroy·retrieve: 경보가 울리면 목표에서 interval초마다 count기씩 증원 (최대 max회) */
  reinforce?: { enemy: string; count: number; interval: number; max: number };
}

export interface StageDef {
  id: number;
  name: string;
  briefing: string;
  hint: string;
  reward: number;
  map: MapDef;
  mission: MissionDef;
  /** 시간에 맞춰 나타나는 적 */
  waves: WaveDef[];
  /** 지도에 미리 배치된 적 */
  groups?: GroupDef[];
  /** 적 체력·실드 배율 (후반 난이도 조절). 기본 1 */
  hpScale?: number;
}

export interface SlotDef {
  id: SlotId;
  type: SlotType;
  label: string;
  /** 이 슬롯을 여는 연구 id */
  research?: string;
}

export interface ModuleDef {
  id: string;
  name: string;
  desc: string;
  power: number;
  cost: number;
  /** 구매 전에 필요한 연구 id */
  research: string | null;
  color: number;
  powerBonus?: number;
  shield?: number;
  shieldRegen?: number;
  repair?: number;
  /** 제트팩 돌진 (제트팩) */
  jet?: JetDef;
}

/** 제트팩: 떨어진 지상 적 하나에게 날아올라 바로 앞에 착지하며 들이받는다 */
export interface JetDef {
  /** 이 거리(적 표면까지) 안의 적에게만 돌진한다 */
  range: number;
  /** 이보다 가까운 적에게는 돌진하지 않는다 */
  minRange: number;
  /** 돌진 사이 대기 시간(초) */
  cooldown: number;
  /** 날아가는 시간(초) */
  duration: number;
  /** 최고 높이 */
  height: number;
  /** 착지 충돌 피해 (돌진한 적 하나에게만) */
  damage: number;
  pierce: number;
  /** 착지 충격으로 그 적을 기절시키는 시간(초). 보스는 절반 */
  stun: number;
}

export interface ResearchDef {
  id: string;
  branch: string;
  name: string;
  desc: string;
  cost: number;
  requires: string | null;
}

export interface ChipOption<T extends string> {
  id: T;
  name: string;
  desc: string;
  research: string | null;
}

export type Loadout = Record<SlotId, string | null>;

export interface SaveData {
  credits: number;
  /** 연구 포인트 */
  rp: number;
  /** 보유 무기 id */
  owned: string[];
  /** 보유 코어 모듈 id */
  modules: string[];
  /** 무기 id → 강화 레벨 (1~5) */
  weaponLevels: Record<string, number>;
  /** 완료한 연구 id */
  research: string[];
  loadout: Loadout;
  chips: { target: TargetChip };
  /** 스테이지 id → 최고 별점 */
  stars: Record<number, number>;
  settings: Settings;
  /** 로봇 기체 id (src/data/robot.ts ROBOT_TYPES: fx132·x140·tp34). 예전 디자인 id면 기본 로봇 */
  robotSkin: string;
}

export interface Settings {
  muted: boolean;
  /** 0~1 */
  sfx: number;
  /** 0~1 */
  music: number;
  damageNumbers: boolean;
  /** 효과음 샘플 사용 (끄면 합성음) */
  sfxSamples: boolean;
  /** 상체만 조준 방향으로 돌리고 다리는 이동 방향을 향함 (연출 전용, 끄면 몸 전체가 회전) */
  torsoAim: boolean;
}

/** 강화·연구·모듈을 모두 반영한 로봇 전투 스탯 */
/**
 * 적 탄의 성격.
 * aimed: 쏘는 순간의 위치로 곧게 / lead: 이동을 예측한 위치로 곧게 /
 * shell: 예측 위치에 포물선으로 떨어져 폭발 / homing: 천천히 방향을 트는 유도탄
 */
export type ShotType = 'aimed' | 'lead' | 'shell' | 'homing';

/** 로봇 부위: 몸통(머리 포함)·왼팔·오른팔·왼다리·오른다리 */
export type PartId = 'torso' | 'armL' | 'armR' | 'legL' | 'legR';

/** 격납고에서 고르는 로봇 기체 (src/data/robot.ts ROBOT_TYPES) */
export interface RobotTypeDef {
  id: string;
  name: string;
  /** 한 단어 성격 (격납고 표시) */
  role: string;
  desc: string;
  /** 클래식 디자인 변형: 기본 / 머리 칼날 뿔 / 머리 없이 몸통 조종석 */
  look: 'classic' | 'horn' | 'cockpit';
  size: number;
  damage: number;
  /** 받는 피해 감소율 (0.1이면 10% 덜 받음, -0.05면 5% 더 받음) */
  defense: number;
  speed: number;
  /** Space 길게: 비행 (초) */
  flight?: { duration: number; cooldown: number };
}

export interface RobotStats {
  /** 기체 id (ROBOT_TYPES) */
  type: string;
  /** 크기 배율 (모델·충돌 반경) */
  size: number;
  /** 무기 피해 배율 (buildBattleSetup에서 무기에 이미 반영됨) */
  damage: number;
  /** 받는 피해 배율 (1 - 방어력) */
  damageTaken: number;
  flight: { duration: number; cooldown: number } | null;
  /** 몸통 최대 체력 (몸통이 부서지면 패배) */
  maxHp: number;
  /** 팔·다리 각각의 최대 체력 */
  limbHp: number;
  powerCapacity: number;
  speed: number;
  shield: number;
  shieldRegen: number;
  repair: number;
  jet: JetDef | null;
}

/** 전투 시작에 필요한 모든 것 (저장 데이터에서 계산) */
export interface BattleSetup {
  loadout: Loadout;
  /** 슬롯별로 강화·연구가 반영된 무기 */
  weapons: Partial<Record<SlotId, WeaponDef>>;
  robot: RobotStats;
  chips: { target: TargetChip };
}

export interface ChapterDef {
  id: number;
  name: string;
  /** 이 챕터에 속한 스테이지 id 범위 (포함) */
  from: number;
  to: number;
}

export interface BattleResult {
  victory: boolean;
  /** 별점 기준 체력 비율 (방어 작전은 아군 기지 체력) */
  hpRatio: number;
  stars: number;
  time: number;
  kills: number;
  /** 지도 탐사율 0~1 */
  explored: number;
  /** 보급 상자에서 얻은 크레딧 */
  salvage: number;
  /** 실패 사유 (패배 시) */
  reason?: string;
}
