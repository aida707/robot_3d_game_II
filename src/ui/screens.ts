import { CHAPTERS, MISSION_ICON, MISSION_LABEL, STAGES, missionGoal } from '../data/stages';
import { ENEMY_MAP } from '../data/enemies';
import { WEAPONS, WEAPON_MAP } from '../data/weapons';
import { MODULES, MODULE_MAP } from '../data/modules';
import { RESEARCH, RESEARCH_MAP, TARGET_CHIPS } from '../data/research';
import { ROBOT, ROBOT_TYPES, SLOTS, robotType } from '../data/robot';
import {
  MAX_WEAPON_LEVEL,
  hasAnyWeapon,
  itemPower,
  powerUsed,
  resolveRobot,
  resolveWeapon,
  slotUnlocked,
  upgradeCost,
  weaponLevel,
} from '../game/stats';
import { highestUnlocked } from '../game/save';
import type { HudState } from '../game/Battle';
import { Minimap } from './minimap';
import { moveInput } from '../game/input';
import type {
  BattleResult,
  ChipOption,
  DamageType,
  EnemyDef,
  SaveData,
  Settings,
  SlotId,
  StageDef,
  TargetChip,
  WeaponDef,
} from '../game/types';

export type HangarTab = 'weapons' | 'modules' | 'research';

const DAMAGE_LABEL: Record<DamageType, string> = { kinetic: '실탄', explosive: '폭발', energy: '에너지', thermal: '열' };
const TARGET_LABEL = { both: '지상·공중', ground: '지상 전용', air: '공중 전용' } as const;

const fmt = (n: number) => Math.round(n).toLocaleString('ko-KR');
/** 강화로 소수가 된 스탯은 한 자리까지 */
const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const hex = (c: number) => '#' + c.toString(16).padStart(6, '0');
const stars = (n: number) => '★'.repeat(n) + '☆'.repeat(3 - n);
const chips = (tags: string[]) => tags.map((t) => `<span class="chip">${t}</span>`).join('');
const wallet = (save: SaveData) =>
  `<span class="wallet"><span class="credits">◆ ${fmt(save.credits)} CR</span><span class="rp">▲ ${save.rp} RP</span></span>`;

const THEME_LABEL = { grass: '초원·숲', dry: '건조 지대', swamp: '늪지대', desert: '사막', snow: '설원', ash: '잿빛 황무지' } as const;

const STAGE_IS_BOSS = (s: StageDef) => stageEnemies(s).some(({ def }) => def.boss);

function mount(root: HTMLElement, html: string): HTMLElement {
  root.innerHTML = html.trim();
  return root.firstElementChild as HTMLElement;
}

function on(scope: HTMLElement, selector: string, handler: (el: HTMLElement) => void): void {
  scope.querySelectorAll<HTMLElement>(selector).forEach((el) => el.addEventListener('click', () => handler(el)));
}

/**
 * 게임 화면 안에 그리는 확인창. 브라우저 기본 confirm()은 환경에 따라(앱 내 브라우저 등)
 * 창 없이 바로 false를 돌려주므로 쓰지 않는다.
 */
export function confirmDialog(message: string, okLabel = '확인', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="panel modal" role="dialog" aria-modal="true">
        <p>${message}</p>
        <div class="actions">
          <button class="btn ghost cancel">취소</button>
          <button class="btn ${danger ? 'danger' : 'primary'} ok">${okLabel}</button>
        </div>
      </div>`;
    const close = (result: boolean) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
      if (e.key === 'Enter') close(true);
    };
    overlay.querySelector('.cancel')!.addEventListener('click', () => close(false));
    overlay.querySelector('.ok')!.addEventListener('click', () => close(true));
    // 바깥 어두운 영역을 누르면 취소
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close(false);
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    overlay.querySelector<HTMLElement>('.cancel')!.focus();
  });
}

/** 스테이지에 나오는 적 (웨이브 + 배치 + 구조물 + 최대 증원) */
export function stageEnemies(stage: StageDef): { def: EnemyDef; count: number }[] {
  const counts = new Map<string, number>();
  const add = (id: string, n: number) => counts.set(id, (counts.get(id) ?? 0) + n);
  const m = stage.mission;
  if (m.type === 'destroy') add('hq', 1);
  if (m.turrets) add('turret', m.turrets);
  for (const g of stage.groups ?? []) add(g.enemy, g.count);
  for (const w of stage.waves) add(w.enemy, w.count);
  if (m.reinforce) add(m.reinforce.enemy, m.reinforce.count * m.reinforce.max);
  return [...counts].map(([id, count]) => {
    const def = ENEMY_MAP[id];
    // 사령부 체력은 스테이지마다 다르다
    return { def: id === 'hq' && m.hqHp ? { ...def, hp: m.hqHp } : def, count };
  });
}

function statList(rows: [string, string | number][]): string {
  return `<dl class="stats">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
}

/** 적 탄 성격 설명 (피하는 요령 포함) */
function shotLabel(def: EnemyDef): string {
  switch (def.shot ?? 'aimed') {
    case 'lead':
      return '예측탄 (가는 곳을 노림 · 방향을 틀어 피함)';
    case 'shell':
      return `포탄 (반경 ${def.shotRadius ?? 2} 폭발 · 붉은 원 밖으로)`;
    case 'homing':
      return '유도탄 (느리게 따라옴 · 급하게 꺾어 피함)';
    default:
      return '조준탄 (지금 위치를 노림 · 움직여 피함)';
  }
}

