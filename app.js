import { ShotDetector, toFrame } from './core.js';
import { ServeCoach, RallyCoach, SERVE, summarize, compareToBest } from './coach.js';
import { critique, breakdown, explain, repeatability, fmt, MOMENTS } from './critique.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('sc.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sc.' + k, JSON.stringify(v)); } catch { /* private mode: this session still works */ } },
};
let hand = store.get('hand', 'R'), mode = 'serve', S = null;

/* ---------- screens ---------- */
function show(id) {
  for (const s of ['home', 'setup', 'live', 'summary']) $(s).hidden = s !== id;
  scrollTo(0, 0);
  if (id === 'home') $('last').hidden = !store.get('session', null);
}

/* ---------- voice ---------- */
let voice = null, muted = false, audio = null, keep = null;
const pickVoice = () => {
  const v = speechSynthesis.getVoices().filter((x) => /^en/i.test(x.lang));
  voice = v.find((x) => /enhanced|premium/i.test(x.name)) ?? v.find((x) => /samantha|daniel|karen/i.test(x.name)) ?? v[0] ?? null;
};
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.addEventListener?.('voiceschanged', pickVoice); }
const spoken = (window.__spoken = []);
function say(text) {
  if (!text) return;
  spoken.push({ text, at: performance.now() });
  if (muted || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  if (voice) u.voice = voice;
  u.lang = voice?.lang ?? 'en-US';
  u.rate = 1.12;
  keep = u; // Safari drops utterances that get garbage collected
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}
const hush = () => { if ('speechSynthesis' in window && speechSynthesis.speaking) speechSynthesis.cancel(); };
function tick() {
  if (muted || !audio) return;
  const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
  o.frequency.value = 880;
  g.gain.setValueAtTime(0.12, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
  o.connect(g).connect(audio.destination);
  o.start(t); o.stop(t + 0.09);
}

/* ---------- body tracking ---------- */
let vision = null;
const trackers = {};
async function tracker(model) {
  return (trackers[model] ??= (async () => {
    vision ??= await import('./vendor/vision_bundle.mjs');
    const make = (delegate) => vision.PoseLandmarker.createFromOptions(
      { wasmLoaderPath: 'vendor/wasm/vision_wasm_internal.js', wasmBinaryPath: 'vendor/wasm/vision_wasm_internal.wasm' },
      { baseOptions: { modelAssetPath: `models/pose_${model}.task`, delegate }, runningMode: 'VIDEO', numPoses: 1 });
    try { return await make('GPU'); } catch { return make('CPU'); }
  })().catch((e) => { delete trackers[model]; throw e; }));
}
let stamp = 0;
const detect = (tr, v) => {
  stamp = Math.max(stamp + 1, performance.now());
  return tr.detectForVideo(v, stamp).landmarks[0] ?? null;
};
const BONES = [[11, 13], [13, 15], [12, 14], [14, 16], [11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32]];
function draw(ctx, lm, w, h) {
  const hit = hand === 'R' ? [12, 14, 16] : [11, 13, 15];
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(3, Math.min(w, h) / 130);
  for (const [a, b] of BONES) {
    if (Math.min(lm[a].visibility ?? 1, lm[b].visibility ?? 1) < 0.5) continue;
    ctx.strokeStyle = hit.includes(a) && hit.includes(b) ? '#d9ef3f' : '#f6f8fb';
    ctx.beginPath(); ctx.moveTo(lm[a].x * w, lm[a].y * h); ctx.lineTo(lm[b].x * w, lm[b].y * h); ctx.stroke();
  }
}

/* ---------- clips (kept on this phone only) ---------- */
const idb = () => new Promise((res, rej) => {
  const r = indexedDB.open('serve-coach', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('clips');
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const clips = {
  mem: {},
  async put(k, v) { this.mem[k] = v; try { const d = await idb(); d.transaction('clips', 'readwrite').objectStore('clips').put(v, k); } catch { /* kept in memory */ } },
  async get(k) {
    if (this.mem[k]) return this.mem[k];
    try { const d = await idb(); return await new Promise((r) => { const q = d.transaction('clips').objectStore('clips').get(k); q.onsuccess = () => r(q.result); q.onerror = () => r(null); }); } catch { return null; }
  },
  async clear() { this.mem = {}; try { const d = await idb(); d.transaction('clips', 'readwrite').objectStore('clips').clear(); } catch { /* nothing stored */ } },
};
// Records in short stretches between serves, so one clip holds one serve and memory stays small.
class Recorder {
  constructor(stream) {
    this.stream = stream;
    this.type = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((t) => window.MediaRecorder?.isTypeSupported?.(t));
  }
  start() {
    if (!this.type) return;
    try { this.rec = new MediaRecorder(this.stream, { mimeType: this.type, videoBitsPerSecond: 5e6 }); } catch { this.type = null; return; }
    this.t0 = performance.now();
    this.rec.start();
  }
  age() { return this.rec ? performance.now() - this.t0 : 0; }
  /** Ends this stretch and starts the next at once. Resolves to the clip. */
  cut(again = true) {
    const r = this.rec, t0 = this.t0;
    if (!r || r.state === 'inactive') return Promise.resolve(null);
    const p = new Promise((res) => { const parts = []; r.ondataavailable = (e) => e.data.size && parts.push(e.data); r.onstop = () => res(parts.length ? { blob: new Blob(parts, { type: r.mimeType }), t0 } : null); });
    r.stop();
    this.rec = null;
    if (again) this.start();
    return p;
  }
}

/* ---------- setup ---------- */
function setup(m) {
  mode = m;
  const R = hand === 'R', arm = R ? 'right' : 'left';
  $('setupTitle').textContent = m === 'serve' ? 'Set up for serves' : 'Set up for rallies';
  // Court from above, net at the top. The phone stands on the hitting-arm side, level with the baseline.
  const px = R ? 286 : 34, me = m === 'serve' ? (R ? 172 : 148) : 160;
  $('court').innerHTML = `<svg viewBox="0 0 320 215" role="img" aria-label="Court from above. Your phone stands to your ${arm}, level with the baseline, pointing at you.">
    <g fill="none" stroke="#f6f8fb" stroke-width="2.5"><path d="M70 12V150H250V12M92 12V150M228 12V150M92 66H228M160 12V66M160 144V150"/><path d="M58 12H262" stroke-dasharray="5 4"/></g>
    <path d="M${px} 160L${me} 128V196Z" fill="#d9ef3f" opacity=".28"/>
    <circle cx="${me}" cy="162" r="9" fill="#f6f8fb"/><rect x="${px - 6}" y="149" width="12" height="22" rx="3" fill="#d9ef3f"/>
    <g fill="#f6f8fb" font-family="-apple-system,system-ui,sans-serif" font-size="13" font-weight="600" text-anchor="middle"><text x="${me}" y="190">You</text><text x="${px}" y="190">Phone</text><text x="${(px + me) / 2}" y="209">${m === 'serve' ? '4 to 5 m' : '6 to 7 m'}</text><text x="34" y="16">Net</text></g></svg>`;
  $('steps').innerHTML = (m === 'serve'
    ? [`Stand the phone on your <b>${arm}</b>, level with the baseline or half a step behind it. It should face your chest when you stand ready to serve.`, 'Put it <b>4 to 5 metres</b> away: five or six big steps.', 'Turn it <b>upright</b>, at chest height, level and not tilted. Use the back camera.', 'Keep the sun behind the phone and other players out of the picture.']
    : [`Stand the phone on your <b>${arm}</b>, level with the baseline, looking straight across the court.`, 'Put it <b>6 to 7 metres</b> away. It only sees shots you hit inside the picture, so play from one spot.', 'Turn it <b>sideways</b>, at chest height, level and not tilted. Use the back camera.', 'Keep the sun behind the phone and other players out of the picture.']).map((x) => `<li>${x}</li>`).join('');
  show('setup');
}

/* ---------- live ---------- */
const cue = (t, tone = '') => { $('cue').textContent = t; $('cue').dataset.tone = tone; };

async function begin(file = null) {
  // Sound has to be unlocked inside the tap.
  audio ??= new (window.AudioContext || window.webkitAudioContext)();
  audio.resume?.();
  say(file ? 'Checking your video.' : 'Sound is on. Setting up the camera.');
  show('live');
  cue(file ? 'Loading' : 'Starting camera');
  $('sub').textContent = 'The first start downloads the body tracker, about 25 MB.';
  $('count').textContent = ''; $('status').textContent = '';
  $('skip').hidden = !!file; $('why').hidden = true;
  const v = $('cam');
  S = {
    file, mode, v, phase: file ? 'play' : 'frame', shots: [], model: 'full', frames: 0, fps: 0, fpsAt: performance.now(), goodSince: null, errors: 0, lastHint: 0, armOK: false,
    det: new ShotDetector({ hand, mode }), coach: mode === 'serve' ? new ServeCoach({ best: store.get('best.' + hand, []) }) : new RallyCoach(),
  };
  const s = S;
  try {
    if (file) { v.srcObject = null; v.src = URL.createObjectURL(file); await new Promise((r, x) => { v.onloadeddata = r; v.onerror = () => x(new Error('video')); }); }
    else await openCamera(s);
    s.tr = await tracker(s.model);
    if (S !== s) return;
    if (file) { v.currentTime = 0; await v.play(); v.onended = () => S === s && setTimeout(() => S === s && finish(), 900); cue('Watching'); $('sub').textContent = ''; }
    else { cue('Step into the picture'); $('sub').textContent = 'Show your whole body, head to feet.'; say('Step into the picture.'); }
    try { s.lock = await navigator.wakeLock?.request('screen'); } catch { /* the screen may dim */ }
    loop(s);
  } catch (e) {
    if (S !== s) return;
    console.error(e);
    stop();
    const why = { NotAllowedError: 'Camera access is off. In Safari tap the page menu next to the address, open Website Settings, allow the camera, then try again.', NotFoundError: 'No camera found on this device.' }[e.name]
      ?? (e.message === 'video' ? 'This video could not be opened. Try one filmed with the Camera app.' : 'It could not start. Check your internet connection for the first start, then try again.');
    show('home'); alert(why);
  }
}
async function openCamera(s) {
  s.stream?.getTracks().forEach((t) => t.stop());
  s.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60, min: 24 } } });
  s.v.removeAttribute('src');
  s.v.srcObject = s.stream;
  await s.v.play();
}

function loop(s) {
  if (S !== s) return;
  const next = () => (s.v.requestVideoFrameCallback && !s.v.ended ? s.v.requestVideoFrameCallback(() => loop(s)) : requestAnimationFrame(() => loop(s)));
  const v = s.v;
  if (v.readyState >= 2 && !document.hidden) {
    try { frame(s, v); } catch (e) { console.error(e); if (++s.errors > 30) { cue('Tracking stopped', 'poor'); return; } }
  }
  if (S === s) next();
}
function frame(s, v) {
  const now = performance.now(), t = s.file ? v.currentTime * 1000 : now;
  if (s.file && t === s.lastT) return s.v.ended ? feed(s, now, null) : undefined;
  s.lastT = t;
  const lm = detect(s.tr, v), c = $('lines'), w = v.videoWidth, h = v.videoHeight;
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const x = c.getContext('2d');
  x.clearRect(0, 0, w, h);
  if (lm) draw(x, lm, w, h);
  s.frames++;
  if (now - s.fpsAt > 1500) { s.fps = (s.frames * 1000) / (now - s.fpsAt); s.frames = 0; s.fpsAt = now; speed(s); }
  if (s.phase === 'frame') framing(s, lm, now);
  else feed(s, t, toFrame(t, lm, w / h));
}
// Older phones: use the lighter body model and a slower camera instead of dropping frames mid-serve.
async function speed(s) {
  if (s.file || s.phase !== 'frame' || !s.fps || s.fps >= 22 || s.model === 'lite' || s.warm !== true) { s.warm = true; return; }
  s.model = 'lite';
  s.stream?.getVideoTracks()[0]?.applyConstraints({ frameRate: { ideal: 30 } }).catch(() => {});
  const t = await tracker('lite');
  if (S === s) { s.tr = t; s.warm = false; s.frames = 0; s.fpsAt = performance.now(); }
}

/** Before the first shot: whole body in the picture, big enough, with room for the raised arm. */
function framing(s, lm, now) {
  const hint = (text, sub) => {
    s.goodSince = null;
    if (text !== s.hint) { s.hint = text; s.hintAt = now; }
    if (now - s.hintAt < 500) return;
    cue(text, 'poor'); $('sub').textContent = sub ?? '';
    if (now - s.lastHint > 5000) { s.lastHint = now; say(text); }
  };
  if (!lm) return hint('Step into the picture', 'Show your whole body, head to feet.');
  const p = (i) => lm[i], vis = (i) => (p(i).visibility ?? 0) > 0.5;
  const inX = [11, 12, 27, 28].every((i) => p(i).x > 0.05 && p(i).x < 0.95);
  const feet = Math.max(p(27).y, p(28).y), tall = feet - p(0).y;
  if (!inX) return hint('Move to the middle of the picture');
  if (!vis(27) || !vis(28) || feet > 0.97) return hint("I can't see your feet", 'Move the phone back or tilt it down.');
  if (tall < (mode === 'serve' ? 0.3 : 0.35)) return hint('Bring the phone closer', 'You are too small to track well.');
  if (mode === 'serve') {
    const w = hand === 'R' ? 16 : 15, r = p(w);
    if (r.y < p(0).y - 0.05 * tall && r.visibility > 0.5) {
      if (r.y < 0.05) return hint('Move the phone back', 'Your raised hand leaves the picture.');
      s.armOK = true;
    }
    // Jump and racquet need about a third of a body height above the head.
    if (p(0).y - 0.38 * tall < 0.02) return hint('Move the phone back', 'There is no room above your head for the serve.');
    if (!s.armOK) return hint('Raise your hitting arm', 'Stretch up as if you were hitting a serve.');
  }
  s.goodSince ??= now;
  cue('Good, hold still', 'good'); $('sub').textContent = '';
  if (now - s.goodSince > 900) ready(s);
}
function ready(s) {
  s.phase = 'play';
  $('skip').hidden = true;
  s.det.reset();
  if (s.fps && s.fps < 15) { $('sub').textContent = `Tracking runs at ${Math.round(s.fps)} pictures a second. Fast swings may be missed.`; say('Tracking is slow on this phone. I may miss some shots.'); cue('Tracking is slow', 'poor'); }
  else { cue(mode === 'serve' ? 'Start serving' : 'Start hitting', 'good'); $('sub').textContent = mode === 'serve' ? 'Leave a few seconds between serves.' : 'I only speak when a mistake repeats.'; say(mode === 'serve' ? 'Good. Start serving.' : 'Good. Start hitting.'); }
  s.armedAt = performance.now();
  s.rec = new Recorder(s.stream);
  if (mode === 'serve') s.rec.start();
}

function feed(s, t, f) {
  const shot = s.det.push(f ?? { t: s.lastT + (t - (s.endAt ??= t)), k: null });
  if (s.det.busy && !shot) { if (!s.wasBusy) hush(); s.wasBusy = true; } else s.wasBusy = false;
  if (!s.file && mode === 'serve') {
    if (!f?.k) s.gone ??= t; else s.gone = null;
    $('status').textContent = s.gone && t - s.gone > 1500 ? "Can't see you" : '';
    if (s.rec?.age() > 14000 && !s.det.busy && !s.cutting) s.rec.cut();
  }
  if (shot) onShot(s, shot);
}

function onShot(s, shot) {
  tick();
  shot.wall = Date.now();
  const out = s.coach.add(shot);
  s.shots = s.coach.shots;
  say([out.say, out.extra].filter(Boolean).join('. ').replace('..', '.'));
  shot.lag = Math.round((s.file ? s.v.currentTime * 1000 : performance.now()) - shot.t);
  if (out.say) cue(out.say, out.tone);
  $('why').hidden = false;
  const n = s.shots.filter((x) => x.kind !== 'mark').length;
  $('count').textContent = mode === 'serve' ? `${n} ${n === 1 ? 'serve' : 'serves'}` : `${n} ${n === 1 ? 'shot' : 'shots'}`;
  if (mode === 'serve') {
    $('sub').textContent = shot.score != null ? `Score ${shot.score}. ${s.coach.focus ? 'Working on: ' + SERVE.find((i) => i.id === s.coach.focus).name.toLowerCase() : 'Nothing to fix.'}` : shot.quality.ok ? 'Not enough was visible to score this one.' : 'Not counted.';
    if (shot.quality.ok) store.set('best.' + hand, s.coach.best);
    keepClip(s, shot);
  } else $('sub').textContent = shot.quality.ok && shot.kind !== 'ground' ? shot.kind[0].toUpperCase() + shot.kind.slice(1) + (shot.sideOn ? '' : ". The phone isn't side-on, so contact is not judged.") : 'Shot not judged.';
  save(s);
}
const save = (s) => store.set('session', { mode, hand, at: Date.now(), fixed: s.coach.fixed, best: s.coach.best ?? [], shots: s.shots.slice(-300) });

const pick = ({ m, d, at }) => ({ m, d, at });
async function keepClip(s, shot) {
  const scored = s.shots.filter((x) => x.score != null), hi = Math.max(...scored.map((x) => x.score)), lo = Math.min(...scored.map((x) => x.score));
  const isBest = shot.score != null && shot.score === hi, isWorst = shot.score != null && scored.length > 1 && shot.score === lo;
  if (s.file) {
    const c = { blob: s.file, at: shot.t / 1000, score: shot.score, shot: pick(shot) };
    if (isBest) { if (scored.length === 2) clips.mem.worst ??= clips.mem.best; clips.mem.best = c; }
    if (isWorst && !isBest) clips.mem.worst = c;
    return;
  }
  s.cutting = true;
  await new Promise((r) => setTimeout(r, 250));
  const got = await s.rec?.cut(S === s);
  s.cutting = false;
  if (!got || shot.score == null) return;
  const c = { blob: got.blob, at: (shot.t - got.t0) / 1000, score: shot.score, shot: pick(shot) };
  if (isBest) { const old = clips.mem.best; await clips.put('best', c); if (scored.length === 2 && old) await clips.put('worst', old); }
  else if (isWorst) await clips.put('worst', c);
}

function stop() {
  const s = S; S = null;
  hush();
  s?.rec?.cut(false);
  s?.stream?.getTracks().forEach((t) => t.stop());
  s?.lock?.release?.().catch?.(() => {});
  $('cam').pause(); $('cam').srcObject = null; $('cam').onended = null; $('cam').onerror = null; $('cam').removeAttribute('src');
}
function finish() {
  const s = S;
  if (!s) return;
  if (s.shots.length) save(s);
  stop();
  if (!s.shots.length) { if (s.file) { show('home'); alert('No complete shots were found in this video. Film side-on, with your whole body and raised arm in the picture.'); } else show('home'); return; }
  results();
}

/* ---------- after the session ---------- */
const list = (a, tag = 'ul') => `<${tag}>${a.map((x) => `<li>${esc(x)}</li>`).join('')}</${tag}>`;
function faultHTML(x, i, word) {
  const why = x.why.length ? list(x.why.map((w) => w.text)) : '<p>Nothing else I measured explains it, so check the list below.</p>';
  return `<details class="fault" ${i ? '' : 'open'}><summary><span>${esc(x.title)}</span><small>${x.bad} of ${x.seen} ${word}</small></summary>
    <h4>What I saw</h4>${x.saw.map((t) => `<p>${esc(t)}</p>`).join('')}
    <h4>Why it happens</h4>${why}
    <h4>Check yourself, I can't see this</h4>${list(x.check)}
    <h4>What it costs you</h4><p>${esc(x.cost)}${x.leads.length ? ` In this session it also showed up behind: ${esc(x.leads.map((t) => t[0].toLowerCase() + t.slice(1)).join('; '))}.` : ''}</p>
    <h4>How to fix it</h4>${list(x.fix, 'ol')}
    <p><b>How it should feel:</b> ${esc(x.feel)}</p><p><b>It is fixed when:</b> ${esc(x.done)}</p></details>`;
}
function shotHTML(mode, s) {
  const kind = s.kind === 'ground' ? 'shot' : s.kind, name = `${kind[0].toUpperCase() + kind.slice(1)} ${s.n}`;
  if (!s.quality.ok || !s.items) return `<details class="fault"><summary><span>${name}</span><small>not judged</small></summary><p>${s.quality.ok ? "I couldn't tell if this was a forehand or a backhand." : { frame: 'Part of you left the picture.', slow: 'Tracking was too slow.', lost: 'I lost you.' }[s.quality.why] ?? "I couldn't see you clearly."}</p></details>`;
  const b = breakdown(mode, s);
  return `<details class="fault"><summary><span>${name}</span><small>${s.score != null ? 'score ' + s.score + ', ' : ''}${b.bad.length ? b.bad.length + ' to fix' : 'clean'}</small></summary>
    ${b.first ? `<p><b>Where it broke first:</b> ${esc(b.first.title)}. ${esc(b.first.fix)}</p>` : '<p>Everything I could see was inside the targets.</p>'}
    ${b.after.length ? `<p><b>What can follow from that:</b> ${esc(b.after.map((x) => x.title).join('; '))}.</p>` : ''}
    <table><tr><th>Measured</th><th>You</th><th>Target</th></tr>${b.rows.map((r) => `<tr class="${r.bad ? 'bad' : ''}"><td>${esc(r.label)}${r.bad ? ' <b>(fix)</b>' : ''}</td><td>${r.value}</td><td>${r.target}</td></tr>`).join('')}</table>
    ${b.unseen.length ? `<p class="muted">Not visible on this one: ${esc(b.unseen.join(', ').toLowerCase())}.</p>` : ''}</details>`;
}
async function results() {
  const d = store.get('session', null);
  if (!d) return show('home');
  const r = summarize(d.mode, d.shots, d.fixed, d.best), serve = d.mode === 'serve', what = serve ? 'serves' : 'shots', cr = critique(d.mode, d.shots), first = cr.first;
  // One part can improve in one way and slip in another. Do not call that improved.
  r.improved = r.improved.filter((i) => !cr.groups.some((g) => g.found.some((x) => x.worse && x.item === i.id)));
  const H = [];
  H.push(`<button class="text back" data-home>Home</button><h2>${serve ? 'Serve session' : 'Rally session'}</h2>`);
  H.push(`<div class="facts"><div><b>${r.total}</b>${what}</div>${r.average != null ? `<div><b>${r.average}</b>average score</div>` : ''}${r.consistency ? `<div><b>${r.consistency.value}</b>consistency</div>` : ''}</div>`);
  if (r.poor) H.push(`<p>${r.poor} of ${r.total} ${what} were not judged because I couldn't see you well enough.${r.poor / r.total > 0.3 ? ' Move the phone back a little next time and keep the sun behind it.' : ''}</p>`);
  if (serve && r.total && !r.consistency) H.push('<p class="muted">Consistency needs at least 4 clearly seen serves.</p>');
  if (!r.judged) H.push('<section><p>There is nothing honest to say about technique from this session. Fix the phone position and try again.</p></section>');
  else {
    H.push(`<section><h3>Fix this first</h3>${first ? `<p class="big">${esc(first.title)}</p><p>${first.bad} of ${first.seen} ${first.kind}s.${first.leads.length ? ` It also showed up behind ${first.leads.length === 1 ? 'one other mistake' : first.leads.length + ' other mistakes'}, so fixing it should help there too.` : ''}</p>` : '<p>No repeated mistake this time.</p>'}</section>`);
    for (const g of cr.groups) {
      H.push(`<section><h3>${serve ? 'Your mistakes, explained' : g.name + ': mistakes, explained'}</h3>${g.found.length ? `<p class="muted">Most important first. Tap to open.</p>${g.found.map((x, i) => faultHTML(x, i, g.kind + 's')).join('')}` : '<p>Nothing repeated often enough to call a habit.</p>'}
        ${g.good.length ? `<h4>Already right, leave it alone</h4><p>${g.good.map((x) => `${esc(x.label)} (${x.avg})`).join(', ')}.</p>` : ''}${g.rare.length ? `<p class="muted">Seen too rarely to judge: ${esc(g.rare.join(', ').toLowerCase())}.</p>` : ''}</section>`);
    }
    H.push(`<section><h3>What improved</h3><p>${r.improved.length ? r.improved.map((i) => esc(i.name) + (i.first != null ? `: ${Math.round(i.first * 100)}% right in the first half, ${Math.round(i.second * 100)}% in the second` : ': fixed during the session')).join('<br>') : r.fixed.length && !serve ? r.fixed.map(esc).join('<br>') : r.judged < 6 ? 'Too few to tell. Hit at least 6 next time.' : 'No clear change yet. That is normal for one basket.'}</p></section>`);
    H.push(`<section><h3>How often each part was right</h3>${r.rows.map((x) => `<div class="bar ${first?.item === x.id ? 'top' : ''}" style="--v:${Math.round((x.good ?? 0) * 100)}%"><span>${x.name}</span><i></i><span>${x.good == null ? 'unseen' : Math.round(x.good * 100) + '%'}</span></div>`).join('')}${r.unseen.length ? `<p class="muted">Often not visible, so not judged: ${r.unseen.join(', ').toLowerCase()}.</p>` : ''}</section>`);
    if (serve) {
      H.push('<section id="clips"><h3>Slow motion</h3></section>');
      if (r.consistency) H.push(`<section><h3>How repeatable each part is</h3><p>Least repeatable first. A part that changes every time is hard to trust in a match.</p><table><tr><th></th><th>From</th><th>To</th><th>Out of 100</th></tr>${repeatability(r.consistency.parts, d.shots.filter((x) => x.quality.ok).slice(-12)).map((x) => `<tr><td>${esc(x.label)}</td><td>${x.from}</td><td>${x.to}</td><td>${x.score}</td></tr>`).join('')}</table></section>`);
      const last = [...d.shots].reverse().find((x) => x.quality.ok), c = last ? compareToBest(last, d.best) : [];
      if (c.length && d.best.length > 1) H.push(`<section><h3>Last serve against your own best</h3><table><tr><th></th><th>Last</th><th>Your best</th></tr>${c.map((x) => `<tr><td>${x.label}</td><td>${fmt(x.now, x.unit)}</td><td>${fmt(x.best, x.unit)}</td></tr>`).join('')}</table><p class="muted">Your best is the average of your top three serves on this phone.</p></section>`);
    }
    H.push(`<section><h3>${serve ? 'Serve by serve' : 'Shot by shot'}</h3><p class="muted">Every measurement, and where each one went wrong first.</p>${cr.shots.map((x) => shotHTML(d.mode, x)).join('')}</section>`);
    const drill = first?.drill, tips = [...new Set([first?.tip, ...r.tips].filter(Boolean))].slice(0, 3);
    if (drill) H.push(`<section><h3>One drill</h3><p class="big">${drill[0]}</p><p>${drill[1]}</p></section>`);
    if (tips.length) H.push(`<section><h3>For your match</h3><ol>${tips.map((t) => `<li>${t}</li>`).join('')}</ol></section>`);
  }
  H.push('<button class="primary" data-home>Done</button>');
  $('summary').innerHTML = H.join('');
  show('summary');
  if (serve && r.judged) addClips(d);
}
async function addClips(d) {
  // The last clip may still be on its way out of the recorder.
  await new Promise((r) => setTimeout(r, 500));
  const box = $('clips');
  if (!box) return;
  let n = 0;
  for (const [k, title] of [['best', 'Best serve'], ['worst', 'Weakest serve']]) {
    const c = await clips.get(k);
    if (!c) continue;
    n++;
    const el = document.createElement('div');
    el.innerHTML = `<p>${title}, score ${c.score}</p><div class="clip"><video playsinline muted></video><canvas></canvas></div><p class="row"><button class="play">Play in slow motion</button></p>${c.shot?.at ? `<p class="moments">${Object.entries(MOMENTS).filter(([m]) => c.shot.at[m] != null).map(([m, [t]]) => `<button data-m="${m}">${t}</button>`).join('')}</p><div class="read" aria-live="polite"></div>` : ''}`;
    box.append(el);
    player(el, c);
  }
  if (!n) box.insertAdjacentHTML('beforeend', `<p class="muted">No clips from this session.${window.MediaRecorder ? '' : ' This browser cannot record video.'}</p>`);
}
let playing = null;
function player(el, c) {
  const v = el.querySelector('video'), cv = el.querySelector('canvas'), b = el.querySelector('.play'), x = cv.getContext('2d');
  const a = Math.max(0, c.at - 1.9), z = c.at + 0.85;
  v.src = URL.createObjectURL(c.blob);
  let tr = null;
  // Lines are tracked again on the clip itself, so they always sit exactly on the body.
  const paint = () => {
    if (cv.width !== v.videoWidth) { cv.width = v.videoWidth; cv.height = v.videoHeight; }
    x.drawImage(v, 0, 0, cv.width, cv.height);
    const lm = tr && detect(tr, v);
    if (lm) draw(x, lm, cv.width, cv.height);
  };
  const halt = () => { v.pause(); b.textContent = 'Play in slow motion'; if (playing === halt) playing = null; };
  const run = () => {
    if (v.paused || !el.isConnected) return;
    paint();
    if (v.currentTime >= z || v.ended) v.currentTime = a;
    v.requestVideoFrameCallback ? v.requestVideoFrameCallback(run) : requestAnimationFrame(run);
  };
  v.onloadeddata = () => { v.currentTime = Math.max(a, c.at - 0.05); };
  v.addEventListener('seeked', async () => { tr ??= await tracker('full').catch(() => null); if (v.paused) paint(); }, { once: true });
  v.onended = () => { if (playing === halt) { v.currentTime = a; v.play().then(run); } };
  // Stop on a key moment and read out what was measured there.
  for (const mb of el.querySelectorAll('[data-m]')) mb.onclick = async () => {
    halt();
    el.querySelectorAll('[data-m]').forEach((q) => q.setAttribute('aria-pressed', q === mb));
    const rows = breakdown('serve', c.shot).rows.filter((r) => MOMENTS[mb.dataset.m][1].includes(r.key));
    el.querySelector('.read').innerHTML = rows.length ? `<table>${rows.map((r) => `<tr class="${r.bad ? 'bad' : ''}"><td>${esc(r.label)}${r.bad ? ' <b>(fix)</b>' : ''}</td><td>${r.value}</td><td>${r.target}</td></tr>`).join('')}</table>${rows.filter((r) => r.bad).map((r) => `<p>${esc(r.title)}. ${esc(r.fix)}</p>`).join('')}` : '<p>Nothing could be measured here.</p>';
    tr ??= await tracker('full').catch(() => null);
    v.addEventListener('seeked', () => v.paused && paint(), { once: true });
    v.currentTime = Math.max(0, c.at + c.shot.at[mb.dataset.m] / 1000);
  };
  b.onclick = async () => {
    if (playing === halt) return halt();
    playing?.();
    playing = halt; b.textContent = 'Pause';
    tr ??= await tracker('full').catch(() => null);
    v.currentTime = a; v.playbackRate = 0.25;
    await v.play(); v.playbackRate = 0.25;
    run();
  };
}

/* ---------- wiring ---------- */
for (const r of document.querySelectorAll('[name=hand]')) {
  r.checked = r.value === hand;
  r.onchange = () => { hand = r.value; store.set('hand', hand); };
}
document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go) setup(go.dataset.go);
  if (e.target.closest('[data-home]')) { playing?.(); show('home'); }
});
for (const f of document.querySelectorAll('[data-file]')) f.onchange = () => { const file = f.files[0]; f.value = ''; if (file) { mode = f.dataset.file; clips.clear(); begin(file); } };
$('start').onclick = () => { clips.clear(); begin(); };
$('skip').onclick = () => S?.tr && S.phase === 'frame' && ready(S);
$('end').onclick = finish;
$('why').onclick = () => { const x = S && [...S.shots].reverse().find((q) => q.kind !== 'mark'); if (x) say(explain(mode, x)); };
$('mute').onclick = () => { muted = !muted; $('mute').setAttribute('aria-pressed', muted); $('mute').textContent = muted ? 'Unmute' : 'Mute'; if (muted) hush(); };
$('last').onclick = () => { const d = store.get('session', null); if (d) { hand = d.hand; results(); } };
// Coming back from another app or a call: Safari stops the camera, so open it again.
document.addEventListener('visibilitychange', async () => {
  const s = S;
  if (document.hidden || !s || s.file) return;
  s.det.reset();
  try {
    if (s.stream?.getVideoTracks()[0]?.readyState !== 'live') { await openCamera(s); if (s.phase === 'play' && mode === 'serve') { s.rec = new Recorder(s.stream); s.rec.start(); } } else await s.v.play();
    s.lock = await navigator.wakeLock?.request('screen');
  } catch (e) { console.error(e); cue('Camera stopped. End the session and start again', 'poor'); }
});
if ('serviceWorker' in navigator && !/localhost|127\./.test(location.hostname)) navigator.serviceWorker.register('sw.js');
show('home');
