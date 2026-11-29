import Matter from 'matter-js';
import type { Grain } from './store';

export const FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Noto Sans CJK JP", "Yu Gothic", "Segoe UI", sans-serif';
export const FONT_SIZE = 15;
const STEP = 1000 / 60;
const INK = '#161616';
const FADED = '#cfcfcf';

interface Meta {
  ch: string;
  taskId: string;
  projectId: string;
  date: string;
  born: number;
  calm: number;
  grain?: Grain;
}
type LetterBody = Matter.Body & { meta: Meta };

export interface SpawnChar { ch: string; x: number; y: number }
export interface SpawnMeta { taskId: string; projectId: string; date: string }

export interface PileOptions {
  /** 新しく静止した文字。保存した Grain を返す */
  onSettle: (g: Omit<Grain, 'id'>) => Grain;
  onImpact: (strength: number) => void;
  /** 落下中の文字がなくなったとき */
  onIdle: () => void;
  /** 落下中の文字をまとめて着地させ、位置が変わったとき */
  onFlush: () => void;
}

/**
 * 文字の山。落下中の文字だけを動的ボディとして物理演算し、
 * 静止した文字は静的ボディに変えてオフスクリーンキャンバスへ焼き込む。
 * 落下がない間は描画ループを止めるので、山が大きくなっても負荷は増えにくい。
 */
export class Pile {
  width = 0;
  height = 0;
  private ctx: CanvasRenderingContext2D;
  private cache = document.createElement('canvas');
  private cctx: CanvasRenderingContext2D;
  private engine = Matter.Engine.create({ gravity: { x: 0, y: 1, scale: 0.0011 } });
  private bounds: Matter.Body[] = [];
  private statics: LetterBody[] = [];
  private dynamics = new Set<LetterBody>();
  private queue: { at: number; c: SpawnChar; m: SpawnMeta; g: Grain }[] = [];
  private dpr = 1;
  private cum = 0;
  private highlight: string | null = null;
  private raf = 0;
  private last = 0;
  private acc = 0;
  private silent = false;
  private shift: { from: number; start: number; dur: number } | null = null;
  private widths = new Map<string, number>();

  constructor(private canvas: HTMLCanvasElement, private opt: PileOptions) {
    this.ctx = canvas.getContext('2d')!;
    this.cctx = this.cache.getContext('2d')!;
    Matter.Events.on(this.engine, 'collisionStart', (e) => {
      if (this.silent) return;
      let max = 0;
      for (const p of e.pairs) {
        for (const b of [p.bodyA, p.bodyB]) if (!b.isStatic && (b as LetterBody).meta) max = Math.max(max, b.speed);
      }
      if (max > 1.4) this.opt.onImpact(Math.min(1, max / 7));
    });
  }

  get busy(): boolean {
    return this.dynamics.size > 0 || this.queue.length > 0;
  }

