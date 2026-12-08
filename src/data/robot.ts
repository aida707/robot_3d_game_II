import type { PartId, SlotDef } from '../game/types';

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
