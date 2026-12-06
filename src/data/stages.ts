import type { ChapterDef, MapDef, MapTheme, StageDef } from '../game/types';

// MECH TACTICS 2 스테이지.
// 지도 좌표는 -1~1로 정규화한다 (x: 서→동, z: 북→남). 로봇은 기본적으로 남쪽 [0, 0.85]에서 출발한다.
// 미션 종류: annihilate(섬멸) / destroy(적 기지 파괴) / retrieve(정보 탈취) / defend(아군 기지 방어)
// 적 구성과 상성 퍼즐은 1편과 같은 흐름을 따른다 (GAME_DESIGN.md 8절).

export const CHAPTERS: ChapterDef[] = [
  { id: 1, name: '첫 교전', from: 1, to: 5 },
  { id: 2, name: '전선 확대', from: 6, to: 10 },
  { id: 3, name: '재생 실험체', from: 11, to: 15 },
  { id: 4, name: '최종 작전', from: 16, to: 20 },
  { id: 5, name: '철갑 사단', from: 21, to: 25 },
  { id: 6, name: '최후의 방어선', from: 26, to: 30 },
];

/** 지형 밀도 기본값 (지도 크기에 비례해 늘린다) */
function map(size: number, theme: MapTheme, extra: Partial<MapDef> = {}): MapDef {
  const area = (size / 60) ** 2;
  return {
    size,
    theme,
    trees: Math.round(150 * area),
    rocks: Math.round(45 * area),
    bushes: Math.round(70 * area),
    hills: Math.round(9 * area),
    pickups: Math.round(5 * area),
    ...extra,
  };
}

