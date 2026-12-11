// 이동 입력: 키보드(WASD·방향키)와 휴대폰용 가상 조이스틱.
// 결과는 화면 기준 방향 (x: 오른쪽 +, y: 위쪽(앞) +), 길이 0~1.

const KEYS: Record<string, [number, number]> = {
  KeyW: [0, 1],
  ArrowUp: [0, 1],
  KeyS: [0, -1],
  ArrowDown: [0, -1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};

class MoveInput {
  private down = new Set<string>();
  /** 가상 조이스틱 입력 (손가락을 떼면 0) */
  private stick = { x: 0, y: 0 };
  /** 비행 버튼 (Space 또는 휴대폰 비행 버튼을 누르고 있는 동안 true) */
  private flyKey = false;
  private flyTouch = false;

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space') {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
        this.flyKey = true;
        e.preventDefault(); // 포커스된 버튼이 눌리거나 화면이 스크롤되지 않게
        return;
      }
      if (!(e.code in KEYS)) return;
      // 입력창에 쓰는 중이면 무시
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      this.down.add(e.code);
      e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.flyKey = false;
        e.preventDefault();
      }
      this.down.delete(e.code);
    });
    // 창을 벗어나면 눌린 키가 계속 눌린 채로 남지 않게 한다
    window.addEventListener('blur', () => this.clear());
  }

  /** 화면 기준 이동 방향 */
  get vector(): { x: number; y: number } {
    let x = this.stick.x;
    let y = this.stick.y;
    for (const code of this.down) {
      x += KEYS[code][0];
      y += KEYS[code][1];
    }
    const len = Math.hypot(x, y);
    if (len > 1) {
      x /= len;
      y /= len;
    }
    return { x, y };
  }

  /** 비행 버튼을 누르고 있는지 */
  get fly(): boolean {
    return this.flyKey || this.flyTouch;
  }

  clear(): void {
    this.down.clear();
    this.stick = { x: 0, y: 0 };
    this.flyKey = this.flyTouch = false;
  }

  /** 휴대폰 비행 버튼을 붙인다 (누르고 있는 동안 비행) */
  bindFlyButton(btn: HTMLElement): void {
    const on = (e: PointerEvent) => {
      this.flyTouch = true;
      btn.setPointerCapture(e.pointerId);
      e.preventDefault();
    };
    const off = () => {
      this.flyTouch = false;
    };
    btn.addEventListener('pointerdown', on);
    btn.addEventListener('pointerup', off);
    btn.addEventListener('pointercancel', off);
  }

  /** 가상 조이스틱을 붙인다 (전투 HUD가 만든 요소) */
  bindStick(base: HTMLElement, knob: HTMLElement): void {
    let id: number | null = null;
    const radius = () => base.clientWidth / 2;
    const move = (e: PointerEvent) => {
      const r = base.getBoundingClientRect();
      let dx = e.clientX - (r.left + r.width / 2);
      let dy = e.clientY - (r.top + r.height / 2);
      const len = Math.hypot(dx, dy);
      const max = radius();
      if (len > max) {
        dx = (dx / len) * max;
        dy = (dy / len) * max;
      }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      this.stick = { x: dx / max, y: -dy / max };
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      id = null;
      knob.style.transform = '';
      this.stick = { x: 0, y: 0 };
    };
    base.addEventListener('pointerdown', (e) => {
      id = e.pointerId;
      base.setPointerCapture(e.pointerId);
      move(e);
      e.preventDefault();
    });
    base.addEventListener('pointermove', (e) => {
      if (e.pointerId === id) move(e);
    });
    base.addEventListener('pointerup', end);
    base.addEventListener('pointercancel', end);
  }
}

export const moveInput = new MoveInput();
