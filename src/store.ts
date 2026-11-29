import { addDays, dayKey } from './date';
import { visibleChars } from './text';

export const SCHEMA_VERSION = 1;
const KEY = 'tsumoru:data';

export interface Project { id: string; name: string }
export interface Task {
  id: string;
  projectId: string;
  title: string;
  today: boolean;
  done: boolean;
  doneAt: number | null;
  doneDate: string | null;
  createdAt: number;
  order: number;
}
/**
 * 積もった1文字。x は山の幅に対する比率(0..1)、h は地面からの「累積高さ」(px)。
 * h は沈下(sink)ぶんを含む絶対値なので、過去の日付の山も再現できる。
 * x/h が null のものは未配置（インポート直後など）で、次の表示時に上から落として配置する。
 */
export interface Grain {
  id: string;
  projectId: string;
  taskId: string;
  ch: string;
  date: string;
  x: number | null;
  h: number | null;
  a: number;
}
/** 山が高くなりすぎたときに全体を沈めた記録 */
export interface Sink { projectId: string; date: string; amount: number }
export interface Preset { id: string; name: string; steps: string[] }
export interface Settings { timerMinutes: number; sound: boolean; haptics: boolean }
export interface AppData {
  version: number;
  projects: Project[];
  tasks: Task[];
  grains: Grain[];
  sinks: Sink[];
  presets: Preset[];
  settings: Settings;
  ui: { projectId: string; todayOnly: boolean };
}

export const DEFAULT_SETTINGS: Settings = { timerMinutes: 25, sound: true, haptics: true };

export function uid(): string {
  return Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-5);
}

export const VIDEO_STEPS = ['台本確認', '読み照合', '音声生成', '設計', 'レンダー', '点検', '投稿'];

export function defaultPresets(): Preset[] {
  return [
    { id: uid(), name: '動画制作', steps: [...VIDEO_STEPS] },
    { id: uid(), name: 'note 記事', steps: ['構成', '下書き', '推敲', '見出し画像', '公開'] },
  ];
}

export function makeTask(projectId: string, title: string, order: number, today = false): Task {
  return { id: uid(), projectId, title, today, done: false, doneAt: null, doneDate: null, createdAt: Date.now(), order };
}

export function grainsFor(task: Task): Grain[] {
  return visibleChars(task.title).map((ch) => ({
    id: uid(),
    projectId: task.projectId,
    taskId: task.id,
    ch,
    date: task.doneDate ?? dayKey(),
    x: null,
    h: null,
    a: 0,
  }));
}

