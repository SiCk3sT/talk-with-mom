import { Segmenter, resample, classify, autoThreshold } from './signs.js';

const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3';
const MODEL = new URL('./models/hand_landmarker.task', import.meta.url).href;
const SAMPLES_PER_SIGN = 3;
const CLIP_MS = 2600;

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s).toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
const time = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/* ---------- small settings store ---------- */
const pref = {
  get(k, d) { try { const v = localStorage.getItem('twm.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('twm.' + k, JSON.stringify(v)); } catch {} },
};

/* ---------- sign library in IndexedDB ---------- */
// record: {word, key, samples:[seq], clip: Blob|null, clipType, added}
const db = {
  open() {
    if (this.p) return this.p;
    this.p = new Promise((res, rej) => {
      const r = indexedDB.open('talk-with-mom', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('signs', { keyPath: 'key' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return this.p;
  },
  async tx(mode, fn) {
    const d = await this.open();
    return new Promise((res, rej) => {
      const t = d.transaction('signs', mode), st = t.objectStore('signs');
      const out = fn(st);
      t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
      t.onerror = () => rej(t.error);
    });
  },
  all() { return this.tx('readonly', st => st.getAll()); },
  put(rec) { return this.tx('readwrite', st => st.put(rec)); },
  del(key) { return this.tx('readwrite', st => st.delete(key)); },
};
let library = [];
async function loadLibrary() {
  try { library = await db.all(); } catch { library = []; }
  library.sort((a, b) => a.word.localeCompare(b.word));
  threshold = autoThreshold(readable());
  renderList(); renderStarter();
}
const readable = () => library.filter(s => s.samples && s.samples.length).map(s => ({ word: s.word, samples: s.samples }));
let threshold = 1.6;

/* ---------- camera + hand tracking ---------- */
const cam = { stream: null, video: null, lm: null, running: false, consumers: new Set(), lastT: -1, prev: [] };
async function ensureCamera() {
  if (cam.stream) return true;
  try {
    cam.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
  } catch (e) {
    setStatus('Camera blocked. Allow camera access for this site in Settings, then try again.');
    return false;
  }
  cam.video = document.createElement('video');
  cam.video.muted = true; cam.video.playsInline = true; cam.video.setAttribute('playsinline', '');
  cam.video.srcObject = cam.stream;
  await cam.video.play().catch(() => {});
  return true;
}
async function ensureTracker() {
  if (cam.lm) return true;
  setStatus('Loading the hand tracker…');
  try {
    const { FilesetResolver, HandLandmarker } = await import(MP + '/vision_bundle.mjs');
    const files = await FilesetResolver.forVisionTasks(MP + '/wasm');
    const opts = d => ({ baseOptions: { modelAssetPath: MODEL, delegate: d }, runningMode: 'VIDEO', numHands: 2,
      minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
    try { cam.lm = await HandLandmarker.createFromOptions(files, opts('GPU')); }
    catch { cam.lm = await HandLandmarker.createFromOptions(files, opts('CPU')); }
    return true;
  } catch (e) {
    setStatus('Could not load the hand tracker. Check the internet connection and try again.');
    return false;
  }
}
let statusEl = null;
function setStatus(t) { if (statusEl) statusEl.textContent = t; }

async function startHands(consumer) {
  cam.consumers.add(consumer);
  statusEl = consumer.statusEl;
  if (!(await ensureCamera()) || !(await ensureTracker())) { cam.consumers.delete(consumer); return false; }
  consumer.ready?.();
  if (!cam.running) { cam.running = true; requestAnimationFrame(loop); }
  return true;
}
function stopHands(consumer) {
  cam.consumers.delete(consumer);
  if (!cam.consumers.size) {
    cam.running = false;
    if (!recorder.active) { cam.stream?.getTracks().forEach(t => t.stop()); cam.stream = null; cam.video = null; }
  }
}
function loop() {
  if (!cam.running || !cam.video) return;
  const v = cam.video;
  if (v.readyState >= 2 && v.currentTime !== cam.lastT) {
    cam.lastT = v.currentTime;
    const now = performance.now();
    let res = null;
    try { res = cam.lm.detectForVideo(v, now); } catch {}
    const hands = res ? res.landmarks.map((landmarks, i) => ({
      landmarks, handedness: (res.handedness?.[i] || res.handednesses?.[i])?.[0]?.categoryName || 'Right',
    })) : [];
    for (const c of cam.consumers) { drawDots(c.canvas, hands, c.tint); c.onHands?.(hands, now); }
  }
  requestAnimationFrame(loop);
}
const BONES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
function drawDots(canvas, hands, tint = '#ff6b4a') {
  if (!canvas) return;
  const r = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, W, H);
  if (!W || !H) return;
  // camera is 4:3; fit it into the canvas by width, centered, mirrored like a mirror
  const vw = cam.video?.videoWidth || 4, vh = cam.video?.videoHeight || 3;
  const s = Math.max(W / vw, H / vh), ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
  const P = p => [ox + (1 - p.x) * vw * s, oy + p.y * vh * s];
  g.lineWidth = 3 * dpr; g.lineCap = 'round';
  hands.forEach((h, hi) => {
    const col = hi ? '#9db4ff' : tint;
    g.strokeStyle = col; g.fillStyle = col;
    for (const [a, b] of BONES) { const A = P(h.landmarks[a]), B = P(h.landmarks[b]); g.beginPath(); g.moveTo(A[0], A[1]); g.lineTo(B[0], B[1]); g.stroke(); }
    for (const p of h.landmarks) { const [x, y] = P(p); g.beginPath(); g.arc(x, y, 3.5 * dpr, 0, 7); g.fill(); }
  });
  if (!hands.length) {
    g.fillStyle = 'rgba(255,255,255,.55)'; g.font = `${15 * dpr}px "Atkinson Hyperlegible", sans-serif`; g.textAlign = 'center';
    g.fillText('Hold your hands up where the camera can see them', W / 2, H / 2);
  }
}

/* ---------- tabs ---------- */
function showTab(which) {
  for (const t of ['talk', 'signs', 'voice']) {
    $(t).hidden = t !== which;
    $('tab' + t[0].toUpperCase() + t.slice(1)).setAttribute('aria-selected', t === which);
  }
  if (which !== 'signs') { stopTeach(); stopTry(); }
  if (which !== 'talk' && signing) toggleSign();
}
$('tabTalk').onclick = () => showTab('talk');
$('tabSigns').onclick = () => showTab('signs');
$('tabVoice').onclick = () => showTab('voice');

/* ---------- Talk: settings ---------- */
const DEFAULT_PHRASES = [
  "Hi! I'm deaf. I sign, and my phone speaks for me.",
  "Please talk to my phone. It shows me your words.",
  "Can you say that again?",
  "Please slow down.",
  "Yes", "No", "Thank you!",
];
let phrases = pref.get('phrases', DEFAULT_PHRASES);
let fs = pref.get('fs', 34), auto = pref.get('auto', false), flip = pref.get('flip', false);
let log = pref.get('log', []);
function applyUi() {
  document.documentElement.style.setProperty('--fs', fs + 'px');
  $('talk').classList.toggle('flip', flip);
  $('flipBtn').setAttribute('aria-pressed', flip);
  $('autoBtn').setAttribute('aria-pressed', auto);
}
$('flipBtn').onclick = () => { flip = !flip; pref.set('flip', flip); applyUi(); };
$('autoBtn').onclick = () => { auto = !auto; pref.set('auto', auto); applyUi(); };
$('bigger').onclick = () => { fs = Math.min(64, fs + 4); pref.set('fs', fs); applyUi(); };
$('smaller').onclick = () => { fs = Math.max(20, fs - 4); pref.set('fs', fs); applyUi(); };
function addLog(who, text) { log.push({ who, text, at: Date.now() }); if (log.length > 300) log = log.slice(-300); pref.set('log', log); }
$('histBtn').onclick = () => {
  $('log').innerHTML = log.length ? log.map(m => `<div class="msg ${m.who}"><small>${m.who === 'm' ? 'Mom' : 'They'} · ${time(m.at)}</small>${esc(m.text)}</div>`).join('') : '<p class="note">Nothing yet.</p>';
  $('hist').showModal(); $('log').scrollTop = $('log').scrollHeight;
};
$('histClose').onclick = () => $('hist').close();
function renderChips() {
  $('chips').innerHTML = phrases.map((p, i) => `<button data-i="${i}">${esc(p)}</button>`).join('') + '<button data-edit="1">Edit phrases</button>';
}
$('chips').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.edit) { $('phrText').value = phrases.join('\n'); $('phr').showModal(); return; }
  speakText(phrases[+b.dataset.i]);
};
$('phrClose').onclick = () => {
  const list = $('phrText').value.split('\n').map(s => s.trim()).filter(Boolean);
  phrases = list.length ? list : DEFAULT_PHRASES; pref.set('phrases', phrases); renderChips(); $('phr').close();
};

/* ---------- Talk: her words spoken aloud ---------- */
let resumeListening = false;
function speakText(text) {
  text = text.trim(); if (!text) return;
  $('toThem').textContent = text; addLog('m', text);
  try {
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    if (listening && !srBroken) { resumeListening = true; stopListening(); }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US'; u.rate = 1;
    const v = speechSynthesis.getVoices().find(v => /en[-_]US/i.test(v.lang) && /enhanced|premium|natural/i.test(v.name)) ||
      speechSynthesis.getVoices().find(v => /en[-_]US/i.test(v.lang));
    if (v) u.voice = v;
    u.onend = u.onerror = () => { if (resumeListening) { resumeListening = false; startListening(); } };
    speechSynthesis.speak(u);
  } catch {}
}
$('speak').onclick = () => {
  const t = $('say').value;
  if (!t.trim()) { $('say').focus(); return; }
  speakText(t); $('say').value = '';
};
$('say').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('speak').click(); } });
let autoTimer = null;
function scheduleAuto() {
  clearTimeout(autoTimer);
  if (auto) autoTimer = setTimeout(() => { if ($('say').value.trim()) $('speak').click(); }, 2500);
}
$('say').addEventListener('input', scheduleAuto);
$('undoBtn').onclick = () => {
  const words = $('say').value.trimEnd().split(/\s+/); words.pop();
  $('say').value = words.join(' ') + (words.length ? ' ' : '');
};

/* ---------- Talk: reading her signs ---------- */
let signing = false;
const talkReader = {
  canvas: $('talkCanvas'), statusEl: $('talkStatus'), seg: new Segmenter(),
  ready() { setStatus(library.some(s => s.samples?.length) ? 'Ready. Sign one word at a time, with a short pause between.' : 'No signs taught yet. Open Signs to teach some.'); },
  onHands(hands, t) {
    const frames = this.seg.push(hands, t);
    if (!frames) return;
    const signs = readable();
    if (!signs.length) return;
    const c = classify(resample(frames), signs, threshold);
    if (c.accepted) {
      const v = $('say').value;
      $('say').value = v + (v && !/\s$/.test(v) ? ' ' : '') + c.word + ' ';
      setStatus('Read: ' + c.word);
      scheduleAuto();
    } else setStatus('Not sure what that was. Try it again, or teach it in Signs.');
  },
};
async function toggleSign() {
  signing = !signing;
  $('signBtn').setAttribute('aria-pressed', signing);
  $('reader').hidden = !signing;
  if (signing) { talkReader.seg.reset(); if (!(await startHands(talkReader))) { signing = false; $('signBtn').setAttribute('aria-pressed', false); } }
  else stopHands(talkReader);
}
$('signBtn').onclick = toggleSign;

/* ---------- Talk: their speech captioned and signed ---------- */
let listening = false, rec = null, finalText = '', partial = '';
function showCaption(nowIdx = -1) {
  const el = $('toMom');
  if (!finalText && !partial) { el.innerHTML = '<span class="empty">What people say shows up here, in sign when there\'s a clip.</span>'; return; }
  const parts = matchPhrase(finalText);
  el.innerHTML = parts.map((p, i) => p.sign ? `<mark class="${i === nowIdx ? 'now' : ''}">${esc(p.text)}</mark>` : esc(p.text)).join(' ') +
    (partial ? ' <span class="live">' + esc(partial) + '</span>' : '');
  el.scrollTop = el.scrollHeight;
}
// Splits text into pieces; a piece with .sign has a recorded clip (longest phrase first).
function matchPhrase(text) {
  const words = text.split(/\s+/).filter(Boolean);
  const clips = new Map(library.filter(s => s.clip).map(s => [norm(s.word), s]));
  const maxLen = Math.max(1, ...[...clips.keys()].map(k => k.split(' ').length));
  const out = [];
  for (let i = 0; i < words.length;) {
    let hit = null;
    for (let n = Math.min(maxLen, words.length - i); n >= 1 && !hit; n--) {
      const k = norm(words.slice(i, i + n).join(' '));
      if (k && clips.has(k)) hit = { n, sign: clips.get(k) };
    }
    if (hit) { out.push({ text: words.slice(i, i + hit.n).join(' '), sign: hit.sign }); i += hit.n; }
    else { out.push({ text: words[i] }); i++; }
  }
  return out;
}
// Sign clips for spoken words play one after another.
const player = { queue: [], playing: false, url: null };
function queueSigns(text) {
  const base = matchPhrase(finalText).length - matchPhrase(text).length;
  matchPhrase(text).forEach((p, i) => { if (p.sign) player.queue.push({ sign: p.sign, idx: base + i }); });
  if (!player.playing) playNext();
}
function playNext() {
  const v = $('clip');
  if (player.url) { URL.revokeObjectURL(player.url); player.url = null; }
  const item = player.queue.shift();
  if (!item) { player.playing = false; showCaption(); return; }
  player.playing = true; v.hidden = false;
  player.url = URL.createObjectURL(item.sign.clip);
  v.src = player.url; v.playbackRate = pref.get('clipRate', 1);
  showCaption(item.idx);
  v.play().catch(() => playNext());
}
$('clip').onended = playNext;
$('clip').onerror = playNext;
function gotFinal(text) {
  text = (text || '').trim(); if (!text) return;
  finalText = (finalText ? finalText + ' ' : '') + text;
  partial = ''; addLog('t', text); showCaption(); queueSigns(text);
}
function setListening(on) {
  listening = on; $('mic').classList.toggle('on', on);
  $('mic').textContent = on ? 'Listening… tap to stop' : 'Tap and talk to her';
}
/* Live captions use the browser's speech recognition (Apple dictation in Safari).
   If that is missing or blocked, an English speech model runs on the phone instead:
   tap, talk, tap again, and the words appear. */
let srBroken = !(window.SpeechRecognition || window.webkitSpeechRecognition);
function startListening() {
  if (srBroken) return startLocal();
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  try {
    rec = new SR(); rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = true;
    rec.onresult = ev => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) gotFinal(r[0].transcript); else interim += r[0].transcript;
      }
      partial = interim; showCaption();
    };
    rec.onend = () => { if (listening && !srBroken) { try { rec.start(); } catch { setListening(false); } } };
    rec.onerror = ev => {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed' || ev.error === 'audio-capture') {
        srBroken = true; setListening(false);
        $('micNote').textContent = 'Dictation unavailable, switching to the phone\'s own model…';
        startLocal();
      } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') $('micNote').textContent = 'Speech error: ' + ev.error;
    };
    let started = false;
    rec.onstart = rec.onaudiostart = () => { started = true; };
    rec.start(); setListening(true);
    // Some iPhones accept start() but never begin (dictation off): fall back after 2.5 s.
    setTimeout(() => {
      if (!started && listening && !srBroken) {
        srBroken = true; try { rec.abort(); } catch {}
        setListening(false); startLocal();
      }
    }, 2500);
    return true;
  } catch { srBroken = true; return startLocal(); }
}
function stopListening() {
  if (local.rec && local.rec.state === 'recording') { local.rec.stop(); return; }
  setListening(false); try { rec?.stop(); } catch {} partial = ''; showCaption();
}

