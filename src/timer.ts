import { h } from './dom';
import * as sound from './sound';
import type { Task } from './store';

const KEY = 'tsumoru:timer';

interface TimerState { taskId: string; duration: number; endAt: number | null; remaining: number }

export interface TimerOptions {
  getTask: (id: string) => Task | undefined;
  projectName: (id: string) => string;
  soundOn: () => boolean;
  onComplete: (taskId: string) => void;
}

const fmt = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** 集中タイマー。状態は localStorage に保存し、再読み込みしても続きから数える */
export class FocusTimer {
  private state: TimerState | null = null;
  private el: HTMLDivElement | null = null;
  private timeEl: HTMLDivElement | null = null;
  private barEl: HTMLDivElement | null = null;
  private pauseBtn: HTMLButtonElement | null = null;
  private interval = 0;
  private wakeLock: { release: () => Promise<void> } | null = null;

  constructor(private opt: TimerOptions) {}

  get taskId(): string | null {
    return this.state?.taskId ?? null;
  }

  restore(): void {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as TimerState | null;
      if (!s || !this.opt.getTask(s.taskId)) return this.clear();
      this.state = s;
      if (s.endAt !== null && s.endAt <= Date.now()) return this.finish();
      this.open();
    } catch {
      this.clear();
    }
  }

  start(taskId: string, minutes: number): void {
    const duration = minutes * 60_000;
    this.state = { taskId, duration, endAt: Date.now() + duration, remaining: duration };
    this.persist();
    this.open();
  }

  cancel(): void {
    this.close();
    this.clear();
  }

  private remaining(): number {
    const s = this.state!;
    return s.endAt === null ? s.remaining : s.endAt - Date.now();
  }

  private togglePause(): void {
    const s = this.state;
    if (!s) return;
    if (s.endAt === null) s.endAt = Date.now() + s.remaining;
    else {
      s.remaining = s.endAt - Date.now();
      s.endAt = null;
    }
    this.persist();
    this.update();
  }

  private open(): void {
    const s = this.state!;
    const task = this.opt.getTask(s.taskId)!;
    this.close();
    this.timeEl = h('div', { class: 'focus-time' });
    this.barEl = h('div', { class: 'focus-bar-fill' });
    this.pauseBtn = h('button', { class: 'btn', onclick: () => this.togglePause() });
    this.el = h(
      'div',
      { class: 'focus', role: 'dialog', 'aria-label': '集中タイマー' },
      h('div', { class: 'focus-project' }, this.opt.projectName(task.projectId)),
      h('div', { class: 'focus-task' }, task.title),
      this.timeEl,
      h('div', { class: 'focus-bar' }, this.barEl),
      h(
        'div',
        { class: 'focus-actions' },
        this.pauseBtn,
        h('button', {
          class: 'btn ghost',
          onclick: () => {
            if (confirm('集中タイマーをやめますか？（タスクは残ります）')) this.cancel();
          },
        }, 'やめる'),
      ),
      h('p', { class: 'focus-note' }, '終わると、このタスクは崩れて積もります'),
    );
    document.body.append(this.el);
    this.update();
    this.interval = window.setInterval(() => this.update(), 250);
    void this.lockScreen();
  }

  private update(): void {
    if (!this.state || !this.timeEl) return;
    const left = this.remaining();
    if (left <= 0) return this.finish();
    const paused = this.state.endAt === null;
    this.timeEl.textContent = fmt(left);
    this.el!.classList.toggle('paused', paused);
    this.barEl!.style.transform = `scaleX(${1 - left / this.state.duration})`;
    this.pauseBtn!.textContent = paused ? '再開' : '一時停止';
    document.title = `${fmt(left)} · つもる`;
  }

  private finish(): void {
    const id = this.state?.taskId;
    this.close();
    if (this.opt.soundOn()) sound.chime();
    // 完了処理が終わるまで保存状態を残し、直後に閉じられても次回起動時に完了させる
    setTimeout(() => {
      this.clear();
      if (id && this.opt.getTask(id)) this.opt.onComplete(id);
    }, 350);
  }

  private close(): void {
    clearInterval(this.interval);
    this.el?.remove();
    this.el = null;
    this.timeEl = null;
    document.title = 'つもる';
    void this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
  }

  private clear(): void {
    this.state = null;
    localStorage.removeItem(KEY);
  }

  private persist(): void {
    localStorage.setItem(KEY, JSON.stringify(this.state));
  }

  private async lockScreen(): Promise<void> {
    try {
      const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
      this.wakeLock = (await nav.wakeLock?.request('screen')) ?? null;
    } catch {
      this.wakeLock = null;
    }
  }
}