export function sampleData(): AppData {
  const today = dayKey();
  const projects: Project[] = ['動画制作', 'note', 'X', 'バイト・生活'].map((name) => ({ id: uid(), name }));
  const [video, note, x, life] = projects;
  const tasks: Task[] = [];
  const add = (p: Project, title: string, today = false) => {
    const t = makeTask(p.id, title, tasks.filter((t) => t.projectId === p.id).length, today);
    tasks.push(t);
    return t;
  };
  const done = (p: Project, title: string, daysAgo: number) => {
    const t = add(p, title);
    t.done = true;
    t.doneDate = addDays(today, -daysAgo);
    t.doneAt = Date.now() - daysAgo * 864e5;
  };

  VIDEO_STEPS.forEach((s, i) => add(video, `Anthropic編：${s}`, i < 3));
  add(video, 'サムネイル案を3つ出す', true);
  done(video, '参考動画を見返す', 3);
  done(video, 'BGM候補を選ぶ', 2);
  done(video, '素材フォルダを整理', 1);
  done(video, 'ナレーション原稿を印刷', 1);

  add(note, '週次の振り返りを書く', true);
  add(note, '下書きを推敲する');
  add(note, '見出し画像を作る');
  done(note, 'ネタ帳を整理', 1);

  add(x, '制作の進捗をポスト', true);
  add(x, '固定ポストを見直す');
  done(x, '告知文の下書き', 2);

  add(life, 'シフトを提出', true);
  add(life, '買い出し', true);
  add(life, '部屋の掃除');
  done(life, '公共料金の支払い', 1);

  return {
    version: SCHEMA_VERSION,
    projects,
    tasks,
    grains: tasks.filter((t) => t.done).flatMap(grainsFor),
    sinks: [],
    presets: defaultPresets(),
    settings: { ...DEFAULT_SETTINGS },
    ui: { projectId: video.id, todayOnly: true },
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const num = (v: unknown, d: number | null = null): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 読み込んだJSONを検証し、欠けている項目を補う。壊れたデータは例外にする。 */
export function normalize(raw: unknown): AppData {
  if (isObj(raw) && raw.app === 'tsumoru' && isObj(raw.data)) raw = raw.data;
  if (!isObj(raw) || !Array.isArray(raw.projects) || !Array.isArray(raw.tasks)) {
    throw new Error('つもるのデータ形式ではありません');
  }
  if (typeof raw.version === 'number' && raw.version > SCHEMA_VERSION) {
    throw new Error('新しいバージョンのアプリで作られたデータです');
  }
  const projects: Project[] = raw.projects
    .filter(isObj)
    .map((p) => ({ id: str(p.id) || uid(), name: str(p.name, '無題').trim() || '無題' }));
  if (!projects.length) projects.push({ id: uid(), name: 'タスク' });
  const pids = new Set(projects.map((p) => p.id));

  const tasks: Task[] = raw.tasks
    .filter(isObj)
    .filter((t) => pids.has(str(t.projectId)) && str(t.title).trim())
    .map((t, i) => {
      const doneDate = str(t.doneDate);
      const isDone = t.done === true && DATE_RE.test(doneDate);
      return {
        id: str(t.id) || uid(),
        projectId: str(t.projectId),
        title: str(t.title).trim(),
        today: t.today === true,
        done: isDone,
        doneAt: isDone ? num(t.doneAt, Date.now()) : null,
        doneDate: isDone ? doneDate : null,
        createdAt: num(t.createdAt, Date.now())!,
        order: num(t.order, i)!,
      };
    });

  const grains: Grain[] = (Array.isArray(raw.grains) ? raw.grains : [])
    .filter(isObj)
    .filter((g) => pids.has(str(g.projectId)) && str(g.ch) && DATE_RE.test(str(g.date)))
    .map((g) => {
      const x = num(g.x);
      const h = num(g.h);
      const placed = x !== null && h !== null;
      return {
        id: str(g.id) || uid(),
        projectId: str(g.projectId),
        taskId: str(g.taskId),
        ch: str(g.ch),
        date: str(g.date),
        x: placed ? Math.min(1, Math.max(0, x)) : null,
        h: placed ? h : null,
        a: num(g.a, 0)!,
      };
    });

  const sinks: Sink[] = (Array.isArray(raw.sinks) ? raw.sinks : [])
    .filter(isObj)
    .filter((s) => pids.has(str(s.projectId)) && DATE_RE.test(str(s.date)) && num(s.amount) !== null)
    .map((s) => ({ projectId: str(s.projectId), date: str(s.date), amount: num(s.amount)! }));

  const presets: Preset[] = Array.isArray(raw.presets)
    ? raw.presets
        .filter(isObj)
        .map((p) => ({
          id: str(p.id) || uid(),
          name: str(p.name, 'プリセット'),
          steps: (Array.isArray(p.steps) ? p.steps : []).map((s) => str(s).trim()).filter(Boolean),
        }))
    : defaultPresets();

  const s = isObj(raw.settings) ? raw.settings : {};
  const settings: Settings = {
    timerMinutes: Math.min(180, Math.max(1, Math.round(num(s.timerMinutes, DEFAULT_SETTINGS.timerMinutes)!))),
    sound: typeof s.sound === 'boolean' ? s.sound : DEFAULT_SETTINGS.sound,
    haptics: typeof s.haptics === 'boolean' ? s.haptics : DEFAULT_SETTINGS.haptics,
  };
  const ui = isObj(raw.ui) ? raw.ui : {};
  return {
    version: SCHEMA_VERSION,
    projects,
    tasks,
    grains,
    sinks,
    presets,
    settings,
    ui: {
      projectId: pids.has(str(ui.projectId)) ? str(ui.projectId) : projects[0].id,
      todayOnly: ui.todayOnly !== false,
    },
  };
}

// 読めなかったデータを退避できなかったときは、上書きしないよう保存を止める
let locked = false;

export function load(): AppData {
  try {
    const text = localStorage.getItem(KEY);
    if (text) return normalize(JSON.parse(text));
  } catch (e) {
    console.error('データの読み込みに失敗しました', e);
    try {
      const broken = localStorage.getItem(KEY);
      if (broken) localStorage.setItem(`${KEY}:broken:${Date.now()}`, broken);
    } catch {
      locked = true;
    }
  }
  return sampleData();
}

/** 利用者が読み込み・初期化で置き換えを確認したら、保存を再開する */
export function unlock(): void {
  locked = false;
}

export function save(data: AppData): boolean {
  if (locked) return false;
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
    return true;
  } catch (e) {
    console.error(e);
    return false;
  }
}

export const storedBytes = (): number => (localStorage.getItem(KEY) ?? '').length * 2;

export const exportPayload = (data: AppData) => ({ app: 'tsumoru', exportedAt: new Date().toISOString(), data });

export const sinkTotal = (data: AppData, projectId: string, untilDate?: string): number =>
  data.sinks
    .filter((s) => s.projectId === projectId && (!untilDate || s.date <= untilDate))
    .reduce((a, s) => a + s.amount, 0);
