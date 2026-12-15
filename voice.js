// "Her voice": she reads phrases aloud; each recording is kept on the phone
// (IndexedDB) until it is exported as one file to train a personal model.
import { PHRASES } from './phrases.js';

const $ = id => document.getElementById(id);
const pref = {
  get(k, d) { try { const v = localStorage.getItem('twm.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('twm.' + k, JSON.stringify(v)); } catch {} },
};
const store = {
  open() {
    return this.p ||= new Promise((res, rej) => {
      const r = indexedDB.open('talk-with-mom-voice', 2);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('clips')) d.createObjectStore('clips', { keyPath: 'text' });
        if (!d.objectStoreNames.contains('model')) d.createObjectStore('model', { keyPath: 'name' });
      };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  },
  async run(mode, fn, name = 'clips') {
    const d = await this.open();
    return new Promise((res, rej) => {
      const t = d.transaction(name, mode); const q = fn(t.objectStore(name));
      t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error);
    });
  },
  all() { return this.run('readonly', s => s.getAll()); },
  put(r) { return this.run('readwrite', s => s.put(r)); },
  modelGet(name) { return this.run('readonly', s => s.get(name), 'model'); },
  modelKeys() { return this.run('readonly', s => s.getAllKeys(), 'model'); },
  async modelReplace(files) {
    await this.run('readwrite', s => s.clear(), 'model');
    for (const f of files) await this.run('readwrite', s => s.put(f), 'model');
  },
};

let list = [], done = new Set(), idx = 0, mr = null, chunks = [], blob = null, stream = null, audio = null, startAt = 0;
const own = () => pref.get('ownPhrases', []);
function buildList() { list = [...own(), ...PHRASES]; }
async function refresh() {
  try { done = new Set((await store.all()).map(r => r.text)); } catch { done = new Set(); }
  render();
}
function firstTodo(from = 0) {
  for (let i = 0; i < list.length; i++) { const j = (from + i) % list.length; if (!done.has(list[j])) return j; }
  return from;
}
function render() {
  $('vProgress').textContent = `${done.size} of ${list.length} recorded`;
  $('vPrompt').textContent = list[idx] || '';
  $('vNote').textContent = done.has(list[idx]) ? 'Already recorded' : '';
}
function mime() {
  for (const t of ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']) if (window.MediaRecorder && MediaRecorder.isTypeSupported?.(t)) return t;
  return '';
}
async function startRec() {
  if (!window.MediaRecorder) { $('vNote').textContent = 'This browser cannot record audio.'; return; }
  try { stream ||= await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } }); }
  catch { $('vNote').textContent = 'Microphone blocked: allow it for this site in Settings.'; return; }
  const type = mime();
  mr = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  chunks = []; mr.ondataavailable = e => e.data.size && chunks.push(e.data);
  mr.onstop = () => {
    blob = new Blob(chunks, { type: mr.mimeType || type || 'audio/webm' });
    $('vRec').textContent = 'Record'; $('vRec').classList.remove('on');
    $('vReview').hidden = false;
  };
  mr.start(); startAt = Date.now();
  $('vRec').textContent = 'Stop'; $('vRec').classList.add('on'); $('vReview').hidden = true;
}
$('vRec').onclick = () => {
  if (mr && mr.state === 'recording') { setTimeout(() => mr.stop(), Math.max(0, 400 - (Date.now() - startAt))); return; }
  startRec();
};
$('vPlay').onclick = () => {
  if (!blob) return;
  if (audio) { audio.pause(); URL.revokeObjectURL(audio.src); }
  audio = new Audio(URL.createObjectURL(blob)); audio.play().catch(() => {});
};
$('vRedo').onclick = () => { $('vReview').hidden = true; startRec(); };
$('vKeep').onclick = async () => {
  if (!blob) return;
  await store.put({ text: list[idx], blob, type: blob.type, at: Date.now() });
  done.add(list[idx]); blob = null; $('vReview').hidden = true;
  idx = firstTodo(idx + 1); render();
  if (done.size % 50 === 0 || done.size === list.length) {
    $('vNudgeText').textContent = done.size === list.length ? 'All phrases recorded. Save the voice file and send it.' : `${done.size} phrases recorded. Save a backup of the voice file now.`;
    $('vNudge').hidden = false;
  }
};
$('vNudgeSave').onclick = () => { $('vNudge').hidden = true; $('vExport').click(); };
$('vSkip').onclick = () => { $('vReview').hidden = true; blob = null; idx = (idx + 1) % list.length; render(); };
$('vBack').onclick = () => { $('vReview').hidden = true; blob = null; idx = (idx - 1 + list.length) % list.length; render(); };
$('vOwnSave').onclick = () => {
  const add = $('vOwn').value.split('\n').map(s => s.trim()).filter(Boolean);
  const merged = [...new Set([...own(), ...add])];
  pref.set('ownPhrases', merged); $('vOwn').value = '';
  buildList(); idx = firstTodo(0); render();
};
const toB64 = b => new Promise(r => { const f = new FileReader(); f.onload = () => r(String(f.result).split(',')[1] || ''); f.readAsDataURL(b); });
$('vExport').onclick = async () => {
  $('vExportNote').textContent = 'Preparing…';
  const rows = await store.all();
  const clips = [];
  for (const r of rows) clips.push({ text: r.text, type: r.type, at: r.at, audio: await toB64(r.blob) });
  const file = new Blob([JSON.stringify({ app: 'talk-with-mom-voice', version: 1, saved: new Date().toISOString(), clips })], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = `her-voice-${new Date().toLocaleDateString('en-CA')}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  $('vExportNote').textContent = `Saved ${clips.length} recordings. Send this file in the project thread.`;
};

navigator.storage?.persist?.().catch(() => {});
buildList(); refresh().then(() => { idx = firstTodo(0); render(); });


/* ---------- her voice model: load, then transcribe her speech ---------- */
const TJS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.1.2';
const FFLATE = 'https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js';
let asr = null, asrLoading = null;

async function modelInfo() {
  try {
    const rep = await store.modelGet('report.json');
    if (!rep) return null;
    return JSON.parse(await rep.blob.text());
  } catch { return null; }
}
async function showModelStatus() {
  const info = await modelInfo();
  if (!info) return;
  const pct = x => Math.round(x * 100) + '%';
  $('mStatus').textContent = `Her model is loaded. On phrases it never trained on, it got ${pct(1 - info.wer_after)} of words right, up from ${pct(1 - info.wer_before)} before training.`;
}
$('mFile').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  $('mStatus').textContent = 'Unpacking…';
  try {
    const { unzipSync } = await import(FFLATE);
    const all = unzipSync(new Uint8Array(await file.arrayBuffer()));
    const files = [];
    for (const [path, bytes] of Object.entries(all)) {
      if (path.endsWith('/')) continue;
      const name = path.replace(/^(out\/)?web\//, '');
      files.push({ name, blob: new Blob([bytes]) });
    }
    if (!files.some(f => f.name === 'config.json') || !files.some(f => f.name.startsWith('onnx/'))) throw new Error('missing files');
    await store.modelReplace(files);
    asr = null; asrLoading = null;
    $('mStatus').textContent = 'Model saved on this phone.';
    showModelStatus();
  } catch { $('mStatus').textContent = 'That file is not a voice model from training.'; }
  e.target.value = '';
};
async function loadAsr() {
  if (asr) return asr;
  return asrLoading ||= (async () => {
    const keys = await store.modelKeys();
    if (!keys.includes('config.json')) throw new Error('no model');
    const { pipeline, env } = await import(TJS);
    env.allowRemoteModels = false; env.allowLocalModels = true; env.localModelPath = '/her-model/';
    env.useBrowserCache = false; env.useCustomCache = true;
    env.customCache = {
      async match(key) {
        const k = String(key?.url || key);
        const i = k.indexOf('her-voice/'); if (i < 0) return undefined;
        const rec = await store.modelGet(k.slice(i + 10));
        return rec ? new Response(rec.blob, { headers: { 'content-length': String(rec.blob.size) } }) : undefined;
      },
      async put() {},
    };
    asr = await pipeline('automatic-speech-recognition', 'her-voice', { dtype: 'q8' });
    return asr;
  })().catch(err => { asrLoading = null; throw err; });
}
async function toMono16k(blob) {
  const buf = await blob.arrayBuffer();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  const audio = await ctx.decodeAudioData(buf);
  ctx.close?.();
  const len = Math.ceil(audio.duration * 16000);
  const off = new OfflineAudioContext(1, len, 16000);
  const src = off.createBufferSource(); src.buffer = audio; src.connect(off.destination); src.start();
  const out = await off.startRendering();
  return out.getChannelData(0);
}
let herRec = null, herChunks = [], herStream = null;
$('herMic').onclick = async () => {
  const btn = $('herMic');
  if (herRec && herRec.state === 'recording') { herRec.stop(); return; }
  const keys = await store.modelKeys().catch(() => []);
  if (!keys.includes('config.json')) { btn.textContent = 'Load her model first'; setTimeout(() => (btn.textContent = 'Say it'), 2500); return; }
  loadAsr().catch(() => {});
  try { herStream ||= await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } }); }
  catch { btn.textContent = 'Microphone blocked'; return; }
  const type = mime();
  herRec = new MediaRecorder(herStream, type ? { mimeType: type } : undefined);
  herChunks = []; herRec.ondataavailable = e => e.data.size && herChunks.push(e.data);
  herRec.onstop = async () => {
    btn.textContent = 'Working…'; btn.classList.remove('on');
    try {
      const pcm = await toMono16k(new Blob(herChunks, { type: herRec.mimeType || type }));
      const model = await loadAsr();
      const out = await model(pcm);
      const text = (out.text || '').trim();
      if (text) {
        const box = $('say'), v = box.value;
        box.value = v + (v && !/\s$/.test(v) ? ' ' : '') + text + ' ';
        box.dispatchEvent(new Event('input'));
      }
    } catch { /* leave the box as it was */ }
    btn.textContent = 'Say it';
  };
  herRec.start(); btn.textContent = 'Stop'; btn.classList.add('on');
};
showModelStatus();