  get sunk(): number {
    return this.cum;
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const c of [this.canvas, this.cache]) {
      c.width = Math.round(width * this.dpr);
      c.height = Math.round(height * this.dpr);
    }
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    const t = 60;
    this.bounds = [
      Matter.Bodies.rectangle(width / 2, height + t / 2, width * 3, t, { isStatic: true, friction: 1 }),
      Matter.Bodies.rectangle(-t / 2, height / 2 - 2000, t, height + 4000, { isStatic: true }),
      Matter.Bodies.rectangle(width + t / 2, height / 2 - 2000, t, height + 4000, { isStatic: true }),
    ];
  }

  /** 表示する山を入れ替える。highlight を指定すると、その日の文字だけ濃く描く */
  load(grains: Grain[], sunk: number, highlight: string | null): void {
    this.flush();
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.shift = null;
    Matter.Composite.clear(this.engine.world, false, true);
    Matter.Composite.add(this.engine.world, this.bounds);
    this.statics = [];
    this.cum = sunk;
    this.highlight = highlight;
    for (const g of grains) {
      if (g.x === null || g.h === null) continue;
      const y = this.height - (g.h - sunk);
      if (y - FONT_SIZE > this.height) continue;
      const b = this.makeBody(g.ch, g.x * this.width, y, g.a, true, {
        ch: g.ch, taskId: g.taskId, projectId: g.projectId, date: g.date, born: 0, calm: 0, grain: g,
      });
      this.statics.push(b);
    }
    this.redrawCache();
    this.draw(performance.now());
  }

  /** タスクの文字を1文字ずつ時間差で物理世界に放つ */
  spawn(chars: SpawnChar[], meta: SpawnMeta, stagger = 28): void {
    const now = performance.now();
    // 先に未配置として記録しておき、落下中に閉じても文字が失われないようにする
    chars.forEach((c, i) => {
      const g = this.opt.onSettle({ ...meta, ch: c.ch, x: null, h: null, a: 0 });
      this.queue.push({ at: now + i * stagger, c, m: meta, g });
    });
    this.start();
  }

  /** 未配置の文字（インポート・サンプル）を、画面に出さずに上から落として配置する */
  settleSync(grains: Grain[]): void {
    this.silent = true;
    const batch = 40;
    for (let i = 0; i < grains.length; i += batch) {
      for (const g of grains.slice(i, i + batch)) {
        const x = this.width * (0.2 + 0.6 * ((Math.random() + Math.random() + Math.random()) / 3));
        const b = this.makeBody(g.ch, x, -20 - Math.random() * 260, Math.random() * 6, false, {
          ch: g.ch, taskId: g.taskId, projectId: g.projectId, date: g.date, born: 0, calm: 0, grain: g,
        });
        Matter.Body.setAngularVelocity(b, (Math.random() - 0.5) * 0.1);
        this.dynamics.add(b);
      }
      this.runSync(900);
      for (const b of [...this.dynamics]) this.settle(b);
    }
    this.silent = false;
    this.redrawCache();
    this.draw(performance.now());
  }

  /** 落下中の文字をすぐに着地させる（画面切替の前に呼ぶ） */
  flush(): void {
    if (!this.busy) return;
    this.silent = true;
    for (const q of this.queue.splice(0)) this.addDynamic(q.c, q.m, q.g);
    this.runSync(360);
    for (const b of [...this.dynamics]) this.settle(b, true);
    this.silent = false;
    this.redrawCache();
    this.opt.onFlush();
  }

  removeTask(taskId: string): void {
    this.queue = this.queue.filter((q) => q.m.taskId !== taskId);
    for (const b of [...this.dynamics]) if (b.meta.taskId === taskId) this.removeBody(b);
    this.statics = this.statics.filter((b) => {
      if (b.meta.taskId !== taskId) return true;
      Matter.Composite.remove(this.engine.world, b);
      return false;
    });
    this.redrawCache();
    this.draw(performance.now());
  }

  /** 山の最も高い位置（地面からの px） */
  topHeight(): number {
    let top = 0;
    for (const b of this.statics) top = Math.max(top, this.height - b.bounds.min.y);
    return top;
  }

  /** 山全体を沈める。見た目はゆっくり下がる */
  sinkBy(amount: number): void {
    this.cum += amount;
    this.statics = this.statics.filter((b) => {
      Matter.Body.setPosition(b, { x: b.position.x, y: b.position.y + amount });
      if (b.bounds.min.y > this.height) {
        Matter.Composite.remove(this.engine.world, b);
        return false;
      }
      return true;
    });
    this.redrawCache();
    this.shift = { from: -amount, start: performance.now(), dur: 1600 };
    this.start();
  }

  private measure(ch: string): number {
    let w = this.widths.get(ch);
    if (w === undefined) {
      this.cctx.font = `300 ${FONT_SIZE}px ${FONT_FAMILY}`;
      w = this.cctx.measureText(ch).width;
      this.widths.set(ch, w);
    }
    return w;
  }

  private makeBody(ch: string, x: number, y: number, angle: number, isStatic: boolean, meta: Meta): LetterBody {
    const w = Math.max(this.measure(ch) * 0.96, FONT_SIZE * 0.34);
    const hgt = FONT_SIZE * 0.82;
    const b = Matter.Bodies.rectangle(x, y, w, hgt, {
      angle,
      isStatic,
      friction: 0.95,
      frictionStatic: 2,
      frictionAir: 0.014,
      restitution: 0,
      density: 0.0015,
      slop: 0.03,
    }) as LetterBody;
    b.meta = meta;
    Matter.Composite.add(this.engine.world, b);
    return b;
  }

  private addDynamic(c: SpawnChar, m: SpawnMeta, grain: Grain): void {
    const b = this.makeBody(c.ch, c.x, c.y, 0, false, { ...m, ch: c.ch, born: performance.now(), calm: 0, grain });
    const toCenter = (this.width / 2 - c.x) / this.width;
    Matter.Body.setVelocity(b, { x: (Math.random() - 0.5) * 1.2 + toCenter * 3, y: -0.4 - Math.random() * 1.4 });
    Matter.Body.setAngularVelocity(b, (Math.random() - 0.5) * 0.12);
    this.dynamics.add(b);
  }

  private removeBody(b: LetterBody): void {
    this.dynamics.delete(b);
    Matter.Composite.remove(this.engine.world, b);
  }

  private settle(b: LetterBody, forced = false): void {
    this.dynamics.delete(b);
    const inside = b.position.y < this.height + 10 && b.position.x > -10 && b.position.x < this.width + 10;
    const airborne = forced && b.speed > 0.5;
    if (!inside || airborne) {
      // 画面外へ出た／着地しきれなかった文字は未配置に戻し、次回表示時に配置し直す
      Matter.Composite.remove(this.engine.world, b);
      if (b.meta.grain) {
        b.meta.grain.x = null;
        b.meta.grain.h = null;
      } else if (inside) {
        b.meta.grain = this.opt.onSettle({ ...this.base(b), x: null, h: null, a: 0 });
      }
      return;
    }
    Matter.Body.setStatic(b, true);
    this.statics.push(b);
    const pos = { x: b.position.x / this.width, h: this.height - b.position.y + this.cum, a: b.angle % (Math.PI * 2) };
    if (b.meta.grain) Object.assign(b.meta.grain, pos);
    else b.meta.grain = this.opt.onSettle({ ...this.base(b), ...pos });
    this.drawLetter(this.cctx, b, this.color(b.meta));
  }

  private base(b: LetterBody) {
    return { projectId: b.meta.projectId, taskId: b.meta.taskId, ch: b.meta.ch, date: b.meta.date };
  }

  private checkSettle(now: number): void {
    for (const b of this.dynamics) {
      if (b.position.y > this.height + 200) {
        this.settle(b);
        continue;
      }
      const calm = b.speed < 0.12 && Math.abs(b.angularVelocity) < 0.01;
      b.meta.calm = calm ? b.meta.calm + 1 : 0;
      if (b.meta.calm >= 14 || now - b.meta.born > 12000) this.settle(b);
    }
  }

  private runSync(maxSteps: number): void {
    let t = 0;
    for (let i = 0; i < maxSteps && this.dynamics.size; i++) {
      Matter.Engine.update(this.engine, STEP);
      t += STEP;
      this.checkSettle(t);
    }
  }

  private start(): void {
    if (this.raf) return;
    this.last = performance.now();
    this.acc = 0;
    this.raf = requestAnimationFrame(this.loop);
  }

  private loop = (now: number): void => {
    while (this.queue.length && this.queue[0].at <= now) {
      const q = this.queue.shift()!;
      this.addDynamic(q.c, q.m, q.g);
    }
    this.acc += Math.min(now - this.last, 100);
    this.last = now;
    let steps = 0;
    while (this.acc >= STEP && steps < 4) {
      Matter.Engine.update(this.engine, STEP);
      this.acc -= STEP;
      steps++;
      this.checkSettle(now);
    }
    if (steps === 4) this.acc = 0;
    if (this.shift && now - this.shift.start >= this.shift.dur) this.shift = null;
    this.draw(now);
    if (this.busy || this.shift) {
      this.raf = requestAnimationFrame(this.loop);
    } else {
      this.raf = 0;
      this.opt.onIdle();
    }
  };

  private color(m: Meta): string {
    return !this.highlight || m.date === this.highlight ? INK : FADED;
  }

  private drawLetter(ctx: CanvasRenderingContext2D, b: LetterBody, color: string): void {
    ctx.save();
    ctx.translate(b.position.x, b.position.y);
    ctx.rotate(b.angle);
    ctx.fillStyle = color;
    ctx.fillText(b.meta.ch, 0, 0.5);
    ctx.restore();
  }

  private prep(ctx: CanvasRenderingContext2D): void {
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.font = `300 ${FONT_SIZE}px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
  }

  private redrawCache(): void {
    const c = this.cctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.cache.width, this.cache.height);
    this.prep(c);
    for (const b of this.statics) this.drawLetter(c, b, this.color(b.meta));
  }

  private draw(now: number): void {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    let offset = 0;
    if (this.shift) {
      const t = Math.min(1, (now - this.shift.start) / this.shift.dur);
      const ease = 1 - Math.pow(1 - t, 3);
      offset = this.shift.from * (1 - ease);
    }
    ctx.drawImage(this.cache, 0, Math.round(offset * this.dpr));
    this.prep(ctx);
    for (const b of this.dynamics) this.drawLetter(ctx, b, INK);
  }
}