function enemyCard(def: EnemyDef, count: number): string {
  const rows: [string, string | number][] = [
    ['체력', def.hp],
    ['장갑', def.armor],
  ];
  if (def.shield) rows.push(['실드', `${def.shield} (+${def.shieldRegen}/초)`]);
  if (def.hpRegen) rows.push(['체력 재생', `${def.hpRegen}/초`]);
  rows.push(['속도', def.speed]);
  if (def.flying) rows.push(['이동', '비행']);
  rows.push([
    '공격',
    def.explode
      ? `자폭 ${def.explode.damage}`
      : def.ranged
        ? `${def.attackDamage} / ${def.attackCooldown}초 · 사거리 ${def.attackRange}`
        : `근접 ${def.attackDamage} / ${def.attackCooldown}초`,
  ]);
  if (def.ranged && def.attackDamage > 0) rows.push(['탄', shotLabel(def)]);
  if (def.summon) rows.push(['소환', `${def.summon.interval}초마다 ${ENEMY_MAP[def.summon.enemy].name} ${def.summon.count}기`]);
  return `
    <article class="card" style="--accent:${hex(def.color)}">
      <header class="card-head"><b>${def.name}</b><span class="count">×${count}</span></header>
      <div class="chips">${chips(def.tags)}</div>
      <p class="desc">${def.desc}</p>
      ${statList(rows)}
    </article>`;
}

function weaponRows(w: WeaponDef): [string, string | number][] {
  const rows: [string, string | number][] = [
    ['피해', w.burst > 1 ? `${num(w.damage)} ×${w.burst}` : num(w.damage)],
    ['연사', `${num(w.fireRate)}/초`],
    ['사거리', w.minRange ? `${w.minRange}~${num(w.range)}` : num(w.range)],
    ['속성', DAMAGE_LABEL[w.damageType]],
    ['조준', TARGET_LABEL[w.targets]],
    ['사격 방향', w.omni ? '전방위' : `전방 ${ROBOT.fireArc}°`],
  ];
  if (w.pierce) rows.push(['장갑 관통', `${Math.round(w.pierce * 100)}%`]);
  if (w.aoeRadius) rows.push(['폭발 반경', num(w.aoeRadius)]);
  if (w.coneAngle) rows.push(['부채꼴', `${w.coneAngle}°`]);
  if (w.burn) rows.push(['화상', `${num(w.burn.dps)}/초 · ${w.burn.duration}초`]);
  if (w.lineShot) rows.push(['일렬 관통', w.lineShot.falloff ? `뒤로 갈수록 -${Math.round(w.lineShot.falloff * 100)}%` : '감쇠 없음']);
  if (w.stun) rows.push(['기절', `${num(w.stun)}초 (보스 절반)`]);
  rows.push(['전력', w.power], ['슬롯', w.slot === 'arm' ? '팔' : '어깨']);
  return rows;
}

function levelPips(level: number): string {
  let s = '';
  for (let i = 1; i <= MAX_WEAPON_LEVEL; i++) s += `<i class="${i <= level ? 'on' : ''}"></i>`;
  return `<span class="pips" title="강화 Lv ${level}">${s}</span>`;
}

// ─── 스테이지 선택 ───────────────────────────────────────

