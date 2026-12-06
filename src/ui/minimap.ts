import type { MapView, MarkerKind } from '../game/Battle';

// 전투 HUD의 미니맵. 가 본 곳의 지형과 알고 있는 목표·적을 그린다 (북쪽이 위).

const MARKER_STYLE: Record<MarkerKind, { color: string; size: number; shape: 'dot' | 'square' | 'diamond' | 'ring' | 'cross' }> = {
  enemy: { color: '#ff5a5a', size: 2.2, shape: 'dot' },
  boss: { color: '#c77dff', size: 4.5, shape: 'dot' },
  ping: { color: 'rgba(255, 90, 90, 0.55)', size: 3.5, shape: 'ring' },
  hq: { color: '#ff3b2f', size: 5.5, shape: 'square' },
  turret: { color: '#ff8a5a', size: 3, shape: 'square' },
  terminal: { color: '#ffd166', size: 4, shape: 'diamond' },
  'terminal-done': { color: '#6b7280', size: 3.5, shape: 'diamond' },
  base: { color: '#5ce1ff', size: 5.5, shape: 'square' },
  ally: { color: '#8ff0ff', size: 2.6, shape: 'dot' },
  extract: { color: '#3ddc84', size: 6, shape: 'ring' },
  repair: { color: '#3ddc84', size: 3, shape: 'cross' },
  cache: { color: '#ffc23d', size: 2.6, shape: 'square' },
};

export class Minimap {
  private ctx: CanvasRenderingContext2D;
  private terrain = document.createElement('canvas');
  private tctx: CanvasRenderingContext2D;
  private image: ImageData | null = null;
  private timer = 0;
  private t = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.tctx = this.terrain.getContext('2d')!;
  }

  /** 지형(안개)은 0.2초마다, 표시물은 매 프레임 다시 그린다 */
  draw(view: MapView, dt: number): void {
    this.t += dt;
    const { world } = view;
    const n = world.fogN;
    if (!this.image || this.image.width !== n) {
      this.terrain.width = this.terrain.height = n;
      this.image = this.tctx.createImageData(n, n);
      this.timer = 0;
    }
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = 0.2;
      const fog = world.fog;
      const colors = world.mapColors;
      const data = this.image.data;
      for (let i = 0; i < n * n; i++) {
        const f = fog[i] / 255;
        // 안 가 본 곳은 어두운 배경, 가 본 곳은 지형 색 (지금 보이는 곳이 더 밝다)
        const k = f <= 0 ? 0 : 0.45 + f * 0.55;
        data[i * 4] = 12 + colors[i * 3] * k;
        data[i * 4 + 1] = 16 + colors[i * 3 + 1] * k;
        data[i * 4 + 2] = 24 + colors[i * 3 + 2] * k;
        data[i * 4 + 3] = 255;
      }
      this.tctx.putImageData(this.image, 0, 0);
    }

    const ctx = this.ctx;
    const W = this.canvas.width;
    const scale = W / (world.size * 2);
    const px = (x: number) => (x + world.size) * scale;
    ctx.imageSmoothingEnabled = true;
    ctx.clearRect(0, 0, W, W);
    ctx.drawImage(this.terrain, 0, 0, W, W);

    // 목표 추정 범위
    if (view.hint) {
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = 'rgba(255, 80, 60, 0.9)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(px(view.hint.x), px(view.hint.z), view.hint.r * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 80, 60, 0.08)';
      ctx.fill();
      ctx.restore();
    }

    for (const m of view.markers) {
      const st = MARKER_STYLE[m.kind];
      const x = px(m.x);
      const y = px(m.z);
      const s = st.size * (W / 180);
      ctx.fillStyle = st.color;
      ctx.strokeStyle = st.color;
      ctx.lineWidth = 1.6;
      switch (st.shape) {
        case 'dot':
          ctx.beginPath();
          ctx.arc(x, y, s, 0, Math.PI * 2);
          ctx.fill();
          break;
        case 'square':
          ctx.fillRect(x - s, y - s, s * 2, s * 2);
          break;
        case 'diamond':
          ctx.beginPath();
          ctx.moveTo(x, y - s);
          ctx.lineTo(x + s, y);
          ctx.lineTo(x, y + s);
          ctx.lineTo(x - s, y);
          ctx.closePath();
          ctx.fill();
          break;
        case 'ring':
          ctx.beginPath();
          ctx.arc(x, y, s * (1 + 0.15 * Math.sin(this.t * 6)), 0, Math.PI * 2);
          ctx.stroke();
          break;
        case 'cross':
          ctx.fillRect(x - s, y - s * 0.35, s * 2, s * 0.7);
          ctx.fillRect(x - s * 0.35, y - s, s * 0.7, s * 2);
          break;
      }
    }

    // 향해야 할 곳
    if (view.objective) {
      const x = px(view.objective.x);
      const y = px(view.objective.z);
      ctx.strokeStyle = '#ffd166';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, (6 + 3 * Math.sin(this.t * 5)) * (W / 180), 0, Math.PI * 2);
      ctx.stroke();
    }

    // 로봇: 진행 방향을 가리키는 삼각형
    const r = view.robot;
    const rx = px(r.x);
    const ry = px(r.z);
    const s = 5.5 * (W / 180);
    ctx.save();
    ctx.translate(rx, ry);
    // 월드 yaw = atan2(x, z): 0이면 +z(남쪽, 화면 아래)
    ctx.rotate(-r.yaw + Math.PI);
    ctx.fillStyle = '#5ce1ff';
    ctx.strokeStyle = '#06222b';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, -s);
    ctx.lineTo(s * 0.75, s * 0.8);
    ctx.lineTo(-s * 0.75, s * 0.8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
