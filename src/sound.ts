let ctx: AudioContext | null = null;
let lastTick = 0;

function audio(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

/** ユーザー操作のタイミングで呼び、iOS などで音を鳴らせる状態にする */
export function unlock(): void {
  audio();
}

/** 文字が当たる小さな音 */
export function tick(strength: number): void {
  const now = performance.now();
  if (now - lastTick < 35) return;
  lastTick = now;
  const a = audio();
  if (!a) return;
  const len = Math.floor(a.sampleRate * 0.025);
  const buf = a.createBuffer(1, len, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4);
  const src = a.createBufferSource();
  src.buffer = buf;
  const f = a.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = 1800 + Math.random() * 1600;
  f.Q.value = 1.2;
  const g = a.createGain();
  g.gain.value = 0.05 + 0.12 * strength;
  src.connect(f).connect(g).connect(a.destination);
  src.start();
}

function tone(freq: number, at: number, dur: number, vol: number): void {
  const a = audio();
  if (!a) return;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = 'sine';
  o.frequency.value = freq;
  const t = a.currentTime + at;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t);
  o.stop(t + dur + 0.05);
}

/** 完了のとき */
export function release(): void {
  tone(660, 0, 0.35, 0.05);
}

/** 集中タイマー終了 */
export function chime(): void {
  tone(880, 0, 1.6, 0.08);
  tone(1320, 0.18, 1.8, 0.05);
}