export function renderStageSelect(
  root: HTMLElement,
  save: SaveData,
  cb: { onPick(id: number): void; onReset(): void; onSettings(s: Partial<Settings>): void },
): void {
  const s = save.settings;
  const unlocked = highestUnlocked(save);
  const node = mount(
    root,
    `
    <div class="screen stage-select">
      <header class="title">
        <h1>MECH TACTICS <span class="two">2</span></h1>
        <p>로봇을 무장하고, 직접 몰고, 미지의 전장을 개척하라.</p>
      </header>
      <section class="panel stage-list">
        <header class="panel-head"><h2>작전 목록</h2>${wallet(save)}</header>
        <div class="stage-scroll">
        ${CHAPTERS.map((ch) => {
          const chStages = STAGES.filter((s) => s.id >= ch.from && s.id <= ch.to);
          const chStars = chStages.reduce((sum, s) => sum + (save.stars[s.id] ?? 0), 0);
          return `
            <h3 class="chapter">${ch.id}장 · ${ch.name} <span>★ ${chStars}/${chStages.length * 3}</span></h3>
            ${chStages
              .map((s) => {
                const locked = s.id > unlocked;
                const got = save.stars[s.id] ?? 0;
                return `
                <button class="stage-btn ${STAGE_IS_BOSS(s) ? 'boss' : ''}" data-id="${s.id}" ${locked ? 'disabled' : ''}>
                  <span class="num">STAGE ${s.id}</span>
                  <span class="mission m-${s.mission.type}" title="${MISSION_LABEL[s.mission.type]}">${MISSION_ICON[s.mission.type]} ${MISSION_LABEL[s.mission.type]}</span>
                  <span class="name">${locked ? '잠김' : s.name}</span>
                  <span class="stars ${got ? 'got' : ''}">${stars(got)}</span>
                </button>`;
              })
              .join('')}`;
        }).join('')}
        </div>
        <p class="note">새로 얻은 별 하나당 연구 포인트(RP) 1을 받습니다.</p>
        <details class="settings">
          <summary>설정</summary>
          <label class="range"><span>효과음</span><input type="range" min="0" max="100" value="${Math.round(s.sfx * 100)}" data-setting="sfx" /></label>
          <label class="range"><span>배경음</span><input type="range" min="0" max="100" value="${Math.round(s.music * 100)}" data-setting="music" /></label>
          <label class="check"><input type="checkbox" data-setting="muted" ${s.muted ? 'checked' : ''} /> 전체 음소거</label>
          <label class="check"><input type="checkbox" data-setting="sfxSamples" ${s.sfxSamples ? 'checked' : ''} /> 효과음 샘플 사용 (끄면 합성음)</label>
          <label class="check"><input type="checkbox" data-setting="damageNumbers" ${s.damageNumbers ? 'checked' : ''} /> 피해 숫자 표시</label>
          <label class="check"><input type="checkbox" data-setting="torsoAim" ${s.torsoAim ? 'checked' : ''} /> 상체만 조준 방향으로 회전 (끄면 몸 전체 회전)</label>
          <p class="note">조작: WASD·방향키로 이동(휴대폰은 왼쪽 아래 조이스틱), 공격은 자동. 드래그로 시점 회전, 휠(휴대폰은 두 손가락)로 확대·축소, 더블클릭으로 초기화. P 또는 Esc로 일시정지</p>
        </details>
        <button class="link reset">진행 초기화</button>
      </section>
    </div>`,
  );
  node.querySelectorAll<HTMLInputElement>('input[data-setting]').forEach((input) => {
    const key = input.dataset.setting as keyof Settings;
    // 슬라이더는 드래그 중에도 바로 반영해 소리 크기를 들으며 조절할 수 있게 한다
    input.addEventListener(input.type === 'range' ? 'input' : 'change', () => {
      cb.onSettings({ [key]: input.type === 'range' ? Number(input.value) / 100 : input.checked });
    });
  });
  on(node, '.stage-btn', (el) => cb.onPick(Number(el.dataset.id)));
  on(node, '.reset', async () => {
    const ok = await confirmDialog(
      '모든 진행 상황(크레딧, RP, 무기, 연구, 별점)을 초기화할까요?<br />되돌릴 수 없습니다. 설정과 기체 디자인은 유지됩니다.',
      '초기화',
      true,
    );
    if (ok) cb.onReset();
  });
}

// ─── 브리핑 ─────────────────────────────────────────────

export function renderBriefing(
  root: HTMLElement,
  stage: StageDef,
  save: SaveData,
  cb: { onNext(): void; onBack(): void },
): void {
  const firstClear = !save.stars[stage.id];
  const node = mount(
    root,
    `
    <div class="screen briefing">
      <section class="panel briefing-panel">
        <header>
          <span class="eyebrow">작전 브리핑 · STAGE ${stage.id}</span>
          <h2>${stage.name}</h2>
          <p class="lead">${stage.briefing}</p>
        </header>
        <div class="mission-box m-${stage.mission.type}">
          <span class="mission-type">${MISSION_ICON[stage.mission.type]} ${MISSION_LABEL[stage.mission.type]}</span>
          <b>목표: ${missionGoal(stage)}</b>
          <span class="map-info">작전 지역 ${stage.map.size * 2}×${stage.map.size * 2} · ${THEME_LABEL[stage.map.theme]}${stage.mission.type === 'defend' ? ` · 아군 기지 내구도 ${fmt(stage.mission.baseHp ?? 2000)}` : ''}</span>
        </div>
        <h3>예상 적 전력${stage.hpScale && stage.hpScale > 1 ? ` <span class="elite">강화 개체: 체력·실드 ×${stage.hpScale}</span>` : ''}</h3>
        <div class="card-grid">${stageEnemies(stage).map(({ def, count }) => enemyCard(def, count)).join('')}</div>
        <div class="hint"><b>분석관 메모</b> ${stage.hint}</div>
        <p class="reward">보상: ◆ ${fmt(firstClear ? stage.reward : stage.reward * 0.3)} CR ${firstClear ? '(첫 클리어)' : '(재클리어 30%)'} · 새 별 1개당 ▲ 1 RP (현재 ${stars(save.stars[stage.id] ?? 0)})</p>
      </section>
      <div class="actions">
        <button class="btn ghost back">← 작전 목록</button>
        <button class="btn primary next">격납고로 →</button>
      </div>
    </div>`,
  );
  on(node, '.back', cb.onBack);
  on(node, '.next', cb.onNext);
}

// ─── 격납고 ─────────────────────────────────────────────

export interface HangarCallbacks {
  onEquip(slot: SlotId, id: string | null): void;
  onBuyWeapon(id: string): void;
  onUpgrade(id: string): void;
  onBuyModule(id: string): void;
  onResearch(id: string): void;
  onTargetChip(id: TargetChip): void;
  onTab(tab: HangarTab): void;
  onSkin(skinId: string): void;
  onSortie(): void;
  onBack(): void;
}