export const STAGES: StageDef[] = [
  // ─── 1장: 첫 교전 ──────────────────────────────────────
  {
    id: 1,
    name: '첫 출격',
    briefing: '정찰 드론 무리가 기지 외곽 숲에 접근 중이다. 새로 지급된 조종 장치로 기체를 몰아 요격하라.',
    hint: 'WASD(또는 방향키)로 이동하고, 공격은 자동이다. 사거리 안에 적이 들어오도록 움직여라. 드론은 기본 기관포로 충분하다.',
    reward: 400,
    map: map(45, 'grass', { pickups: 3 }),
    mission: { type: 'annihilate' },
    waves: [
      { enemy: 'drone', count: 12, start: 2, interval: 1 },
      { enemy: 'drone', count: 8, start: 16, interval: 0.6 },
    ],
  },
  {
    id: 2,
    name: '벌떼',
    briefing: '대규모 드론 군집이 아군 보급 기지를 향해 세 방향에서 몰려온다. 기지가 무너지기 전에 막아라.',
    hint: '드론은 아군 기지를 노리다가 로봇이 가까이 오면 로봇에게 달려든다. 한 번에 여러 적을 치는 광역 무기(미사일 포드)가 필요하다. 기지 근처에서는 기체가 수리된다.',
    reward: 600,
    map: map(50, 'grass'),
    mission: { type: 'defend', baseHp: 1500 },
    waves: [
      { enemy: 'drone', count: 24, start: 4, interval: 0.08, from: [-1, -0.6] },
      { enemy: 'drone', count: 24, start: 5, interval: 0.08, from: [1, -0.6] },
      { enemy: 'drone', count: 24, start: 22, interval: 0.08, from: [0, -1] },
    ],
  },
  {
    id: 3,
    name: '강철 벽',
    briefing: '숲 너머에 적 전초기지가 세워졌다. 중장갑 탱크가 지키고 있다. 기지를 찾아 사령부를 파괴하라.',
    hint: '가 본 적 없는 곳은 보이지 않는다. 미니맵의 붉은 점선 원이 적 기지 추정 위치다. 사령부와 탱크는 장갑 8~12: 약한 실탄은 튕겨 나간다. 레일건이 답이다.',
    reward: 800,
    map: map(55, 'grass'),
    mission: { type: 'destroy', sites: [[0.55, -0.6], [-0.55, -0.6]], hqHp: 1400, turrets: 1 },
    waves: [],
    groups: [
      { enemy: 'tank', count: 2, at: 'site', spread: 7 },
      { enemy: 'tank', count: 1, at: [0, -0.1] },
    ],
  },
  {
    id: 4,
    name: '빛의 장막',
    briefing: '적 통신 전초기지에 아군 침투 경로가 담긴 암호 키가 있다. 단말을 조사해 키를 회수하고 출발 지점으로 귀환하라.',
    hint: '단말 옆에 머물러 조사한다(3초). 조사를 시작하면 경보가 울린다. 실드 유닛은 에너지 무기(레이저)에 약하다. 수풀 안에서는 적에게 잘 들키지 않는다.',
    reward: 900,
    map: map(55, 'grass'),
    mission: {
      type: 'retrieve',
      sites: [[0, -0.65], [-0.6, -0.4], [0.6, -0.4]],
      terminals: 2,
      item: '암호 키',
      turrets: 0,
      reinforce: { enemy: 'drone', count: 5, interval: 12, max: 3 },
    },
    waves: [],
    groups: [
      { enemy: 'shielder', count: 4, at: 'site', spread: 7 },
      { enemy: 'shielder', count: 2, at: [0, 0.05] },
    ],
  },
  {
    id: 5,
    name: '혼성 부대',
    briefing: '적 주력 부대가 숲 곳곳에 진을 쳤다. 지역의 적을 모두 소탕하라.',
    hint: '지도 곳곳에 드론·실드 유닛·탱크가 숨어 있다. 시간이 지나면 남은 적의 위치가 미니맵에 잠깐 표시된다. 전력 한계를 연구·코어 모듈로 넓혀라.',
    reward: 1200,
    map: map(60, 'grass'),
    mission: { type: 'annihilate' },
    waves: [{ enemy: 'drone', count: 10, start: 20, interval: 0.2 }],
    groups: [
      { enemy: 'drone', count: 10, at: [-0.5, 0.1] },
      { enemy: 'shielder', count: 3, at: [0.5, -0.2] },
      { enemy: 'tank', count: 1, at: [-0.3, -0.6] },
      { enemy: 'tank', count: 1, at: [0.4, -0.75] },
    ],
  },

  // ─── 2장: 전선 확대 (비행·자폭 등장, 첫 보스) ───────────────
  {
    id: 6,
    name: '하늘의 위협',
    briefing: '적 비행 편대가 지상 부대와 함께 아군 레이더 기지를 노린다. 레이더를 지켜라.',
    hint: '레일건은 비행체를 조준하지 못한다. 공중도 쏠 수 있는 무기(기관포·레이저·미사일)나 대공 전용 플랙 포를 준비하라.',
    reward: 1000,
    map: map(55, 'dry'),
    mission: { type: 'defend', baseHp: 1800 },
    waves: [
      { enemy: 'drone', count: 10, start: 4, interval: 0.3, from: [-1, -0.3] },
      { enemy: 'flyer', count: 7, start: 12, interval: 0.8, from: [1, -0.8] },
      { enemy: 'flyer', count: 7, start: 30, interval: 0.8, from: [-0.6, -1] },
    ],
  },
  {
    id: 7,
    name: '폭주 로버',
    briefing: '자폭 로버 무리가 기체를 노리고 달려든다. 닿기 전에 처치하라.',
    hint: '자폭 로버는 기체보다 빠르다. 직접 뒷걸음질하며 거리를 벌리고(「카이팅」 칩: 적에게서 멀어질 때 속도 +25%), 멀리서 빠르게 처치하라. 바위와 나무를 방패로 써라.',
    reward: 1100,
    map: map(55, 'dry'),
    mission: { type: 'annihilate' },
    waves: [
      { enemy: 'bomber', count: 6, start: 3, interval: 0.7 },
      { enemy: 'bomber', count: 5, start: 18, interval: 0.7 },
      { enemy: 'bomber', count: 5, start: 32, interval: 0.5 },
    ],
  },
  {
    id: 8,
    name: '공중 엄호',
    briefing: '적 비행장이 발견됐다. 탱크와 비행 전투기가 엄호하는 사령부를 파괴하라.',
    hint: '기지에 가까이 가면 비행 전투기가 출격한다. 관통 무기와 대공 무기를 전력 안에서 나눠 챙겨라.',
    reward: 1200,
    map: map(60, 'dry'),
    mission: {
      type: 'destroy',
      sites: [[0.6, -0.65], [-0.6, -0.65], [0, -0.75]],
      hqHp: 1600,
      turrets: 2,
      reinforce: { enemy: 'flyer', count: 4, interval: 14, max: 3 },
    },
    waves: [],
    groups: [
      { enemy: 'tank', count: 2, at: 'site', spread: 7 },
      { enemy: 'flyer', count: 2, at: [0, -0.15] },
    ],
  },
  {
    id: 9,
    name: '자폭 돌격대',
    briefing: '추락한 아군 정찰기의 블랙박스가 적 점령지에 있다. 블랙박스를 찾아 귀환하라.',
    hint: '조사를 시작하면 자폭 로버 부대가 몰려온다. 실드 유닛은 에너지, 자폭 로버는 광역 무기로. 귀환할 때는 뒤를 조심하라.',
    reward: 1300,
    map: map(60, 'dry'),
    mission: {
      type: 'retrieve',
      sites: [[-0.55, -0.6], [0.55, -0.6]],
      terminals: 3,
      item: '블랙박스',
      turrets: 1,
      reinforce: { enemy: 'bomber', count: 4, interval: 9, max: 3 },
    },
    waves: [],
    groups: [{ enemy: 'shielder', count: 3, at: 'site', spread: 7 }],
  },
  {
    id: 10,
    name: '[보스] 디스크 워커',
    briefing: '거대 보행 병기 「디스크 워커」가 협곡 어딘가에 숨어 드론을 생산하고 있다. 찾아내 격파하라.',
    hint: '보스는 장갑과 실드를 모두 가졌고 12초마다 드론을 부른다. 관통 + 에너지/대공 + 광역을 조합하라. 비행 호위대도 섬멸 대상이다.',
    reward: 1800,
    map: map(60, 'dry'),
    mission: { type: 'annihilate' },
    waves: [],
    groups: [
      { enemy: 'boss', count: 1, at: [0.1, -0.6] },
      { enemy: 'flyer', count: 3, at: [0.1, -0.5] },
      { enemy: 'flyer', count: 3, at: [-0.5, -0.1] },
    ],
  },

  // ─── 3장: 재생 실험체 (재생형 등장) ──────────────────────
  {
    id: 11,
    name: '끈질긴 것들',
    briefing: '늪지대에 재생 로버 실험 부대가 흩어져 있다. 모두 찾아 처치하라.',
    hint: '수리 로버는 초당 체력을 재생한다. 화염방사기의 화상은 재생을 멈추고, 레일건은 한 번에 큰 피해를 준다.',
    reward: 1300,
    map: map(60, 'swamp'),
    hpScale: 1.1,
    mission: { type: 'annihilate' },
    waves: [],
    groups: [
      { enemy: 'regen', count: 2, at: [-0.6, 0.0] },
      { enemy: 'regen', count: 2, at: [0.6, -0.3] },
      { enemy: 'regen', count: 2, at: [-0.1, -0.75] },
    ],
  },
  {
    id: 12,
    name: '불사의 행렬',
    briefing: '탱크와 수리 로버가 늪을 건너 아군 야전 병원으로 진격한다. 병원을 지켜라.',
    hint: '수리 로버가 탱크 뒤를 따른다. 화염으로 재생을 막고 관통 무기로 탱크를 잡아라. 박격포는 느린 적 무리에 강하다.',
    reward: 1400,
    map: map(55, 'swamp'),
    hpScale: 1.1,
    mission: { type: 'defend', baseHp: 2200 },
    waves: [
      { enemy: 'tank', count: 2, start: 4, interval: 3, from: [0.3, -1] },
      { enemy: 'regen', count: 3, start: 6, interval: 2, from: [0.3, -1] },
    ],
  },
  {
    id: 13,
    name: '혼돈의 하늘',
    briefing: '적 방공 기지에 새 비행 편대의 작전 계획서가 보관돼 있다. 계획서를 탈취하라.',
    hint: '실드 유닛이 기지를 지키고, 경보가 울리면 비행 전투기가 쏟아진다. 대공 + 에너지 무기.',
    reward: 1500,
    map: map(60, 'swamp'),
    hpScale: 1.5,
    mission: {
      type: 'retrieve',
      sites: [[0.6, -0.55], [-0.6, -0.55], [0, -0.7]],
      terminals: 3,
      item: '작전 계획서',
      turrets: 1,
      reinforce: { enemy: 'flyer', count: 5, interval: 10, max: 3 },
    },
    waves: [{ enemy: 'flyer', count: 3, start: 25, interval: 1 }],
    groups: [{ enemy: 'shielder', count: 4, at: 'site', spread: 7 }],
  },
  {
    id: 14,
    name: '포위망',
    briefing: '늪 한가운데서 포위당했다. 사방에서 드론과 자폭 로버가 몰려온다. 모두 처치하고 살아남아라.',
    hint: '광역 무기와 재생 대책을 함께 챙겨라. 멈춰 서면 포위된다. 계속 움직여라.',
    reward: 1600,
    map: map(55, 'swamp', { start: [0, 0] }),
    hpScale: 1.25,
    mission: { type: 'annihilate' },
    waves: [
      { enemy: 'drone', count: 20, start: 3, interval: 0.1 },
      { enemy: 'bomber', count: 5, start: 10, interval: 0.6 },
      { enemy: 'regen', count: 3, start: 16, interval: 1.5 },
      { enemy: 'drone', count: 20, start: 26, interval: 0.1 },
      { enemy: 'bomber', count: 5, start: 32, interval: 0.6 },
    ],
  },
  {
    id: 15,
    name: '[보스] 불멸의 워커',
    briefing: '재생 실험의 중심, 적 연구 기지를 파괴하라. 개조된 디스크 워커가 기지를 지킨다.',
    hint: '사령부만 부수면 승리다. 보스를 상대할지, 피해서 사령부를 노릴지는 당신의 판단이다. 수리 로버의 재생은 화염으로 막아라.',
    reward: 2200,
    map: map(60, 'swamp'),
    hpScale: 1.2,
    mission: {
      type: 'destroy',
      sites: [[0, -0.7], [0.6, -0.6], [-0.6, -0.6]],
      hqHp: 2400,
      turrets: 2,
      reinforce: { enemy: 'regen', count: 1, interval: 16, max: 3 },
    },
    waves: [],
    groups: [
      { enemy: 'boss', count: 1, at: 'site', spread: 6 },
      { enemy: 'regen', count: 2, at: 'site', spread: 8 },
    ],
  },

  // ─── 4장: 최종 작전 (사막, 복합 편성) ────────────────────
  {
    id: 16,
    name: '철벽',
    briefing: '사막의 적 요새는 탱크와 실드 유닛, 포탑으로 겹겹이 둘러싸여 있다. 요새 사령부를 파괴하라.',
    hint: '관통 + 에너지. 포탑은 움직이지 않으니 바위 뒤에서 하나씩 끌어내라.',
    reward: 1600,
    map: map(65, 'desert'),
    hpScale: 1.2,
    mission: {
      type: 'destroy',
      sites: [[0.55, -0.65], [-0.55, -0.65]],
      hqHp: 2600,
      turrets: 3,
      reinforce: { enemy: 'shielder', count: 2, interval: 15, max: 3 },
    },
    waves: [],
    groups: [
      { enemy: 'tank', count: 3, at: 'site', spread: 8 },
      { enemy: 'shielder', count: 3, at: 'site', spread: 8 },
      { enemy: 'tank', count: 1, at: [0, -0.1] },
    ],
  },
  {
    id: 17,
    name: '폭풍',
    briefing: '모래 폭풍을 뚫고 비행 편대와 자폭 로버가 아군 정유 시설로 돌격한다. 시설을 지켜라.',
    hint: '대공 + 원거리 광역. 지상 전용 무기만으로는 비행체를 막을 수 없다.',
    reward: 1700,
    map: map(60, 'desert'),
    hpScale: 1.35,
    mission: { type: 'defend', baseHp: 2400 },
    waves: [
      { enemy: 'flyer', count: 8, start: 4, interval: 0.6, from: [-1, -0.7] },
      { enemy: 'bomber', count: 8, start: 10, interval: 0.5, from: [1, -0.3] },
      { enemy: 'flyer', count: 8, start: 26, interval: 0.6, from: [0.6, -1] },
      { enemy: 'bomber', count: 8, start: 34, interval: 0.5, from: [-1, -0.2] },
      { enemy: 'flyer', count: 8, start: 48, interval: 0.6, from: [0, -1] },
    ],
  },
  {
    id: 18,
    name: '진흙탕',
    briefing: '적 보급 거점에 다음 공세의 보급 일정표가 있다. 일정표를 손에 넣고 빠져나와라.',
    hint: '거점은 수리 로버가 지키고, 경보가 울리면 드론 떼가 몰려온다. 광역 + 재생 대책.',
    reward: 1800,
    map: map(65, 'desert'),
    hpScale: 1.25,
    mission: {
      type: 'retrieve',
      sites: [[-0.6, -0.6], [0.6, -0.6], [0, -0.75]],
      terminals: 3,
      item: '보급 일정표',
      turrets: 2,
      reinforce: { enemy: 'drone', count: 12, interval: 8, max: 4 },
    },
    waves: [],
    groups: [
      { enemy: 'regen', count: 4, at: 'site', spread: 8 },
      { enemy: 'regen', count: 2, at: [0, -0.15] },
    ],
  },
  {
    id: 19,
    name: '전면전',
    briefing: '사막 전역에 적 전 병종이 흩어져 있다. 이 지역을 완전히 소탕하라.',
    hint: '모든 상성이 필요하다. 두 번째 어깨 슬롯과 코어까지 총동원하라. 보급 상자를 찾아 체력을 보충하라.',
    reward: 1900,
    map: map(70, 'desert'),
    hpScale: 1.05,
    mission: { type: 'annihilate' },
    waves: [{ enemy: 'bomber', count: 4, start: 30, interval: 0.5 }],
    groups: [
      { enemy: 'drone', count: 10, at: [-0.6, 0.1] },
      { enemy: 'tank', count: 2, at: [0.6, 0.0] },
      { enemy: 'shielder', count: 3, at: [-0.3, -0.4] },
      { enemy: 'flyer', count: 6, at: [0.4, -0.5] },
      { enemy: 'regen', count: 3, at: [-0.6, -0.75] },
      { enemy: 'bomber', count: 4, at: [0.7, -0.8] },
      { enemy: 'drone', count: 4, at: [0, -0.8] },
    ],
  },
  {
    id: 20,
    name: '[보스] 쌍둥이 워커',
    briefing: '디스크 워커 두 기가 비행 편대를 거느리고 아군 사령부로 진격한다. 사령부를 사수하라.',
    hint: '두 번째 보스는 늦게 도착한다. 첫 보스를 빨리 쓰러뜨려라. 「강한 적 우선」 조준 칩이 유용하다.',
    reward: 2600,
    map: map(60, 'desert'),
    hpScale: 1.15,
    mission: { type: 'defend', baseHp: 3200 },
    waves: [
      { enemy: 'boss', count: 1, start: 3, interval: 1, from: [-0.5, -1] },
      { enemy: 'flyer', count: 8, start: 8, interval: 0.6, from: [1, -0.6] },
      { enemy: 'boss', count: 1, start: 40, interval: 1, from: [0.5, -1] },
      { enemy: 'flyer', count: 8, start: 44, interval: 0.6, from: [-1, -0.6] },
    ],
  },

  // ─── 5장: 철갑 사단 (설원, 초중전차 등장) ─────────────────
  {
    id: 21,
    name: '철의 거인',
    briefing: '설원의 적 전차 기지. 초중전차가 사령부를 지킨다. 기지를 파괴하라.',
    hint: '초중전차는 장갑 20. 가우스 캐논(관통 100%)이 아니면 거의 통하지 않는다. 사령부만 노리는 기습도 방법이다.',
    reward: 1900,
    map: map(65, 'snow'),
    hpScale: 1.6,
    mission: { type: 'destroy', sites: [[0.55, -0.6], [-0.55, -0.6], [0, -0.75]], hqHp: 2600, turrets: 2 },
    waves: [],
    groups: [
      { enemy: 'juggernaut', count: 2, at: 'site', spread: 8 },
      { enemy: 'tank', count: 2, at: [0, -0.2], spread: 6 },
    ],
  },
  {
    id: 22,
    name: '행렬 돌파',
    briefing: '전차 행렬이 한 줄로 늘어서 설원의 아군 방어선을 향해 진군한다. 방어선을 지켜라.',
    hint: '적이 한 방향에서 일렬로 온다. 행렬의 정면에 서면 가우스 캐논 한 발이 모두를 꿰뚫는다.',
    reward: 2000,
    map: map(60, 'snow'),
    mission: { type: 'defend', baseHp: 3000 },
    waves: [
      { enemy: 'tank', count: 8, start: 4, interval: 2.2, from: [0, -1], spread: 0.08 },
      { enemy: 'juggernaut', count: 2, start: 24, interval: 3, from: [0, -1], spread: 0.08 },
    ],
  },
  {
    id: 23,
    name: '전자 폭풍',
    briefing: '적 전자전 기지에 아군 위성을 교란하는 주파수 코드가 있다. 코드를 탈취하라.',
    hint: 'EMP로 실드를 벗기고 자폭 로버의 돌진을 멈춰라. 수풀로 숨어 들어가면 경보 전에 단말에 닿을 수 있다.',
    reward: 2100,
    map: map(65, 'snow'),
    hpScale: 1.35,
    mission: {
      type: 'retrieve',
      sites: [[0.6, -0.6], [-0.6, -0.6]],
      terminals: 3,
      item: '주파수 코드',
      turrets: 2,
      reinforce: { enemy: 'bomber', count: 4, interval: 8, max: 3 },
    },
    waves: [],
    groups: [
      { enemy: 'shielder', count: 6, at: 'site', spread: 9 },
      { enemy: 'shielder', count: 2, at: [0, -0.1] },
    ],
  },
  {
    id: 24,
    name: '포위 섬멸',
    briefing: '설원에서 대규모 혼성 부대가 기체를 포위하러 온다. 모두 섬멸하라.',
    hint: 'EMP + 광역. 드론·자폭 로버·비행기가 함께 몰려온다. 언덕 위에서는 사거리와 시야가 늘어난다.',
    reward: 2200,
    map: map(60, 'snow', { start: [0, 0.2] }),
    hpScale: 1.7,
    mission: { type: 'annihilate' },
    waves: [
      { enemy: 'drone', count: 20, start: 3, interval: 0.1 },
      { enemy: 'bomber', count: 6, start: 8, interval: 0.5 },
      { enemy: 'flyer', count: 5, start: 14, interval: 0.6 },
      { enemy: 'drone', count: 20, start: 26, interval: 0.1 },
      { enemy: 'bomber', count: 6, start: 30, interval: 0.5 },
      { enemy: 'flyer', count: 5, start: 36, interval: 0.6 },
    ],
  },
  {
    id: 25,
    name: '[보스] 디스크 워커 Mk.II',
    briefing: '설원 깊은 곳의 적 지휘소. 개량형 디스크 워커 Mk.II와 초중전차가 지킨다. 지휘소를 파괴하라.',
    hint: 'Mk.II는 비행 전투기를 발진시킨다. 관통 + 에너지 + 대공.',
    reward: 3000,
    map: map(65, 'snow'),
    hpScale: 1.1,
    mission: { type: 'destroy', sites: [[0, -0.7], [0.6, -0.6], [-0.6, -0.6]], hqHp: 3200, turrets: 3 },
    waves: [],
    groups: [
      { enemy: 'boss2', count: 1, at: 'site', spread: 6 },
      { enemy: 'juggernaut', count: 1, at: 'site', spread: 8 },
    ],
  },

  // ─── 6장: 최후의 방어선 (잿빛 황무지, 총력전) ─────────────
  {
    id: 26,
    name: '강철 폭풍',
    briefing: '초중전차와 비행 편대가 함께 최후의 아군 기지로 몰려온다. 기지를 지켜라.',
    hint: '가우스 + 대공. 초중전차가 기지에 닿기 전에 막아라.',
    reward: 2200,
    map: map(60, 'ash'),
    hpScale: 1.5,
    mission: { type: 'defend', baseHp: 3600 },
    waves: [
      { enemy: 'juggernaut', count: 2, start: 4, interval: 4, from: [-0.6, -1] },
      { enemy: 'flyer', count: 10, start: 10, interval: 0.6, from: [1, -0.5] },
      { enemy: 'juggernaut', count: 1, start: 30, interval: 1, from: [0.6, -1] },
      { enemy: 'flyer', count: 10, start: 36, interval: 0.6, from: [-1, -0.5] },
    ],
  },
  {
    id: 27,
    name: '불사 군단',
    briefing: '적의 재생 기술 원본 데이터가 황무지의 연구 시설에 있다. 데이터를 회수하라.',
    hint: '화염(재생 차단) + EMP(실드 제거). 단말을 조사하는 동안 수리 로버가 몰려온다.',
    reward: 2300,
    map: map(65, 'ash'),
    hpScale: 1.45,
    mission: {
      type: 'retrieve',
      sites: [[-0.6, -0.6], [0.6, -0.6], [0, -0.75]],
      terminals: 3,
      item: '재생 기술 데이터',
      turrets: 2,
      reinforce: { enemy: 'regen', count: 2, interval: 12, max: 3 },
    },
    waves: [],
    groups: [
      { enemy: 'shielder', count: 4, at: 'site', spread: 8 },
      { enemy: 'regen', count: 2, at: 'site', spread: 8 },
      { enemy: 'regen', count: 2, at: [0, -0.15] },
    ],
  },
  {
    id: 28,
    name: '대공세',
    briefing: '적의 마지막 대공세. 드론 떼와 자폭 로버, 탱크가 아군 기지를 덮친다. 버텨라.',
    hint: '광역 + 화염 + 박격포. 기지 근처의 수리 효과를 활용해 오래 버텨라.',
    reward: 2400,
    map: map(60, 'ash'),
    hpScale: 1.5,
    mission: { type: 'defend', baseHp: 3600 },
    waves: [
      { enemy: 'drone', count: 25, start: 4, interval: 0.08, from: [-1, -0.5] },
      { enemy: 'tank', count: 3, start: 8, interval: 3, from: [0, -1] },
      { enemy: 'bomber', count: 8, start: 16, interval: 0.5, from: [1, -0.5] },
      { enemy: 'drone', count: 25, start: 32, interval: 0.08, from: [1, -0.8] },
      { enemy: 'bomber', count: 8, start: 40, interval: 0.5, from: [-1, -0.8] },
    ],
  },
  {
    id: 29,
    name: '최후의 전선',
    briefing: '적 전선 사령부가 황무지 어딘가에 있다. 전 병종이 지키는 사령부를 파괴하라.',
    hint: '가우스 + 화염 + EMP + 대공 (전력 18). 증원을 끊으려면 빨리 사령부에 닿아야 한다.',
    reward: 2500,
    map: map(70, 'ash'),
    hpScale: 0.9,
    mission: {
      type: 'destroy',
      sites: [[0.6, -0.65], [-0.6, -0.65], [0, -0.8]],
      hqHp: 3600,
      turrets: 3,
      reinforce: { enemy: 'bomber', count: 4, interval: 12, max: 4 },
    },
    waves: [{ enemy: 'flyer', count: 5, start: 40, interval: 0.6 }],
    groups: [
      { enemy: 'juggernaut', count: 2, at: 'site', spread: 9 },
      { enemy: 'shielder', count: 3, at: 'site', spread: 9 },
      { enemy: 'regen', count: 3, at: [0, -0.3], spread: 6 },
      { enemy: 'flyer', count: 5, at: [-0.4, -0.2] },
    ],
  },
  {
    id: 30,
    name: '[최종 보스] 워커 군단',
    briefing: '적 총사령부. 디스크 워커 두 기와 초중전차가 마지막 방어선을 이룬다. 총사령부를 파괴하고 전쟁을 끝내라.',
    hint: '가우스 + 레일건 + EMP(보스 기절) + 대공. 총사령부는 체력이 매우 높다.',
    reward: 4000,
    map: map(70, 'ash'),
    hpScale: 1.1,
    mission: {
      type: 'destroy',
      sites: [[0, -0.75], [0.6, -0.65], [-0.6, -0.65]],
      hqHp: 5000,
      turrets: 4,
      reinforce: { enemy: 'flyer', count: 3, interval: 14, max: 4 },
    },
    waves: [],
    groups: [
      { enemy: 'boss2', count: 1, at: 'site', spread: 7 },
      { enemy: 'boss', count: 1, at: [0, -0.3] },
      { enemy: 'juggernaut', count: 2, at: 'site', spread: 9 },
    ],
  },
];

export const MISSION_LABEL = {
  annihilate: '섬멸',
  destroy: '기지 파괴',
  retrieve: '정보 탈취',
  defend: '기지 방어',
} as const;

export const MISSION_ICON = {
  annihilate: '✕',
  destroy: '◎',
  retrieve: '◆',
  defend: '▣',
} as const;

/** 미션 목표 한 줄 요약 */
export function missionGoal(stage: StageDef): string {
  const m = stage.mission;
  switch (m.type) {
    case 'annihilate':
      return '지역의 적을 모두 처치';
    case 'destroy':
      return '적 기지를 찾아 사령부 파괴';
    case 'retrieve':
      return `적 거점에서 ${m.item ?? '정보'}를 찾아 출발 지점으로 귀환`;
    case 'defend':
      return '모든 공격 부대를 막아 아군 기지 사수';
  }
}
