import type { PartId, RobotTypeDef, SlotDef } from '../game/types';

export const ROBOT = {
  /** 몸통(머리 포함) 체력. 0이 되면 패배 */
  maxHp: 400,
  /** 팔·다리 각각의 체력 */
  limbHp: 100,
  powerCapacity: 10,
  /** 넓은 지도를 직접 몰고 다니므로 1편(3.5)보다 빠르다 */
  speed: 5.5,
  radius: 0.9,
  /** 조준 방향 회전 속도 (도/초) */
  turnSpeed: 120,
  /** 전방위가 아닌 무기가 쏠 수 있는 정면 각도 (도, 좌우 절반씩) */
  fireArc: 120,
  /** 시야 반경: 이 안의 지형이 밝혀지고 적이 보인다 (고지대에서 +HIGH_GROUND_VISION) */
  vision: 24,
};

export const SLOTS: SlotDef[] = [
  { id: 'armL', type: 'arm', label: '왼팔' },
  { id: 'armR', type: 'arm', label: '오른팔' },
  { id: 'shoulder', type: 'shoulder', label: '어깨' },
  { id: 'shoulder2', type: 'shoulder', label: '어깨 2', research: 'hardpoint' },
  { id: 'core', type: 'core', label: '코어' },
];

/** 부위 이름과 피격 확률 가중치 (부서진 부위는 빼고 나머지 비율로 고른다) */
export const PARTS: { id: PartId; label: string; hitWeight: number }[] = [
  { id: 'torso', label: '몸통', hitWeight: 40 },
  { id: 'armL', label: '왼팔', hitWeight: 15 },
  { id: 'armR', label: '오른팔', hitWeight: 15 },
  { id: 'legL', label: '왼다리', hitWeight: 15 },
  { id: 'legR', label: '오른다리', hitWeight: 15 },
];

/** 다리가 부서진 수에 따른 이동 속도 배율 (하나: -50%, 둘: 이동 불가) */
export const LEG_SPEED = [1, 0.5, 0];

/** 비행 높이: 비행 유닛이 다니는 높이 (engine/assets.ts FLY_ALTITUDE와 같게) */
export const ROBOT_FLY_HEIGHT = 4.5;

/**
 * 격납고 「로봇」에서 고르는 기체 3종. 모두 클래식 로봇 디자인을 바탕으로 한다.
 * 배율은 기본(FX-132) 대비: size 크기·충돌 반경, damage 무기 피해, defense 받는 피해 감소(+면 덜 받음), speed 이동 속도.
 */
export const ROBOT_TYPES: RobotTypeDef[] = [
  {
    id: 'fx132',
    name: 'FX-132',
    role: '기본형',
    desc: '균형 잡힌 오리지널 로봇. 특별한 장단점이 없다.',
    look: 'classic',
    size: 1,
    damage: 1,
    defense: 0,
    speed: 1,
  },
  {
    id: 'x140',
    name: 'X-140',
    role: '중장갑',
    desc: '머리에 칼날 뿔을 단 대형 기체. 크기·공격력·방어력 +10%, 이동 속도 -10%.',
    look: 'horn',
    size: 1.1,
    damage: 1.1,
    defense: 0.1,
    speed: 0.9,
  },
  {
    id: 'tp34',
    name: 'TP-34',
    role: '비행',
    desc: '머리 대신 몸통에 조종석 유리창이 있는 유인 기체. 크기·공격력·방어력 -5%, 이동 속도 +5%. Space를 길게 누르면 최대 5초 동안 비행 유닛 높이로 날아오르고(재사용 5초), 나는 동안에는 지상 전용 무기로도 공중 유닛을 공격한다.',
    look: 'cockpit',
    size: 0.95,
    damage: 0.95,
    defense: -0.05,
    speed: 1.05,
    flight: { duration: 5, cooldown: 5 },
  },
];

export const ROBOT_TYPE_MAP: Record<string, RobotTypeDef> = Object.fromEntries(ROBOT_TYPES.map((t) => [t.id, t]));
export const DEFAULT_ROBOT_TYPE = 'fx132';

/** 저장된 id가 없거나 예전 디자인 id(rae 등)면 기본 로봇 */
export function robotType(id: string | undefined): RobotTypeDef {
  return (id && ROBOT_TYPE_MAP[id]) || ROBOT_TYPE_MAP[DEFAULT_ROBOT_TYPE];
}