function chipSelect<T extends string>(kind: string, label: string, options: ChipOption<T>[], current: T, save: SaveData): string {
  const opts = options
    .map((o) => {
      const locked = o.research !== null && !save.research.includes(o.research);
      return `<option value="${o.id}" ${o.id === current ? 'selected' : ''} ${locked ? 'disabled' : ''}>${o.name}${locked ? ' (연구 필요)' : ''}</option>`;
    })
    .join('');
  const desc = options.find((o) => o.id === current)?.desc ?? '';
  return `
    <label class="slot">
      <span>${label}</span>
      <select data-chip="${kind}">${opts}</select>
    </label>
    <p class="chip-desc">${desc}</p>`;
}

function weaponsTab(save: SaveData): string {
  return WEAPONS.map((base) => {
    const owned = save.owned.includes(base.id);
    const lv = weaponLevel(save, base.id);
    const w = owned ? resolveWeapon(save, base.id) : base;
    const needs = base.research && !save.research.includes(base.research) ? RESEARCH_MAP[base.research] : null;
    let action: string;
    if (!owned && needs) {
      action = `<span class="locked-tag">연구 필요: ${needs.name}</span>`;
    } else if (!owned) {
      action = `<button class="btn buy" data-buy-weapon="${base.id}" ${save.credits >= base.cost ? '' : 'disabled'}>구매 ◆ ${fmt(base.cost)}</button>`;
    } else {
      const cost = upgradeCost(base, lv);
      action =
        cost === null
          ? '<span class="owned">최대 강화</span>'
          : `<button class="btn buy" data-upgrade="${base.id}" ${save.credits >= cost ? '' : 'disabled'}>강화 ◆ ${fmt(cost)}</button>`;
    }
    return `
      <article class="card ${owned ? '' : 'locked'}" style="--accent:${hex(base.color)}">
        <header class="card-head"><b>${base.name} ${owned ? levelPips(lv) : ''}</b>${action}</header>
        <div class="chips">${chips(base.tags)}</div>
        <p class="desc">${base.desc}</p>
        ${statList(weaponRows(w))}
        ${owned && lv < MAX_WEAPON_LEVEL ? '<p class="note">강화 1단계마다 피해 +10%, 연사 +5%. 높은 단계일수록 비용이 크게 오릅니다</p>' : ''}
      </article>`;
  }).join('');
}

function modulesTab(save: SaveData): string {
  const intro = '<p class="note">코어 슬롯에 하나만 장착할 수 있습니다. 일부 모듈은 연구가 필요합니다.</p>';
  return (
    intro +
    MODULES.map((m) => {
      const owned = save.modules.includes(m.id);
      const needs = m.research && !save.research.includes(m.research) ? RESEARCH_MAP[m.research] : null;
      let action: string;
      if (owned) action = '<span class="owned">보유</span>';
      else if (needs) action = `<span class="locked-tag">연구 필요: ${needs.name}</span>`;
      else action = `<button class="btn buy" data-buy-module="${m.id}" ${save.credits >= m.cost ? '' : 'disabled'}>구매 ◆ ${fmt(m.cost)}</button>`;
      return `
        <article class="card ${owned ? '' : 'locked'}" style="--accent:${hex(m.color)}">
          <header class="card-head"><b>${m.name}</b>${action}</header>
          <p class="desc">${m.desc}</p>
          ${statList([['전력', m.power]])}
        </article>`;
    }).join('')
  );
}

function researchTab(save: SaveData): string {
  const branches = [...new Set(RESEARCH.map((r) => r.branch))];
  return (
    `<p class="note">별을 새로 얻을 때마다 RP를 받습니다. 모든 연구를 하기엔 RP가 부족하니 골라서 투자하세요.</p>` +
    branches
      .map((branch) => {
        const nodes = RESEARCH.filter((r) => r.branch === branch)
          .map((r) => {
            const done = save.research.includes(r.id);
            const blocked = r.requires !== null && !save.research.includes(r.requires);
            let action: string;
            if (done) action = '<span class="owned">완료</span>';
            else if (blocked) action = `<span class="locked-tag">선행: ${RESEARCH_MAP[r.requires!].name}</span>`;
            else action = `<button class="btn buy" data-research="${r.id}" ${save.rp >= r.cost ? '' : 'disabled'}>연구 ▲ ${r.cost}</button>`;
            return `
              <div class="research-node ${done ? 'done' : ''}">
                <div class="card-head"><b>${r.name}</b>${action}</div>
                <p class="desc">${r.desc}</p>
              </div>`;
          })
          .join('');
        return `<section class="branch"><h3>${branch}</h3>${nodes}</section>`;
      })
      .join('')
  );
}