const TJS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.1.2';
const local = { asr: null, loading: null, stream: null, rec: null, chunks: [] };
function loadLocal() {
  return local.loading ||= (async () => {
    const { pipeline } = await import(TJS);
    local.asr = await pipeline('automatic-speech-recognition', 'Xenova/whisper-base.en', {
      dtype: 'q8',
      progress_callback: p => { if (p.status === 'progress' && p.total > 5e6) $('micNote').textContent = `Downloading speech model ${Math.round(p.progress)}% (first time only)`; },
    });
    return local.asr;
  })().catch(e => { local.loading = null; throw e; });
}
async function pcm16k(blob) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx(); const audio = await ctx.decodeAudioData(await blob.arrayBuffer()); ctx.close?.();
  const off = new OfflineAudioContext(1, Math.ceil(audio.duration * 16000), 16000);
  const src = off.createBufferSource(); src.buffer = audio; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0);
}
async function startLocal() {
  loadLocal().catch(() => {});
  try { local.stream ||= await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { $('micNote').textContent = 'Microphone not allowed: aA → Website Settings → Microphone'; setListening(false); return false; }
  const type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported?.(t)) || '';
  local.rec = new MediaRecorder(local.stream, type ? { mimeType: type } : undefined);
  local.chunks = []; local.rec.ondataavailable = e => e.data.size && local.chunks.push(e.data);
  local.rec.onstop = async () => {
    listening = false; $('mic').classList.remove('on'); $('mic').textContent = 'Working…'; $('mic').disabled = true;
    try {
      const pcm = await pcm16k(new Blob(local.chunks, { type: local.rec.mimeType || type }));
      const asr = await loadLocal();
      const out = await asr(pcm);
      $('micNote').textContent = '';
      gotFinal(out.text || '');
    } catch { $('micNote').textContent = 'Could not turn that into words. Try again.'; }
    $('mic').disabled = false; setListening(false);
  };
  local.rec.start();
  listening = true; $('mic').classList.add('on'); $('mic').textContent = 'Listening… tap when done';
  if ($('micNote').textContent.startsWith('Dictation') || $('micNote').textContent === 'Starting…') $('micNote').textContent = '';
  return true;
}
$('mic').onclick = () => {
  if (listening) { resumeListening = false; stopListening(); return; }
  try { speechSynthesis.cancel(); } catch {}
  $('micNote').textContent = 'Starting…';
  startListening();
  setTimeout(() => { if ($('micNote').textContent === 'Starting…') $('micNote').textContent = ''; }, 1500);
};
$('clearBtn').onclick = () => {
  finalText = ''; partial = ''; player.queue = []; $('clip').pause(); $('clip').hidden = true; player.playing = false; showCaption();
};

