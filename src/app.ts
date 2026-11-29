import { addDays, dayKey, formatDay, parseKey, weekdays } from './date';
import { h, icon } from './dom';
import { FONT_SIZE, Pile, type SpawnChar } from './physics';
import * as sound from './sound';
import * as store from './store';
import type { AppData, Grain, Task } from './store';
import { graphemes } from './text';
import { FocusTimer } from './timer';

/** 山がこの高さ（描画領域に対する比率）を超えたら、全体を沈めて上を空ける */
const SINK_AT = 0.42;
const SINK_TO = 0.3;

export class App {
  private data: AppData;
  private today = dayKey();
  private viewDate = this.today;
  private pile: Pile;
  private timer: FocusTimer;
  private saveTimer = 0;
  private dirty = false;
  private toastTimer = 0;

  private dateBtn = h('button', { class: 'date', 'aria-label': 'カレンダーを開く' });
  private todayLink = h('button', { class: 'today-link' }, '今日へ');
  private prevBtn = h('button', { class: 'arrow', 'aria-label': '前の日' }, icon('prev'));
  private nextBtn = h('button', { class: 'arrow', 'aria-label': '次の日' }, icon('next'));
  private nav = h('nav', { class: 'projects', 'aria-label': 'プロジェクト' });
  private list = h('main', { class: 'list' });
  private canvas = h('canvas', { class: 'pile', 'aria-hidden': 'true' });
  private footer = h('footer', { class: 'bar' });
  private toastEl = h('div', { class: 'toast', role: 'status' });