export function renderHangar(root: HTMLElement, stage: StageDef, save: SaveData, tab: HangarTab, cb: HangarCallbacks): void {
  const robotStats = resolveRobot(save);
  const used = powerUsed(save.loadout);
  const over = used > robotStats.powerCapacity;
  const canSortie = !over && hasAnyWeapon(save.loadout);

  const slotRows = SLOTS.map((slot) => {
    if (!slotUnlocked(save, slot)) {
      return `
      <label class="slot">
        <span>${slot.label}</span>
        <select disabled><option>연구 필요: ${RESEARCH_MAP[slot.research!].name}</option></select>
      </label>`;
    }
    const items =
      slot.type === 'core'
        ? save.modules.map((id) => ({ id, name: MODULE_MAP[id].name }))
        : save.owned.map((id) => WEAPON_MAP[id]).filter((w) => w.slot === slot.type);
    const options = items
      .map((it) => {
        const p = itemPower(slot.id, it.id);
        return `<option value="${it.id}" ${save.loadout[slot.id] === it.id ? 'selected' : ''}>${it.name}${p ? ` (전력 ${p})` : ''}</option>`;
      })
      .join('');
    return `
      <label class="slot">
        <span>${slot.label}</span>
        <select data-slot="${slot.id}">
          <option value="">— 비어 있음 —</option>${options}
        </select>
      </label>`;
  }).join('');

  const pct = (v: number) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}%`;
  const type = robotType(save.robotSkin);
  const statParts = [`몸통 ${robotStats.maxHp} · 팔·다리 각 ${robotStats.limbHp}`];
  if (type.damage !== 1) statParts.push(`공격력 ${pct(type.damage - 1)}`);
  if (type.defense !== 0) statParts.push(`방어력 ${pct(type.defense)}`);
  if (type.size !== 1) statParts.push(`크기 ${pct(type.size - 1)}`);
  if (robotStats.shield) statParts.push(`실드 ${robotStats.shield}`);
  if (robotStats.repair) statParts.push(`수리 ${robotStats.repair}/초`);
  statParts.push(`이동 속도 ${robotStats.speed}`, `회전 ${ROBOT.turnSpeed}°/초`);

  const tabs: [HangarTab, string][] = [
    ['weapons', '무기고'],
    ['modules', '코어 모듈'],
    ['research', '연구'],
  ];
  const tabBody = tab === 'weapons' ? weaponsTab(save) : tab === 'modules' ? modulesTab(save) : researchTab(save);

  const node = mount(
    root,
    `
    <div class="screen hangar">
      <header class="panel topbar">
        <div><span class="eyebrow">격납고</span> <b>STAGE ${stage.id} · ${stage.name}</b></div>
        ${wallet(save)}
      </header>
      <div class="hangar-grid">
        <section class="panel loadout">
          <h2>장착</h2>
          <label class="slot">
            <span>로봇</span>
            <select data-skin>
              ${ROBOT_TYPES.map((t) => `<option value="${t.id}" ${t.id === robotType(save.robotSkin).id ? 'selected' : ''}>${t.name} · ${t.role}</option>`).join('')}
            </select>
          </label>
          <p class="chip-desc">${robotType(save.robotSkin).desc}</p>
          ${slotRows}
          <div class="power ${over ? 'over' : ''}">
            <div class="power-head"><span>전력</span><b>${used} / ${robotStats.powerCapacity}</b></div>
            <div class="meter"><i style="width:${Math.min(100, (used / robotStats.powerCapacity) * 100)}%"></i></div>
            ${over ? '<p class="warn">전력 초과! 무기나 모듈을 줄이세요.</p>' : ''}
          </div>
          <p class="robot-stat">${statParts.join(' · ')}</p>
          <h3>전술 칩</h3>
          ${chipSelect('target', '조준', TARGET_CHIPS, save.chips.target, save)}
          <h3>이번 적</h3>
          <ul class="enemy-mini">
            ${stageEnemies(stage)
              .map(({ def, count }) => `<li style="--accent:${hex(def.color)}"><b>${def.name}</b> ×${count}<div class="chips">${chips(def.tags)}</div></li>`)
              .join('')}
          </ul>
        </section>
        <section class="panel shop">
          <nav class="tabs">
            ${tabs.map(([id, label]) => `<button class="tab ${id === tab ? 'active' : ''}" data-tab="${id}">${label}</button>`).join('')}
          </nav>
          <div class="tab-body">${tabBody}</div>
        </section>
      </div>
      <div class="actions">
        <button class="btn ghost back">← 브리핑</button>
        <button class="btn primary sortie" ${canSortie ? '' : 'disabled'}>출격 ▶</button>
      </div>
    </div>`,
  );

  node.querySelectorAll<HTMLSelectElement>('select[data-slot]').forEach((sel) => {
    sel.addEventListener('change', () => cb.onEquip(sel.dataset.slot as SlotId, sel.value || null));
  });
  const skinSelect = node.querySelector<HTMLSelectElement>('select[data-skin]')!;
  skinSelect.addEventListener('change', () => cb.onSkin(skinSelect.value));
  node.querySelectorAll<HTMLSelectElement>('select[data-chip]').forEach((sel) => {
    sel.addEventListener('change', () => {
      cb.onTargetChip(sel.value as TargetChip);
    });
  });
  on(node, '[data-tab]', (el) => cb.onTab(el.dataset.tab as HangarTab));
  on(node, '[data-buy-weapon]', (el) => cb.onBuyWeapon(el.dataset.buyWeapon!));
  on(node, '[data-upgrade]', (el) => cb.onUpgrade(el.dataset.upgrade!));
  on(node, '[data-buy-module]', (el) => cb.onBuyModule(el.dataset.buyModule!));
  on(node, '[data-research]', (el) => cb.onResearch(el.dataset.research!));
  on(node, '.back', cb.onBack);
  on(node, '.sortie', cb.onSortie);
}

// ─── 전투 HUD ───────────────────────────────────────────

/** 부위 체력 비율에 따른 색: 괜찮음(초록) → 조금 위험(노랑) → 위험(주황) → 파괴 직전(빨강) */
function partColor(ratio: number): string {
  if (ratio <= 0) return '#3a3f4b';
  if (ratio > 0.75) return '#5be37a';
  if (ratio > 0.5) return '#f5c542';
  if (ratio > 0.25) return '#ff8c3a';
  return '#f05454';
}

/** 앞에서 본 로봇 (보는 사람 기준 왼쪽이 로봇의 오른팔·오른다리) */
const ROBOT_FIGURE = `
<svg class="robot-fig" viewBox="0 0 100 122" aria-label="부위별 내구도">
  <g class="part" data-part="armR"><title>오른팔</title>
    <rect class="pf" x="12" y="24" width="16" height="15" rx="4"/>
    <rect class="pf" x="14" y="41" width="12" height="28" rx="3"/>
    <path class="x" d="M14 38 L26 56 M26 38 L14 56"/>
  </g>
  <g class="part" data-part="armL"><title>왼팔</title>
    <rect class="pf" x="72" y="24" width="16" height="15" rx="4"/>
    <rect class="pf" x="74" y="41" width="12" height="28" rx="3"/>
    <path class="x" d="M74 38 L86 56 M86 38 L74 56"/>
  </g>
  <g class="part" data-part="legR"><title>오른다리</title>
    <rect class="pf" x="33" y="76" width="14" height="22" rx="3"/>
    <rect class="pf" x="31" y="100" width="17" height="18" rx="3"/>
    <path class="x" d="M33 88 L47 106 M47 88 L33 106"/>
  </g>
  <g class="part" data-part="legL"><title>왼다리</title>
    <rect class="pf" x="53" y="76" width="14" height="22" rx="3"/>
    <rect class="pf" x="52" y="100" width="17" height="18" rx="3"/>
    <path class="x" d="M53 88 L67 106 M67 88 L53 106"/>
  </g>
  <g class="part" data-part="torso"><title>몸통 (머리 포함)</title>
    <rect class="pf" x="38" y="3" width="24" height="18" rx="5"/>
    <rect class="pf" x="30" y="23" width="40" height="45" rx="7"/>
    <rect class="pf" x="39" y="69" width="22" height="6" rx="2"/>
    <path class="x" d="M38 34 L62 58 M62 34 L38 58"/>
  </g>
  <rect class="detail" x="42" y="9" width="16" height="5" rx="2"/>
  <circle class="detail ring" cx="50" cy="40" r="6"/>
  <path class="detail line" d="M36 52 H64"/>
  <text x="20" y="79">R</text><text x="80" y="79">L</text>