/* ---------- Signs: teaching her hands ---------- */
const STARTER = ['hello', 'thank you', 'yes', 'no', 'please', 'sorry', 'help', 'water', 'eat', 'drink', 'bathroom', 'more', 'finished',
  'want', 'need', 'like', 'love', 'good', 'bad', 'I', 'you', 'my', 'your', 'name', 'what', 'where', 'when', 'who', 'how', 'why',
  'home', 'work', 'family', 'mother', 'father', 'son', 'daughter', 'friend', 'doctor', 'today', 'tomorrow', 'yesterday', 'now', 'later',
  'go', 'come', 'stop', 'wait', 'again', 'slow', 'understand', 'know', 'don\'t know', 'how much', 'pay', 'car', 'store', 'coffee'];
function renderStarter() {
  const have = new Set(library.map(s => norm(s.word)));
  $('starter').innerHTML = STARTER.map(w => `<button class="${have.has(norm(w)) ? 'done' : ''}" data-w="${esc(w)}">${esc(w)}</button>`).join('');
}
$('starter').onclick = e => { const b = e.target.closest('button'); if (b) { $('word').value = b.dataset.w; } };

const teach = {
  canvas: $('teachCanvas'), statusEl: $('teachStatus'), seg: new Segmenter(), word: '', samples: [], on: false,
  ready() { setStatus(`Sign "${this.word}" now (1 of ${SAMPLES_PER_SIGN}). Start with hands down, sign, then pause.`); },
  async onHands(hands, t) {
    if (!this.on) return;
    const frames = this.seg.push(hands, t);
    if (!frames) return;
    this.samples.push(resample(frames));
    if (this.samples.length < SAMPLES_PER_SIGN) {
      setStatus(`Got it. Sign "${this.word}" again (${this.samples.length + 1} of ${SAMPLES_PER_SIGN}).`);
      return;
    }
    this.on = false;
    const key = norm(this.word);
    const old = library.find(s => s.key === key);
    const rec = { word: this.word, key, samples: [...(old?.samples || []), ...this.samples].slice(-6), clip: old?.clip || null, clipType: old?.clipType || '', added: old?.added || Date.now() };
    await db.put(rec);
    await loadLibrary();
    setStatus(`Saved "${this.word}". Teach the next word, or try it below.`);
    $('teachBtn').textContent = 'Teach her hands';
    stopHands(teach);
  },
};
function stopTeach() { if (teach.on) { teach.on = false; stopHands(teach); $('teachBtn').textContent = 'Teach her hands'; } }
$('teachBtn').onclick = async () => {
  if (teach.on) { stopTeach(); setStatus('Stopped.'); return; }
  const w = $('word').value.trim();
  if (!w) { $('word').focus(); statusEl = $('teachStatus'); setStatus('Type the word first.'); return; }
  stopTry();
  teach.word = w; teach.samples = []; teach.seg.reset(); teach.on = true;
  $('teachBtn').textContent = 'Stop';
  if (!(await startHands(teach))) { teach.on = false; $('teachBtn').textContent = 'Teach her hands'; }
};