  constructor(private root: HTMLElement) {
    this.data = store.load();
    this.pile = new Pile(this.canvas, {
      onSettle: (g) => {
        const grain: Grain = { id: store.uid(), ...g };
        this.data.grains.push(grain);
        this.scheduleSave();
        return grain;
      },
      onImpact: (s) => {
        if (this.data.settings.sound) sound.tick(s);
      },
      onIdle: () => {
        this.scheduleSave();
        this.checkSink();
      },
      onFlush: () => this.scheduleSave(),
    });
    this.timer = new FocusTimer({
      getTask: (id) => this.data.tasks.find((t) => t.id === id && !t.done),
      projectName: (id) => this.data.projects.find((p) => p.id === id)?.name ?? '',
      soundOn: () => this.data.settings.sound,
      onComplete: (id) => this.completeTask(id),
    });
    this.build();
    this.render();
    this.layout();
    new ResizeObserver(() => this.onResize()).observe(this.root);
    setInterval(() => this.checkDayChange(), 30_000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.flushSave();
      else this.checkDayChange();
    });
    window.addEventListener('pagehide', () => this.flushSave());
    document.addEventListener('pointerdown', () => sound.unlock(), { once: true });
    this.timer.restore();
  }

  // ---------- 状態 ----------

  private get project() {
    return this.data.projects.find((p) => p.id === this.data.ui.projectId) ?? this.data.projects[0];
  }

  private get live(): boolean {
    return this.viewDate === this.today;
  }

  private openTasks(): Task[] {
    const pid = this.project.id;
    return this.data.tasks
      .filter((t) => t.projectId === pid && !t.done && (!this.data.ui.todayOnly || t.today))
      .sort((a, b) => a.order - b.order);
  }

  private nextOrder(projectId: string): number {
    return Math.max(-1, ...this.data.tasks.filter((t) => t.projectId === projectId).map((t) => t.order)) + 1;
  }

  private scheduleSave(): void {
    this.dirty = true;
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.saveNow(), 250);
  }

  private flushSave(): void {
    if (this.dirty) this.saveNow();
  }

  private saveNow(): void {
    clearTimeout(this.saveTimer);
    this.dirty = false;
    if (!store.save(this.data)) this.toast('保存できませんでした（ブラウザの保存容量を確認してください）');
  }

  private commit(): void {
    this.scheduleSave();
    this.render();
  }

  private checkDayChange(): void {
    const now = dayKey();
    if (now === this.today) return;
    const wasLive = this.live;
    this.today = now;
    if (wasLive) this.viewDate = now;
    this.render();
    this.refreshPile();
  }

  // ---------- 骨組み ----------

  private build(): void {
    this.prevBtn.onclick = () => this.go(addDays(this.viewDate, -1));
    this.nextBtn.onclick = () => this.go(addDays(this.viewDate, 1));
    this.todayLink.onclick = () => this.go(this.today);
    this.dateBtn.onclick = () => this.openCalendar();
    this.root.replaceChildren(
      h('header', { class: 'top' }, this.prevBtn, h('div', { class: 'date-wrap' }, this.dateBtn, this.todayLink), this.nextBtn),
      this.nav,
      this.list,
      this.canvas,
      this.footer,
      this.toastEl,
    );
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') document.querySelector<HTMLElement>('.sheet-backdrop')?.click();
    });
  }

  private resizeTimer = 0;
  private lastSize = { w: 0, h: 0 };

  private onResize(): void {
    clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => {
      const w = this.root.clientWidth;
      const hh = this.footer.offsetTop;
      const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement;
      // スマホのキーボード表示による高さ変化では山を組み直さない
      if (w === this.lastSize.w && (hh === this.lastSize.h || typing)) return;
      this.layout();
    }, 150);
  }

  private layout(): void {
    this.lastSize = { w: this.root.clientWidth, h: this.footer.offsetTop };
    this.pile.flush();
    this.pile.resize(this.lastSize.w, this.lastSize.h);
    this.refreshPile();
  }

  private refreshPile(): void {
    const pid = this.project.id;
    if (this.live) {
      const grains = this.data.grains.filter((g) => g.projectId === pid);
      this.pile.load(grains, store.sinkTotal(this.data, pid), null);
      const pending = grains.filter((g) => g.x === null || g.h === null).sort((a, b) => a.date.localeCompare(b.date));
      if (pending.length) {
        this.pile.settleSync(pending);
        this.scheduleSave();
        this.checkSink();
      }
    } else {
      const d = this.viewDate;
      const grains = this.data.grains.filter((g) => g.projectId === pid && g.date <= d);
      this.pile.load(grains, store.sinkTotal(this.data, pid, d), d);
    }
  }

  private checkSink(): void {
    if (!this.live || this.pile.busy) return;
    const H = this.pile.height;
    const top = this.pile.topHeight();
    if (top <= H * SINK_AT) return;
    const amount = Math.round(top - H * SINK_TO);
    this.data.sinks.push({ projectId: this.project.id, date: this.today, amount });
    this.pile.sinkBy(amount);
    this.scheduleSave();
  }

  private go(date: string): void {
    if (date > this.today) return;
    this.pile.flush();
    this.viewDate = date;
    this.render();
    this.refreshPile();
  }

  private selectProject(id: string): void {
    if (id === this.data.ui.projectId) return;
    this.pile.flush();
    this.data.ui.projectId = id;
    this.commit();
    this.refreshPile();
  }

  // ---------- 描画 ----------

  private render(): void {
    this.renderHeader();
    this.renderNav();
    this.renderList();
    this.renderFooter();
  }

  private renderHeader(): void {
    this.dateBtn.textContent = formatDay(this.viewDate);
    this.todayLink.hidden = this.live;
    this.nextBtn.disabled = this.live;
  }

  private renderNav(): void {
    this.nav.replaceChildren(
      ...this.data.projects.map((p) =>
        h('button', {
          class: p.id === this.project.id ? 'tab active' : 'tab',
          'aria-pressed': String(p.id === this.project.id),
          onclick: () => this.selectProject(p.id),
        }, p.name),
      ),
      h('button', { class: 'tab add', 'aria-label': 'プロジェクトを追加', onclick: () => this.promptProject() }, icon('plus', 14)),
    );
    this.nav.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private renderList(): void {
    const focused = document.activeElement?.classList.contains('add-input');
    if (!this.live) return this.renderHistory();
    const tasks = this.openTasks();
    const ul = h('ul', { class: 'tasks' }, ...tasks.map((t) => this.taskRow(t)));
    const input = h('input', {
      class: 'add-input',
      type: 'text',
      placeholder: this.data.ui.todayOnly ? '今日やることを追加' : 'タスクを追加',
      enterKeyHint: 'done',
      'aria-label': 'タスクを追加',
    });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      const title = input.value.trim();
      if (!title) return;
      this.addTasks([title]);
      this.list.querySelector<HTMLInputElement>('.add-input')?.focus();
    });
    ul.append(h('li', { class: 'task adder' }, h('span', { class: 'check ghost' }), input));
    const notes: Node[] = [];
    if (tasks.length === 0) {
      if (this.data.ui.todayOnly) {
        notes.push(h('p', { class: 'hint' }, '今日やることはまだありません。'));
        const pid = this.project.id;
        const doneToday = this.data.tasks.filter((t) => t.projectId === pid && t.done && t.doneDate === this.today);
        const chars = this.data.grains.filter((g) => g.projectId === pid && g.date === this.today).length;
        notes.push(
          h('p', { class: 'hint' }, doneToday.length ? `今日は ${doneToday.length}件・${chars}文字 積もりました。` : '「すべて」から選ぶか、下に書き足してください。'),
        );
      } else {
        notes.push(h('p', { class: 'hint' }, 'タスクはありません。'));
      }
    }
    const scroll = this.list.scrollTop;
    this.list.replaceChildren(ul, ...notes);
    this.list.scrollTop = scroll;
    if (focused) input.focus();
  }

  private renderHistory(): void {
    const pid = this.project.id;
    const done = this.data.tasks
      .filter((t) => t.projectId === pid && t.done && t.doneDate === this.viewDate)
      .sort((a, b) => (a.doneAt ?? 0) - (b.doneAt ?? 0));
    const count = this.data.grains.filter((g) => g.projectId === pid && g.date === this.viewDate).length;
    this.list.replaceChildren(
      h('p', { class: 'history-head' }, done.length ? `この日に積もったもの　${done.length}件・${count}文字` : 'この日に積もったものはありません'),
      h(
        'ul',
        { class: 'tasks' },
        ...done.map((t) =>
          h('li', { class: 'task done' },
            h('span', { class: 'check filled' }),
            h('button', { class: 'title', onclick: () => this.openDoneSheet(t) }, t.title),
            h('span', { class: 'time' }, t.doneAt ? new Date(t.doneAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) : ''),
          ),
        ),
      ),
    );
  }

  private taskRow(t: Task): HTMLLIElement {
    const handle = h('button', { class: 'handle', 'aria-label': '並び替え' }, icon('handle', 16));
    const li = h(
      'li',
      { class: 'task', 'data-id': t.id },
      h('button', { class: 'check', 'aria-label': `「${t.title}」を完了`, onclick: () => this.completeTask(t.id) }),
      h('button', { class: 'title', onclick: () => this.openTaskSheet(t) }, t.title),
      !this.data.ui.todayOnly && t.today ? h('span', { class: 'mark' }, '今日') : null,
      this.timer.taskId === t.id ? h('span', { class: 'mark' }, '集中中') : null,
      handle,
    );
    handle.addEventListener('pointerdown', (e) => this.startDrag(e, li, handle));
    return li;
  }

  private renderFooter(): void {
    const seg = (label: string, todayOnly: boolean) =>
      h('button', {
        class: this.data.ui.todayOnly === todayOnly ? 'seg on' : 'seg',
        'aria-pressed': String(this.data.ui.todayOnly === todayOnly),
        disabled: !this.live,
        onclick: () => {
          this.data.ui.todayOnly = todayOnly;
          this.commit();
        },
      }, label);
    this.footer.replaceChildren(
      h('div', { class: 'segmented', role: 'group', 'aria-label': '表示' }, seg('今日', true), seg('すべて', false)),
      h('div', { class: 'bar-actions' },
        h('button', { class: 'bar-btn', onclick: () => this.openPresetSheet(), disabled: !this.live }, icon('layers'), h('span', {}, '工程')),
        h('button', { class: 'bar-btn', onclick: () => this.openSettings() }, icon('settings'), h('span', {}, '設定')),
      ),
    );
  }

  // ---------- 操作 ----------

  private addTasks(titles: string[], projectId = this.project.id, today = this.data.ui.todayOnly): void {
    let order = this.nextOrder(projectId);
    for (const title of titles) this.data.tasks.push(store.makeTask(projectId, title, order++, today));
    this.commit();
  }

  completeTask(id: string): void {
    const t = this.data.tasks.find((x) => x.id === id);
    if (!t || t.done) return;
    if (!this.live || t.projectId !== this.project.id) {
      this.pile.flush();
      this.viewDate = this.today;
      this.data.ui.projectId = t.projectId;
      this.render();
      this.refreshPile();
      requestAnimationFrame(() => this.completeTask(id));
      return;
    }
    if (this.timer.taskId === id) this.timer.cancel();
    const row = this.list.querySelector<HTMLLIElement>(`li[data-id="${id}"]`);
    const titleEl = row?.querySelector<HTMLElement>('.title');
    const chars = titleEl ? this.charPositions(titleEl) : this.fallbackPositions(t.title);
    t.done = true;
    t.doneAt = Date.now();
    t.doneDate = this.today;
    this.scheduleSave();
    this.pile.spawn(chars, { taskId: t.id, projectId: t.projectId, date: t.doneDate });
    if (this.data.settings.sound) sound.release();
    if (this.data.settings.haptics && navigator.userActivation?.hasBeenActive) navigator.vibrate?.(8);
    if (row) {
      row.classList.add('crumbling');
      row.style.height = `${row.offsetHeight}px`;
      requestAnimationFrame(() => row.classList.add('collapse'));
      setTimeout(() => this.renderList(), 420);
    } else this.renderList();
    this.toast('積もりました', { label: '元に戻す', run: () => this.uncomplete(id) });
  }

  private uncomplete(id: string): void {
    const t = this.data.tasks.find((x) => x.id === id);
    if (!t) return;
    t.done = false;
    t.doneAt = null;
    t.doneDate = null;
    this.data.grains = this.data.grains.filter((g) => g.taskId !== id);
    this.pile.removeTask(id);
    this.commit();
    if (!this.live) this.refreshPile();
  }

  /** タイトルの各文字の位置（キャンバス座標）を測る */
  private charPositions(el: HTMLElement): SpawnChar[] {
    const node = el.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE) return this.fallbackPositions(el.textContent ?? '');
    const c = this.canvas.getBoundingClientRect();
    const range = document.createRange();
    const out: SpawnChar[] = [];
    for (const g of graphemes(node.textContent ?? '')) {
      if (!g.s.trim()) continue;
      range.setStart(node, g.i);
      range.setEnd(node, g.i + g.s.length);
      const r = range.getBoundingClientRect();
      if (!r.width) continue;
      out.push({ ch: g.s, x: r.left + r.width / 2 - c.left, y: r.top + r.height / 2 - c.top });
    }
    return out;
  }

  private fallbackPositions(title: string): SpawnChar[] {
    const out: SpawnChar[] = [];
    let x = 44;
    let y = 90;
    for (const g of graphemes(title)) {
      if (g.s.trim()) out.push({ ch: g.s, x, y });
      x += FONT_SIZE * 0.9;
      if (x > this.pile.width - 30) {
        x = 44;
        y += FONT_SIZE * 1.6;
      }
    }
    return out;
  }

  private startDrag(e: PointerEvent, li: HTMLLIElement, handle: HTMLElement): void {
    e.preventDefault();
    const ul = li.parentElement!;
    handle.setPointerCapture(e.pointerId);
    li.classList.add('dragging');
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const rows = [...ul.querySelectorAll<HTMLLIElement>('li[data-id]')];
      for (const r of rows) {
        if (r === li) continue;
        const b = r.getBoundingClientRect();
        if (ev.clientY < b.top || ev.clientY > b.bottom) continue;
        if (ev.clientY < b.top + b.height / 2) r.before(li);
        else r.after(li);
        break;
      }
      const lb = this.list.getBoundingClientRect();
      if (ev.clientY < lb.top + 30) this.list.scrollTop -= 8;
      if (ev.clientY > lb.bottom - 30) this.list.scrollTop += 8;
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      li.classList.remove('dragging');
      const ids = [...ul.querySelectorAll<HTMLLIElement>('li[data-id]')].map((r) => r.dataset.id!);
      const tasks = ids.map((id) => this.data.tasks.find((t) => t.id === id)!).filter(Boolean);
      const orders = tasks.map((t) => t.order).sort((a, b) => a - b);
      tasks.forEach((t, i) => (t.order = orders[i]));
      this.scheduleSave();
    };
    // 行を動かすとポインターキャプチャが外れるため window で受ける
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  private toast(message: string, action?: { label: string; run: () => void }): void {
    clearTimeout(this.toastTimer);
    this.toastEl.replaceChildren(
      h('span', {}, message),
      action
        ? h('button', {
            onclick: () => {
              this.toastEl.classList.remove('show');
              action.run();
            },
          }, action.label)
        : '',
    );
    this.toastEl.classList.add('show');
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('show'), 5000);
  }

  // ---------- シート ----------

  private sheet(title: string, body: (close: () => void) => (Node | string | null)[]): () => void {
    const panel = h('div', { class: 'sheet', role: 'dialog', 'aria-label': title });
    const backdrop = h('div', { class: 'sheet-backdrop' }, panel);
    const close = () => {
      backdrop.classList.add('closing');
      setTimeout(() => backdrop.remove(), 200);
    };
    backdrop.addEventListener('click', (e) => e.target === backdrop && close());
    panel.append(
      h('div', { class: 'sheet-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', 'aria-label': '閉じる', onclick: close }, icon('close'))),
      ...body(close).filter((n): n is Node | string => n !== null),
    );
    document.body.append(backdrop);
    return close;
  }

  private projectSelect(value: string, onchange: (id: string) => void): HTMLSelectElement {
    const sel = h('select', { class: 'select' }, ...this.data.projects.map((p) => h('option', { value: p.id, selected: p.id === value }, p.name)));
    sel.onchange = () => onchange(sel.value);
    return sel;
  }

  private toggle(label: string, checked: boolean, onchange: (v: boolean) => void): HTMLLabelElement {
    const input = h('input', { type: 'checkbox', checked });
    input.onchange = () => onchange(input.checked);
    return h('label', { class: 'toggle' }, h('span', {}, label), input, h('span', { class: 'switch', 'aria-hidden': 'true' }));
  }

  private openTaskSheet(t: Task): void {
    this.sheet('タスク', (close) => {
      const title = h('textarea', { class: 'field title-field', rows: 2, value: t.title, 'aria-label': 'タスク名' });
      title.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          title.blur();
        }
      });
      title.onchange = () => {
        const v = title.value.replace(/\s+/g, ' ').trim();
        if (v) t.title = v;
        this.commit();
      };
      return [
        title,
        h('div', { class: 'row' }, h('span', { class: 'label' }, 'プロジェクト'), this.projectSelect(t.projectId, (id) => {
          t.projectId = id;
          t.order = this.nextOrder(id);
          this.commit();
        })),
        this.toggle('今日やる', t.today, (v) => {
          t.today = v;
          this.commit();
        }),
        h('div', { class: 'actions' },
          h('button', {
            class: 'btn',
            onclick: () => {
              close();
              this.timer.start(t.id, this.data.settings.timerMinutes);
              this.renderList();
            },
          }, `集中タイマー ${this.data.settings.timerMinutes}分`),
          h('button', {
            class: 'btn ghost',
            onclick: () => {
              close();
              this.completeTask(t.id);
            },
          }, '完了にする'),
          h('button', {
            class: 'btn ghost subtle',
            onclick: () => {
              if (!confirm(`「${t.title}」を削除しますか？`)) return;
              this.data.tasks = this.data.tasks.filter((x) => x.id !== t.id);
              if (this.timer.taskId === t.id) this.timer.cancel();
              close();
              this.commit();
            },
          }, '削除'),
        ),
      ];
    });
  }

  private openDoneSheet(t: Task): void {
    this.sheet('積もったタスク', (close) => [
      h('p', { class: 'sheet-title' }, t.title),
      h('p', { class: 'muted' }, `${t.doneDate ? formatDay(t.doneDate) : ''}に完了`),
      h('div', { class: 'actions' },
        h('button', {
          class: 'btn ghost',
          onclick: () => {
            if (!confirm('未完了に戻すと、このタスクの文字は山から取り除かれます。よろしいですか？')) return;
            close();
            this.uncomplete(t.id);
          },
        }, '未完了に戻す'),
      ),
    ]);
  }

  private openCalendar(): void {
    let month = parseKey(this.viewDate);
    month.setDate(1);
    const pid = this.project.id;
    const counts = new Map<string, number>();
    for (const g of this.data.grains) if (g.projectId === pid) counts.set(g.date, (counts.get(g.date) ?? 0) + 1);
    const grid = h('div', { class: 'cal-grid' });
    const label = h('span', { class: 'cal-label' });
    let closeSheet = () => {};
    const draw = () => {
      label.textContent = `${month.getFullYear()}年${month.getMonth() + 1}月`;
      const cells: Node[] = weekdays.map((d) => h('span', { class: 'cal-wd' }, d));
      const first = month.getDay();
      for (let i = 0; i < first; i++) cells.push(h('span', {}));
      const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
      for (let d = 1; d <= days; d++) {
        const key = dayKey(new Date(month.getFullYear(), month.getMonth(), d));
        const n = counts.get(key) ?? 0;
        const size = n ? Math.min(9, 3 + Math.log2(n + 1)) : 0;
        cells.push(
          h('button', {
            class: ['cal-day', key === this.viewDate ? 'sel' : '', key === this.today ? 'today' : ''].join(' '),
            disabled: key > this.today,
            onclick: () => {
              closeSheet();
              this.go(key);
            },
          },
          h('span', {}, String(d)),
          h('i', { style: `width:${size}px;height:${size}px` })),
        );
      }
      grid.replaceChildren(...cells);
    };
    const shift = (n: number) => {
      month = new Date(month.getFullYear(), month.getMonth() + n, 1);
      draw();
    };
    closeSheet = this.sheet(`積もった日 — ${this.project.name}`, () => [
      h('div', { class: 'cal-head' },
        h('button', { class: 'arrow', 'aria-label': '前の月', onclick: () => shift(-1) }, icon('prev')),
        label,
        h('button', { class: 'arrow', 'aria-label': '次の月', onclick: () => shift(1) }, icon('next'))),
      grid,
      h('p', { class: 'muted small' }, '点の大きさは、その日に積もった文字の量です。'),
    ]);
    draw();
  }

  private openPresetSheet(): void {
    const presets = this.data.presets;
    if (!presets.length) {
      this.toast('プリセットがありません。設定から追加できます');
      return;
    }
    let presetId = presets[0].id;
    let projectId = this.data.projects.find((p) => p.name === presets[0].name)?.id ?? this.project.id;
    let today = this.data.ui.todayOnly;
    const prefix = h('input', { class: 'field', type: 'text', placeholder: '例：Anthropic編（空欄なら工程名だけ）' });
    const preview = h('ol', { class: 'preview' });
    const submit = h('button', { class: 'btn' });
    const titles = () => {
      const p = presets.find((x) => x.id === presetId)!;
      const pre = prefix.value.trim();
      return p.steps.map((s) => (pre ? `${pre}：${s}` : s));
    };
    const update = () => {
      const t = titles();
      preview.replaceChildren(...t.map((s) => h('li', {}, s)));
      submit.textContent = `${t.length}件のタスクを追加`;
      submit.disabled = t.length === 0;
    };
    prefix.oninput = update;
    const radios = h('div', { class: 'chips' }, ...presets.map((p) => {
      const b = h('button', {
        class: p.id === presetId ? 'chip on' : 'chip',
        onclick: () => {
          presetId = p.id;
          radios.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === b));
          update();
        },
      }, p.name);
      return b;
    }));
    this.sheet('工程プリセット', (close) => {
      submit.onclick = () => {
        this.addTasks(titles(), projectId, today);
        close();
        if (projectId !== this.project.id) this.selectProject(projectId);
        this.toast('工程をタスクにしました');
      };
      update();
      return [
        radios,
        h('label', { class: 'label' }, 'まとめ名'),
        prefix,
        h('div', { class: 'row' }, h('span', { class: 'label' }, '追加先'), this.projectSelect(projectId, (id) => (projectId = id))),
        this.toggle('今日やるに入れる', today, (v) => (today = v)),
        preview,
        h('div', { class: 'actions' }, submit,
          h('button', { class: 'btn ghost', onclick: () => { close(); this.openSettings('presets'); } }, 'プリセットを編集')),
      ];
    });
  }

  private promptProject(): void {
    const name = prompt('新しいプロジェクトの名前');
    if (!name?.trim()) return;
    const p = { id: store.uid(), name: name.trim() };
    this.data.projects.push(p);
    this.selectProject(p.id);
  }

  private openSettings(focus?: 'presets'): void {
    const s = this.data.settings;
    this.sheet('設定', (close) => {
      const minutes = h('input', { class: 'field num', type: 'number', min: 1, max: 180, value: String(s.timerMinutes), inputMode: 'numeric' });
      minutes.onchange = () => {
        const v = Math.round(Number(minutes.value));
        if (v >= 1 && v <= 180) s.timerMinutes = v;
        minutes.value = String(s.timerMinutes);
        this.scheduleSave();
      };

      const projectsBox = h('div', { class: 'stack' });
      const drawProjects = () => {
        projectsBox.replaceChildren(
          ...this.data.projects.map((p, i) => {
            const name = h('input', { class: 'field', type: 'text', value: p.name, 'aria-label': 'プロジェクト名' });
            name.onchange = () => {
              if (name.value.trim()) p.name = name.value.trim();
              this.commit();
            };
            const moveBy = (d: number) => {
              const arr = this.data.projects;
              const j = i + d;
              if (j < 0 || j >= arr.length) return;
              [arr[i], arr[j]] = [arr[j], arr[i]];
              this.commit();
              drawProjects();
            };
            return h('div', { class: 'edit-row' }, name,
              h('button', { class: 'icon-btn', 'aria-label': '上へ', onclick: () => moveBy(-1) }, icon('up', 16)),
              h('button', { class: 'icon-btn', 'aria-label': '下へ', onclick: () => moveBy(1) }, icon('down', 16)),
              h('button', {
                class: 'text-btn',
                onclick: () => {
                  if (this.data.projects.length <= 1) return alert('プロジェクトは1つ以上必要です');
                  if (!confirm(`「${p.name}」と、そのタスク・積もった山をすべて削除します。よろしいですか？`)) return;
                  this.pile.flush();
                  this.data.projects = this.data.projects.filter((x) => x.id !== p.id);
                  this.data.tasks = this.data.tasks.filter((x) => x.projectId !== p.id);
                  this.data.grains = this.data.grains.filter((x) => x.projectId !== p.id);
                  this.data.sinks = this.data.sinks.filter((x) => x.projectId !== p.id);
                  if (this.data.ui.projectId === p.id) this.data.ui.projectId = this.data.projects[0].id;
                  this.commit();
                  this.refreshPile();
                  drawProjects();
                },
              }, '削除'));
          }),
          h('button', {
            class: 'text-btn add-line',
            onclick: () => {
              const name = prompt('新しいプロジェクトの名前');
              if (!name?.trim()) return;
              this.data.projects.push({ id: store.uid(), name: name.trim() });
              this.commit();
              drawProjects();
            },
          }, '＋ プロジェクトを追加'),
        );
      };
      drawProjects();

      const presetsBox = h('div', { class: 'stack', id: 'presets' });
      const drawPresets = () => {
        presetsBox.replaceChildren(
          ...this.data.presets.map((p) => {
            const name = h('input', { class: 'field', type: 'text', value: p.name, 'aria-label': 'プリセット名' });
            name.onchange = () => {
              p.name = name.value.trim() || p.name;
              this.scheduleSave();
            };
            const steps = h('textarea', { class: 'field steps', rows: Math.max(3, p.steps.length), value: p.steps.join('\n'), 'aria-label': '工程（1行に1つ）' });
            steps.onchange = () => {
              p.steps = steps.value.split(/\n|→/).map((x) => x.trim()).filter(Boolean);
              this.scheduleSave();
            };
            return h('div', { class: 'preset-edit' },
              h('div', { class: 'edit-row' }, name, h('button', {
                class: 'text-btn',
                onclick: () => {
                  if (!confirm(`プリセット「${p.name}」を削除しますか？`)) return;
                  this.data.presets = this.data.presets.filter((x) => x.id !== p.id);
                  this.scheduleSave();
                  drawPresets();
                },
              }, '削除')),
              steps);
          }),
          h('button', {
            class: 'text-btn add-line',
            onclick: () => {
              this.data.presets.push({ id: store.uid(), name: '新しいプリセット', steps: ['工程1', '工程2'] });
              this.scheduleSave();
              drawPresets();
            },
          }, '＋ プリセットを追加'),
        );
      };
      drawPresets();

      const file = h('input', { type: 'file', accept: 'application/json,.json', hidden: true });
      file.onchange = async () => {
        const f = file.files?.[0];
        if (!f) return;
        try {
          const next = store.normalize(JSON.parse(await f.text()));
          if (!confirm(`今のデータを、読み込んだデータ（タスク${next.tasks.length}件・文字${next.grains.length}個）で置き換えます。よろしいですか？`)) return;
          this.replaceData(next);
          close();
          this.toast('読み込みました');
        } catch (e) {
          alert(`読み込めませんでした：${e instanceof Error ? e.message : String(e)}`);
        } finally {
          file.value = '';
        }
      };

      const kb = (store.storedBytes() / 1024).toFixed(1);
      const nodes = [
        h('section', {},
          h('h3', {}, '集中タイマー'),
          h('div', { class: 'row' }, h('span', { class: 'label' }, '時間（分）'), minutes),
          this.toggle('サウンド', s.sound, (v) => { s.sound = v; this.scheduleSave(); }),
          'vibrate' in navigator ? this.toggle('振動', s.haptics, (v) => { s.haptics = v; this.scheduleSave(); }) : null),
        h('section', {}, h('h3', {}, 'プロジェクト'), projectsBox),
        h('section', {}, h('h3', {}, '工程プリセット'), h('p', { class: 'muted small' }, '1行に1工程。「→」区切りで貼り付けてもかまいません。'), presetsBox),
        h('section', {},
          h('h3', {}, '山'),
          h('button', {
            class: 'text-btn',
            onclick: () => {
              if (!confirm(`「${this.project.name}」の山をすべて崩して空にします（完了したタスクの記録は残ります）。よろしいですか？`)) return;
              const pid = this.project.id;
              this.pile.flush();
              this.data.grains = this.data.grains.filter((g) => g.projectId !== pid);
              this.data.sinks = this.data.sinks.filter((x) => x.projectId !== pid);
              this.scheduleSave();
              this.refreshPile();
            },
          }, `「${this.project.name}」の山を空にする`)),
        h('section', {},
          h('h3', {}, 'データ'),
          h('p', { class: 'muted small' }, `データはこの端末のブラウザ（localStorage）にだけ保存され、どこにも送信されません。現在 約${kb}KB。ブラウザのデータを消すと失われるので、ときどき書き出してください。`),
          h('div', { class: 'actions' },
            h('button', { class: 'btn ghost', onclick: () => this.exportData() }, 'JSONで書き出す'),
            h('button', { class: 'btn ghost', onclick: () => file.click() }, 'JSONを読み込む'),
            file),
          h('button', {
            class: 'text-btn',
            onclick: () => {
              if (!confirm('すべてのデータを消して、サンプル入りの初期状態に戻します。よろしいですか？')) return;
              this.replaceData(store.sampleData());
              close();
            },
          }, '初期状態に戻す')),
        h('p', { class: 'muted small center' }, 'つもる v0.1'),
      ];
      if (focus === 'presets') setTimeout(() => presetsBox.scrollIntoView({ block: 'start' }), 50);
      return nodes;
    });
  }

  private replaceData(next: AppData): void {
    this.timer.cancel();
    this.pile.flush();
    this.data = next;
    this.viewDate = this.today;
    store.unlock();
    this.saveNow();
    this.render();
    this.refreshPile();
  }

  private exportData(): void {
    this.pile.flush();
    const blob = new Blob([JSON.stringify(store.exportPayload(this.data), null, 2)], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `tsumoru-${dayKey()}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}
