// Hands-only sign reading: turns MediaPipe hand landmarks into frames,
// cuts the stream into signs at pauses, and matches each sign against the
// examples she recorded (nearest neighbour with dynamic time warping).
// No face or body points are used. Pure functions, no browser APIs, so the
// same code runs in Node tests.

export const SEQ_LEN = 16;          // every sign is resampled to this many frames
const SLOT = 43;                    // per hand: present flag, wrist x/y, 20 points x/y
export const FRAME_DIMS = SLOT * 2;
const POS_WEIGHT = 2.0;             // how much where the hand is matters vs its shape

// hands: [{landmarks:[{x,y,z}*21], handedness:'Left'|'Right'}]
export function frameFeatures(hands) {
  const f = new Array(FRAME_DIMS).fill(0);
  const slots = { Left: null, Right: null };
  for (const h of hands || []) {
    const side = h.handedness === 'Left' ? 'Left' : 'Right';
    if (!slots[side]) slots[side] = h;
    else if (!slots[side === 'Left' ? 'Right' : 'Left']) slots[side === 'Left' ? 'Right' : 'Left'] = h;
  }
  ['Right', 'Left'].forEach((side, s) => {
    const h = slots[side];
    if (!h) return;
    const lm = h.landmarks, o = s * SLOT, w = lm[0];
    const size = Math.hypot(lm[9].x - w.x, lm[9].y - w.y) || 1e-3;
    f[o] = 1;
    f[o + 1] = w.x * POS_WEIGHT;
    f[o + 2] = w.y * POS_WEIGHT;
    for (let i = 1; i < 21; i++) {
      f[o + 1 + i * 2] = (lm[i].x - w.x) / size;
      f[o + 2 + i * 2] = (lm[i].y - w.y) / size;
    }
  });
  return f;
}

// How much the hands moved between two frames of landmarks (image units).
export function motion(prev, hands) {
  if (!prev || !hands || !prev.length || !hands.length) return 0;
  const pts = [0, 4, 8, 12, 16, 20];
  let sum = 0, n = 0;
  for (const h of hands) {
    const p = prev.find(q => q.handedness === h.handedness) || prev[0];
    for (const i of pts) {
      sum += Math.hypot(h.landmarks[i].x - p.landmarks[i].x, h.landmarks[i].y - p.landmarks[i].y);
      n++;
    }
  }
  return n ? sum / n : 0;
}

export function resample(frames, len = SEQ_LEN) {
  if (!frames.length) return [];
  if (frames.length === 1) return Array.from({ length: len }, () => frames[0].slice());
  const out = [];
  for (let k = 0; k < len; k++) {
    const t = (k * (frames.length - 1)) / (len - 1);
    const i = Math.floor(t), a = t - i;
    const A = frames[i], B = frames[Math.min(i + 1, frames.length - 1)];
    out.push(A.map((v, d) => v + (B[d] - v) * a));
  }
  return out;
}

function frameDist(a, b) {
  let s = 0;
  for (let d = 0; d < a.length; d++) { const x = a[d] - b[d]; s += x * x; }
  return Math.sqrt(s);
}

// Dynamic time warping with a band; returns the mean cost along the path.
export function dtw(A, B, band = 4) {
  const n = A.length, m = B.length, INF = 1e18;
  let prev = new Float64Array(m + 1).fill(INF), cur = new Float64Array(m + 1);
  const len = [new Int32Array(m + 1), new Int32Array(m + 1)];
  prev[0] = 0;
  for (let i = 1; i <= n; i++) {
    cur.fill(INF);
    const L = len[i % 2], P = len[(i + 1) % 2];
    const lo = Math.max(1, i - band), hi = Math.min(m, i + band);
    for (let j = lo; j <= hi; j++) {
      const c = frameDist(A[i - 1], B[j - 1]);
      let best = prev[j - 1], bl = P[j - 1];
      if (prev[j] < best) { best = prev[j]; bl = P[j]; }
      if (cur[j - 1] < best) { best = cur[j - 1]; bl = L[j - 1]; }
      cur[j] = c + best; L[j] = bl + 1;
    }
    [prev, cur] = [cur, prev];
  }
  return prev[m] / (len[n % 2][m] || 1);
}

// signs: [{word, samples:[seq]}] where seq is SEQ_LEN frames.
// Returns {word, dist, second, accepted} or null when nothing is taught.
export function classify(seq, signs, threshold) {
  let best = null, second = null;
  for (const s of signs) {
    let d = Infinity;
    for (const ex of s.samples) d = Math.min(d, dtw(seq, ex));
    if (!best || d < best.dist) { if (best && best.word !== s.word) second = best; best = { word: s.word, dist: d }; }
    else if (!second || d < second.dist) second = { word: s.word, dist: d };
  }
  if (!best) return null;
  const limit = threshold ?? autoThreshold(signs);
  return { word: best.word, dist: best.dist, second: second?.word, accepted: best.dist <= limit };
}

// How close a new sign must be: a multiple of how far apart her own
// examples of the same sign are. Falls back to a fixed value early on.
export function autoThreshold(signs, factor = 2.2, fallback = 1.6) {
  const ds = [];
  for (const s of signs) {
    for (let i = 0; i < s.samples.length; i++)
      for (let j = i + 1; j < s.samples.length; j++) ds.push(dtw(s.samples[i], s.samples[j]));
  }
  if (ds.length < 3) return fallback;
  ds.sort((a, b) => a - b);
  return Math.max(0.6, ds[Math.floor(ds.length / 2)] * factor);
}

// Cuts a live stream of frames into signs. Feed it every camera frame with
// push(hands, timeMs); it returns a finished sign (frames) or null.
export class Segmenter {
  constructor(opts = {}) {
    this.moveT = opts.moveT ?? 0.004;    // motion per frame that counts as moving
    this.pauseMs = opts.pauseMs ?? 420;  // stillness that ends a sign
    this.lostMs = opts.lostMs ?? 250;    // hands out of view that ends a sign
    this.minActive = opts.minActive ?? 4;
    this.reset();
  }
  reset() {
    this.buf = []; this.active = 0; this.lastMove = 0; this.lastSeen = 0;
    this.prev = null; this.on = false; this.pre = [];
  }
  push(hands, t) {
    const has = hands && hands.length > 0;
    const m = motion(this.prev, hands);
    if (has) { this.prev = hands; this.lastSeen = t; }
    const f = has ? { t, feat: frameFeatures(hands), moving: m > this.moveT } : null;

    if (!this.on) {
      if (f) { this.pre.push(f); if (this.pre.length > 3) this.pre.shift(); }
      if (f && f.moving) {
        this.on = true; this.buf = this.pre.slice(); this.active = 1; this.lastMove = t;
        this.pre = [];
      }
      if (!has) this.prev = null;
      return null;
    }
    if (f) {
      this.buf.push(f);
      if (f.moving) { this.active++; this.lastMove = t; }
    }
    const lost = !has && t - this.lastSeen >= this.lostMs;
    const paused = has && t - this.lastMove >= this.pauseMs;
    if (lost || paused) {
      const frames = this.buf.map(x => x.feat);
      const ok = this.active >= this.minActive;
      this.on = false; this.buf = []; this.active = 0; this.pre = [];
      if (!has) this.prev = null;
      return ok ? frames : null;
    }
    return null;
  }
}
