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
      const r = indexedDB.open('talk-with-mom-voice', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('clips', { keyPath: 'text' });
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  },
  async run(mode, fn) {
    const d = await this.open();
    return new Promise((res, rej) => {
      const t = d.transaction('clips', mode); const q = fn(t.objectStore('clips'));
      t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error);
    });
  },
  all() { return this.run('readonly', s => s.getAll()); },
  put(r) { return this.run('readwrite', s => s.put(r)); },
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
};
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

buildList(); refresh().then(() => { idx = firstTodo(0); render(); });