</svg>`;

export function renderHud(
  root: HTMLElement,
  stage: StageDef,
  muted: boolean,
  cb: {
    /** 일시정지 상태를 바꾸고 새 상태를 돌려준다 */
    onTogglePause(): boolean;
    onToggleMute(): boolean;
    /** 가까운 시점이면 true를 돌려준다 */
    onToggleCamera(): boolean;
    onRetreat(): void;
  },
): { update(s: HudState, dt: number): void; setPaused(p: boolean): void } {
  const touch = window.matchMedia('(pointer: coarse)').matches;
  const node = mount(
    root,
    `
    <div class="screen hud">
      <div class="hud-row">
        <div class="panel hud-hp">
          <span class="eyebrow">기체 내구도</span>
          <div class="meter shield" hidden><i></i></div>
          <b class="hp-text" hidden></b>
          <div class="hud-robot">${ROBOT_FIGURE}<ul class="part-list"></ul></div>
          <div class="hud-flight" hidden><span class="label"></span><div class="meter flight"><i></i></div></div>
          <span class="hud-status"></span>
        </div>
        <div class="panel hud-info">
          <span class="eyebrow">STAGE ${stage.id} · ${MISSION_ICON[stage.mission.type]} ${MISSION_LABEL[stage.mission.type]} · ${stage.name}</span>
          <ul class="objectives"></ul>
          <div class="hud-base" hidden><span>아군 기지</span><div class="meter base"><i></i></div></div>
          <div class="hud-progress" hidden><span class="label"></span><div class="meter progress"><i></i></div></div>
          <span class="time"></span>
        </div>
        <div class="panel hud-controls">
          <button class="btn pause" title="일시정지 (P / Esc)">⏸</button>
          <button class="btn camera" title="넓은 시점 / 가까운 시점 전환 (C)">🎥 넓게</button>
          <button class="btn mute">${muted ? '🔇' : '🔊'}</button>
          <button class="btn ghost retreat">철수</button>
        </div>
      </div>
      <div class="panel hud-boss" hidden>
        <b class="boss-name"></b>
        <div class="meter shield"><i></i></div>
        <div class="meter hp"><i></i></div>
      </div>
      <div class="hud-toast" hidden></div>
      <div class="paused-banner" hidden>일시정지 · P 또는 Esc로 계속</div>
      <div class="panel hud-map"><canvas width="360" height="360"></canvas></div>
      ${touch ? '<div class="stick"><i></i></div><button class="fly-btn" hidden>🚀<br>비행</button>' : ''}
      <p class="hud-hint">${touch ? '왼쪽 아래 조이스틱으로 이동 · 공격은 자동' : 'WASD·방향키: 이동 · 공격은 자동 · 드래그: 시점 회전 · 휠: 확대'}</p>
    </div>`,
  );
  const minimap = new Minimap(node.querySelector<HTMLCanvasElement>('.hud-map canvas')!);
  const stick = node.querySelector<HTMLElement>('.stick');
  if (stick) moveInput.bindStick(stick, stick.querySelector('i')!);
  const flyBtn = node.querySelector<HTMLElement>('.fly-btn');
  if (flyBtn) moveInput.bindFlyButton(flyBtn);
  const flightEl = node.querySelector<HTMLElement>('.hud-flight')!;
  const flightLabel = flightEl.querySelector<HTMLElement>('.label')!;
  const flightBar = flightEl.querySelector<HTMLElement>('i')!;
  const hintEl = node.querySelector<HTMLElement>('.hud-hint')!;
  let flightShown = false;

  const camBtn = node.querySelector<HTMLElement>('.camera')!;
  const toggleCam = () => {
    camBtn.textContent = cb.onToggleCamera() ? '🎥 가깝게' : '🎥 넓게';
  };
  on(node, '.camera', toggleCam);
  const partEls = new Map<string, SVGGElement>();
  node.querySelectorAll<SVGGElement>('.robot-fig .part').forEach((g) => partEls.set(g.dataset.part!, g));
  const partList = node.querySelector<HTMLElement>('.part-list')!;
  let lastParts = '';
  const shieldMeter = node.querySelector<HTMLElement>('.meter.shield')!;
  const shieldBar = shieldMeter.querySelector<HTMLElement>('i')!;
  const hpText = node.querySelector<HTMLElement>('.hp-text')!;
  const statusEl = node.querySelector<HTMLElement>('.hud-status')!;
  const objEl = node.querySelector<HTMLElement>('.objectives')!;
  const timeEl = node.querySelector<HTMLElement>('.time')!;
  const baseEl = node.querySelector<HTMLElement>('.hud-base')!;
  const baseBar = baseEl.querySelector<HTMLElement>('i')!;
  const progEl = node.querySelector<HTMLElement>('.hud-progress')!;
  const progBar = progEl.querySelector<HTMLElement>('i')!;
  const progLabel = progEl.querySelector<HTMLElement>('.label')!;
  const bossPanel = node.querySelector<HTMLElement>('.hud-boss')!;
  const bossName = bossPanel.querySelector<HTMLElement>('.boss-name')!;
  const bossHp = bossPanel.querySelector<HTMLElement>('.meter.hp i')!;
  const bossShield = bossPanel.querySelector<HTMLElement>('.meter.shield i')!;
  const toastEl = node.querySelector<HTMLElement>('.hud-toast')!;
  const pausedEl = node.querySelector<HTMLElement>('.paused-banner')!;
  const pauseBtn = node.querySelector<HTMLElement>('.pause')!;
  let toastId = 0;
  let toastTime = 0;
  let lastObjectives = '';
  let lastStatus = '';

  const setPaused = (p: boolean) => {
    pausedEl.hidden = !p;
    pauseBtn.textContent = p ? '▶' : '⏸';
  };
  on(node, '.pause', () => setPaused(cb.onTogglePause()));
  on(node, '.mute', (el) => {
    el.textContent = cb.onToggleMute() ? '🔇' : '🔊';
  });
  on(node, '.retreat', cb.onRetreat);
  // 키보드 단축키 (HUD가 사라지면 함께 해제)
  const onKey = (e: KeyboardEvent) => {
    if (!node.isConnected) {
      window.removeEventListener('keydown', onKey);
      return;
    }
    if (e.code === 'KeyP' || e.code === 'Escape') setPaused(cb.onTogglePause());
    if (e.code === 'KeyC') toggleCam();
  };
  window.addEventListener('keydown', onKey);

  return {
    setPaused,
    update(s, dt) {
      // 부위별 내구도: 로봇 그림의 색과 옆의 숫자 목록
      for (const pt of s.parts) {
        const g = partEls.get(pt.id);
        if (!g) continue;
        const ratio = pt.hp / pt.max;
        g.classList.toggle('broken', pt.hp <= 0);
        g.style.setProperty('--pc', partColor(ratio));
        g.style.filter = pt.flash > 0 ? `brightness(${1 + pt.flash * 0.9})` : '';
      }
      const parts = s.parts
        .map((pt) => `<li class="${pt.hp <= 0 ? 'broken' : ''}"><i style="background:${partColor(pt.hp / pt.max)}"></i>${pt.label}<b>${pt.hp <= 0 ? '파괴' : fmt(pt.hp)}</b></li>`)
        .join('');
      if (parts !== lastParts) partList.innerHTML = lastParts = parts;
      // TP-34 비행 게이지: 나는 중(남은 시간) / 재사용 대기 / 준비
      if (s.flight) {
        if (!flightShown) {
          flightShown = true;
          flightEl.hidden = false;
          if (flyBtn) flyBtn.hidden = false;
          if (!touch) hintEl.textContent += ' · Space 길게: 비행';
        }
        const f = s.flight;
        flightEl.classList.toggle('active', f.active);
        flightEl.classList.toggle('cooling', !f.active && f.cooldown > 0);
        if (f.active) {
          flightLabel.textContent = `🚀 비행 중 ${f.left.toFixed(1)}초`;
          flightBar.style.width = `${(f.left / f.duration) * 100}%`;
        } else if (f.cooldown > 0) {
          flightLabel.textContent = `비행 재사용 ${f.cooldown.toFixed(1)}초`;
          flightBar.style.width = `${(1 - f.cooldown / f.maxCooldown) * 100}%`;
        } else {
          flightLabel.textContent = touch ? '비행 준비 (🚀 버튼을 누르고 있기)' : '비행 준비 (Space 길게)';
          flightBar.style.width = '100%';
        }
      }
      shieldMeter.hidden = hpText.hidden = s.maxShield <= 0;
      if (s.maxShield > 0) {
        shieldBar.style.width = `${(s.shield / s.maxShield) * 100}%`;
        hpText.textContent = `실드 ${fmt(s.shield)} / ${s.maxShield}`;
      }
      const status = s.status.join(' · ');
      if (status !== lastStatus) statusEl.textContent = lastStatus = status;

      const objectives = s.objectives.map((o) => `<li class="${o.done ? 'done' : ''}">${o.done ? '✔' : '▸'} ${o.text}</li>`).join('');
      if (objectives !== lastObjectives) objEl.innerHTML = lastObjectives = objectives;
      const min = Math.floor(s.elapsed / 60);
      timeEl.textContent = `${min}:${String(Math.floor(s.elapsed % 60)).padStart(2, '0')}`;

      baseEl.hidden = !s.base;
      if (s.base) {
        const r = s.base.hp / s.base.maxHp;
        baseBar.style.width = `${r * 100}%`;
        baseBar.style.background = r > 0.5 ? 'var(--cyan)' : r > 0.25 ? 'var(--warn)' : 'var(--bad)';
      }
      progEl.hidden = !s.progress;
      if (s.progress) {
        progLabel.textContent = s.progress.label;
        progBar.style.width = `${s.progress.value * 100}%`;
      }

      bossPanel.hidden = !s.boss;
      if (s.boss) {
        bossName.textContent = `${s.boss.name}  ${fmt(s.boss.hp)} / ${fmt(s.boss.maxHp)}`;
        bossHp.style.width = `${(Math.max(0, s.boss.hp) / s.boss.maxHp) * 100}%`;
        bossShield.style.width = `${s.boss.maxShield ? (s.boss.shield / s.boss.maxShield) * 100 : 0}%`;
      }

      // 알림: 새 알림이 오면 4초 동안 보여 준다
      if (s.toast && s.toast.id !== toastId) {
        toastId = s.toast.id;
        toastTime = 4;
        toastEl.textContent = s.toast.text;
        toastEl.className = `hud-toast ${s.toast.kind}`;
        toastEl.hidden = false;
      }
      if (toastTime > 0) {
        toastTime -= dt;
        toastEl.style.opacity = String(Math.min(1, toastTime * 2));
        if (toastTime <= 0) toastEl.hidden = true;
      }

      minimap.draw(s.map, dt);
    },
  };
}

// ─── 결과 ───────────────────────────────────────────────

export function renderResult(
  root: HTMLElement,
  stage: StageDef,
  result: BattleResult,
  reward: { credits: number; rp: number },
  cb: { onRetry(): void; onNext: (() => void) | null; onStages(): void },
): void {
  const node = mount(
    root,
    `
    <div class="screen result">
      <section class="panel result-panel ${result.victory ? 'win' : 'lose'}">
        <span class="eyebrow">STAGE ${stage.id} · ${stage.name}</span>
        <h2>${result.victory ? '작전 성공' : result.reason ?? '작전 실패'}</h2>
        ${result.victory ? `<div class="big-stars">${stars(result.stars)}</div>` : ''}
        ${statList([
          [stage.mission.type === 'defend' ? '기지 내구도' : '남은 내구도', `${Math.round(result.hpRatio * 100)}%`],
          ['격파', `${result.kills}기`],
          ['탐사율', `${Math.round(result.explored * 100)}%`],
          ['작전 시간', `${Math.floor(result.time / 60)}분 ${Math.floor(result.time % 60)}초`],
          ['보상', `◆ ${fmt(reward.credits)} CR` + (reward.rp ? ` · ▲ ${reward.rp} RP` : '')],
          ...(result.salvage ? ([['회수한 보급품', `◆ ${fmt(result.salvage)} CR`]] as [string, string][]) : []),
        ])}
        ${result.victory ? '' : '<p class="lead">브리핑의 적 구성을 다시 보고 무장을 바꿔 보세요. 회수한 보급품은 실패해도 지급됩니다.</p>'}
      </section>
      <div class="actions">
        <button class="btn ghost stages">작전 목록</button>
        <button class="btn retry">격납고 (재정비)</button>
        ${cb.onNext ? '<button class="btn primary next">다음 작전 →</button>' : ''}
      </div>
    </div>`,
  );
  on(node, '.stages', cb.onStages);
  on(node, '.retry', cb.onRetry);
  if (cb.onNext) on(node, '.next', cb.onNext);
}