/* ---------- Signs: recording a clip to show her ---------- */
const recorder = { active: false, blob: null, type: '', url: null };
function clipMime() {
  for (const t of ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'])
    if (window.MediaRecorder && MediaRecorder.isTypeSupported?.(t)) return t;
  return '';
}
$('clipBtn').onclick = async () => {
  const w = $('word').value.trim();
  statusEl = $('teachStatus');
  if (!w) { $('word').focus(); setStatus('Type the word first.'); return; }
  if (!window.MediaRecorder) { setStatus('This browser cannot record video.'); return; }
  stopTeach(); stopTry();
  if (!(await ensureCamera())) return;
  const pv = $('preview');
  pv.srcObject = cam.stream; pv.hidden = !$('showCam').checked; pv.play().catch(() => {});
  recorder.active = true; $('clipRow').hidden = true;
  for (const n of [3, 2, 1]) { setStatus(`Recording "${w}" in ${n}… frame the signer's hands and chest.`); await new Promise(r => setTimeout(r, 800)); }
  const type = clipMime();
  const mr = new MediaRecorder(cam.stream, type ? { mimeType: type, videoBitsPerSecond: 900000 } : undefined);
  const chunks = [];
  mr.ondataavailable = e => e.data.size && chunks.push(e.data);
  const done = new Promise(r => (mr.onstop = r));
  mr.start(); setStatus(`Recording "${w}"…`);
  await new Promise(r => setTimeout(r, CLIP_MS));
  mr.stop(); await done;
  recorder.blob = new Blob(chunks, { type: mr.mimeType || type || 'video/webm' });
  recorder.type = recorder.blob.type;
  pv.srcObject = null;
  if (recorder.url) URL.revokeObjectURL(recorder.url);
  recorder.url = URL.createObjectURL(recorder.blob);
  pv.src = recorder.url; pv.hidden = false; pv.loop = true; pv.style.transform = 'none'; pv.play().catch(() => {});
  setStatus('Is this clip clear?');
  $('clipRow').hidden = false;
};
function endClip() {
  const pv = $('preview'); pv.pause(); pv.removeAttribute('src'); pv.load(); pv.hidden = true; pv.style.transform = '';
  recorder.active = false; $('clipRow').hidden = true;
  if (!cam.consumers.size) { cam.stream?.getTracks().forEach(t => t.stop()); cam.stream = null; cam.video = null; }
}
$('keepClip').onclick = async () => {
  const w = $('word').value.trim(), key = norm(w);
  const old = library.find(s => s.key === key);
  await db.put({ word: old?.word || w, key, samples: old?.samples || [], clip: recorder.blob, clipType: recorder.type, added: old?.added || Date.now() });
  endClip(); await loadLibrary(); setStatus(`Clip saved for "${w}".`);
};
$('redoClip').onclick = () => { endClip(); $('clipBtn').click(); };

/* ---------- Signs: trying it out ---------- */
const tryer = {
  canvas: $('teachCanvas'), statusEl: $('teachStatus'), seg: new Segmenter(), on: false, tint: '#9db4ff',
  ready() { setStatus('Sign a word she has taught.'); },
  onHands(hands, t) {
    const frames = this.seg.push(hands, t);
    if (!frames) return;
    const signs = readable();
    if (!signs.length) { $('tryOut').innerHTML = '<small>Teach a sign first.</small>'; return; }
    const c = classify(resample(frames), signs, threshold);
    $('tryOut').innerHTML = c.accepted
      ? `${esc(c.word)}<small>closeness ${(c.dist).toFixed(2)} (needs under ${threshold.toFixed(2)})${c.second ? ', next best: ' + esc(c.second) : ''}</small>`
      : `?<small>closest was "${esc(c.word)}" at ${(c.dist).toFixed(2)}, needs under ${threshold.toFixed(2)}. Add more examples if it keeps missing.</small>`;
  },
};
function stopTry() { if (tryer.on) { tryer.on = false; stopHands(tryer); $('tryBtn').setAttribute('aria-pressed', false); $('tryBtn').textContent = 'Start trying'; } }
$('tryBtn').onclick = async () => {
  if (tryer.on) { stopTry(); return; }
  stopTeach();
  tryer.on = true; tryer.seg.reset(); $('tryBtn').setAttribute('aria-pressed', true); $('tryBtn').textContent = 'Stop trying';
  if (!(await startHands(tryer))) stopTry();
};

/* ---------- Signs: list ---------- */
let confirmKey = null;
function renderList() {
  $('count').textContent = library.length ? `${library.length} signs` : '';
  $('tryNote').textContent = library.length ? '' : 'Nothing taught yet';
  $('list').innerHTML = library.length ? library.map(s => `
    <div class="item" data-k="${esc(s.key)}">
      <div><b>${esc(s.word)}</b><div class="meta">${s.samples?.length ? `hands taught ×${s.samples.length}` : 'hands not taught'} · ${s.clip ? 'clip recorded' : 'no clip'}</div></div>
      <div class="acts">
        ${s.clip ? '<button class="ghost" data-a="play">Play</button>' : ''}
        <button class="ghost" data-a="more">Teach more</button>
        <button class="ghost" data-a="del">${confirmKey === s.key ? 'Really delete?' : 'Delete'}</button>
      </div>
    </div>`).join('') : '<p class="note">Signs she teaches will be listed here.</p>';
}
$('list').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return;
  const key = b.closest('.item').dataset.k, s = library.find(x => x.key === key); if (!s) return;
  if (b.dataset.a === 'del') {
    if (confirmKey !== key) { confirmKey = key; renderList(); return; }
    confirmKey = null; await db.del(key); await loadLibrary(); return;
  }
  confirmKey = null;
  if (b.dataset.a === 'more') { $('word').value = s.word; window.scrollTo({ top: 0, behavior: 'smooth' }); $('teachBtn').click(); }
  if (b.dataset.a === 'play') {
    const pv = $('preview'); const url = URL.createObjectURL(s.clip);
    pv.src = url; pv.hidden = false; pv.loop = false; pv.style.transform = 'none';
    pv.onended = () => { pv.hidden = true; pv.style.transform = ''; URL.revokeObjectURL(url); };
    window.scrollTo({ top: 0, behavior: 'smooth' }); pv.play().catch(() => {});
  }
};

