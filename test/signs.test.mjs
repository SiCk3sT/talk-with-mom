// Run with: node test/signs.test.mjs
import assert from 'node:assert/strict';
import { frameFeatures, resample, dtw, classify, Segmenter, SEQ_LEN, FRAME_DIMS } from '../signs.js';

let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const noise = a => (rnd() - 0.5) * a;

// A fake hand: wrist at (x,y), fingers spread by `open` (0 fist .. 1 open).
function hand(x, y, open, side = 'Right', jitter = 0.002) {
  const lm = [{ x, y, z: 0 }];
  for (let i = 1; i < 21; i++) {
    const finger = Math.floor((i - 1) / 4), joint = (i - 1) % 4;
    const ang = -Math.PI / 2 + (finger - 2) * 0.35;
    const r = 0.03 + joint * 0.02 * (0.4 + 0.6 * open);
    lm.push({ x: x + Math.cos(ang) * r + noise(jitter), y: y + Math.sin(ang) * r + noise(jitter), z: 0 });
  }
  return { landmarks: lm, handedness: side };
}
// Signs as paths over time t in [0,1]
const SIGNS = {
  hello: t => [hand(0.4 + 0.25 * t, 0.4, 1)],                 // open hand sweeps right
  yes:   t => [hand(0.5, 0.4 + 0.1 * Math.sin(t * 12), 0)],   // fist nods
  more:  t => [hand(0.38 + 0.12 * t, 0.5, 0.3), hand(0.62 - 0.12 * t, 0.5, 0.3, 'Left')], // two hands meet
};
// Stream: rest (no hands), sign, hold still, hands drop
function stream(name, fps = 30, speed = 1) {
  const out = []; let t = 0;
  for (let i = 0; i < 5; i++) out.push({ hands: [], t: (t += 1000 / fps) });
  const n = Math.round(24 / speed);
  for (let i = 0; i <= n; i++) out.push({ hands: SIGNS[name](i / n), t: (t += 1000 / fps) });
  const end = SIGNS[name](1);
  for (let i = 0; i < 18; i++) out.push({ hands: end.map(h => hand(h.landmarks[0].x, h.landmarks[0].y, name === 'yes' ? 0 : name === 'hello' ? 1 : 0.3, h.handedness, 0.0005)), t: (t += 1000 / fps) });
  for (let i = 0; i < 12; i++) out.push({ hands: [], t: (t += 1000 / fps) });
  return out;
}
function capture(name, speed) {
  const seg = new Segmenter(); const got = [];
  for (const f of stream(name, 30, speed)) { const r = seg.push(f.hands, f.t); if (r) got.push(r); }
  return got;
}

// features
const f = frameFeatures([hand(0.5, 0.5, 1)]);
assert.equal(f.length, FRAME_DIMS);
assert.equal(f[0], 1); assert.equal(f[43], 0, 'missing left hand is zero');
// resample keeps ends
const r = resample([[0], [10]], 5); assert.deepEqual(r.map(x => x[0]), [0, 2.5, 5, 7.5, 10]);
// dtw: identical is 0, time-stretched is close to 0
const a = resample([[0], [1], [2], [3]], SEQ_LEN), b = resample([[0], [0], [1], [2], [3], [3]], SEQ_LEN);
assert.equal(dtw(a, a), 0); assert.ok(dtw(a, b) < 0.2, 'stretch is cheap');

// segmenter finds exactly one sign per stream
for (const name of Object.keys(SIGNS)) assert.equal(capture(name).length, 1, name + ' one segment');

// teach 3 examples each, then read 10 new ones at varied speed
const taught = Object.keys(SIGNS).map(word => ({ word, samples: [1, 0.85, 1.2].map(s => resample(capture(word, s)[0])) }));
let right = 0, total = 0;
for (const word of Object.keys(SIGNS)) for (const sp of [0.8, 0.9, 1, 1.1, 1.3]) {
  const seq = resample(capture(word, sp)[0]);
  const c = classify(seq, taught);
  total++; if (c.accepted && c.word === word) right++;
}
console.log(`synthetic accuracy ${right}/${total}`);
assert.equal(right, total);
// an untaught movement is rejected
const odd = resample(Array.from({ length: 20 }, (_, i) => frameFeatures([hand(0.2, 0.2 + i * 0.03, 0.6)])));
assert.equal(classify(odd, taught).accepted, false, 'unknown sign rejected');
console.log('all sign tests passed');