/* ---------- Signs: backup ---------- */
const toB64 = blob => new Promise(r => { const f = new FileReader(); f.onload = () => r(String(f.result).split(',')[1] || ''); f.readAsDataURL(blob); });
const fromB64 = (b64, type) => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u], { type }); };
$('exportBtn').onclick = async () => {
  $('backupNote').textContent = 'Preparing…';
  const signs = [];
  for (const s of library) signs.push({ word: s.word, key: s.key, samples: s.samples, added: s.added, clipType: s.clipType, clip: s.clip ? await toB64(s.clip) : null });
  const blob = new Blob([JSON.stringify({ app: 'talk-with-mom', version: 1, saved: new Date().toISOString(), signs })], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `talk-with-mom-signs-${new Date().toLocaleDateString('en-CA')}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  $('backupNote').textContent = `Saved ${signs.length} signs.`;
};
$('importFile').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'talk-with-mom' || !Array.isArray(data.signs)) throw new Error('not ours');
    for (const s of data.signs) {
      if (!s || typeof s.word !== 'string') continue;
      await db.put({ word: s.word, key: norm(s.word), samples: Array.isArray(s.samples) ? s.samples : [], added: s.added || Date.now(),
        clipType: s.clipType || '', clip: s.clip ? fromB64(s.clip, s.clipType || 'video/mp4') : null });
    }
    await loadLibrary();
    $('backupNote').textContent = `Loaded ${data.signs.length} signs.`;
  } catch { $('backupNote').textContent = 'That file is not a Talk with Mom backup.'; }
  e.target.value = '';
};

/* ---------- start ---------- */
applyUi(); renderChips(); showCaption(); loadLibrary();
if ('speechSynthesis' in window) speechSynthesis.getVoices();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

// Test hook: lets automated tests feed hand data without a camera.
if (new URLSearchParams(location.search).has('debug')) window.__twm = { teach, talkReader, tryer, db, loadLibrary, gotFinal, get library() { return library; } };
