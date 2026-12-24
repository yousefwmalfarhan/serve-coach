// What to say, and when. Pure logic: no browser APIs, so it can be tested.
import { pct } from './core.js';

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const clamp = (x) => Math.max(0, Math.min(1, x));

// Each check: metric, value that scores 0, value that passes, value that scores full marks. Works in both directions.
// These are starting points for a club player, not laws: change them here.
const S = (key, zero, pass, full, cues, label, unit) => ({ key, zero, pass, full, cues, label, unit });

/** Serve fixes, from the ground up. The order is the coaching order. */
export const SERVE = [
  { id: 'knee', name: 'Knee bend', good: 'Good knee bend', fixed: 'Knee bend fixed', checks: [
    S('knee', 172, 138, 115, ['Bend your knees more', 'Sit deeper before you go up', 'More knee bend'], 'Knee angle', '°')] },
  { id: 'toss', name: 'Tossing arm', good: 'Good tossing arm', fixed: 'Tossing arm fixed', checks: [
    S('tossUp', 0.3, 0.8, 1, ['Tossing arm all the way up', 'Reach your tossing hand to the sky'], 'Tossing arm raised', '%'),
    S('tossDrop', 1.2, 0.65, 0.35, ['Keep your tossing arm up longer', 'Leave the tossing hand up'], 'Tossing arm drops before contact', 's')] },
  { id: 'trophy', name: 'Trophy position', good: 'Good trophy position', fixed: 'Trophy position fixed', checks: [
    S('elbow', 40, 75, 95, ['Hitting elbow up to shoulder height', 'Lift your hitting elbow'], 'Elbow lift', '°'),
    S('tilt', -10, 12, 28, ['Tilt your shoulders, front one higher', 'Front shoulder up, back shoulder down'], 'Shoulder tilt', '°')] },
  { id: 'contact', name: 'Contact', good: 'Good reach at contact', fixed: 'Contact fixed', checks: [
    S('arm', 100, 150, 172, ['Stretch your arm fully at contact', 'Straight arm when you hit'], 'Arm straightness', '°'),
    S('reach', 0.35, 0.72, 0.95, ['Hit it higher, reach up', 'Reach as high as you can'], 'Reach', '%')] },
  { id: 'finish', name: 'Finish', good: 'Good finish', fixed: 'Finish fixed', checks: [
    S('forward', -0.3, 0.12, 0.6, ['Land forward, into the court', 'Drive up and into the court'], 'Moved forward', 'torso'),
    S('lean', 65, 38, 15, ['Finish balanced, hold your landing', 'Stay balanced when you land'], 'Lean after landing', '°'),
    S('through', 0.2, 0.75, 1.1, ['Finish the swing down across your body', 'Swing all the way through'], 'Swing finished', '%')] },
];

export const GROUND = [
  { id: 'knee', name: 'knee bend', checks: [S('knee', 175, 152, 130, ['Bend your knees'], 'Knee angle', '°')] },
  { id: 'front', name: 'contact point', checks: [S('front', -0.3, 0.3, 0.8, ['Hit it further in front'], 'Contact in front', 'torso')] },
  { id: 'follow', name: 'follow-through', checks: [S('follow', -0.8, 0, 0.4, ['Finish higher, over the shoulder'], 'Finish height', 'torso')] },
  { id: 'lean', name: 'balance', checks: [S('lean', 50, 25, 8, ['Stay balanced through the shot'], 'Lean', '°')] },
];

export const passes = (c, v) => (c.zero < c.full ? v >= c.pass : v <= c.pass);
const points = (c, v) => clamp((v - c.zero) / (c.full - c.zero));

/** Judge one item. "unknown" when the camera did not see enough: never guess. */
export function judge(item, m) {
  const known = item.checks.filter((c) => Number.isFinite(m[c.key]));
  if (!known.length) return { id: item.id, status: 'unknown', score: null, check: null };
  const bad = known.find((c) => !passes(c, m[c.key]));
  return { id: item.id, status: bad ? 'fix' : 'good', score: mean(known.map((c) => points(c, m[c.key]))), check: bad ?? known[0] };
}

export function scoreShot(items, m) {
  const r = items.map((i) => judge(i, m));
  const known = r.filter((x) => x.score != null);
  return { items: r, score: known.length >= Math.min(3, items.length) ? Math.round(100 * mean(known.map((x) => x.score))) : null };
}

const TOL = { knee: 14, tossUp: 0.14, tossDrop: 0.18, elbow: 16, tilt: 9, arm: 14, reach: 0.12, forward: 0.25 };
/** 0 to 100: how alike the serves are. 100 = the same body positions every time. Needs 4 serves. */
export function consistency(shots) {
  const s = shots.filter((x) => x.quality.ok).slice(-12);
  if (s.length < 4) return null;
  const parts = [];
  for (const [key, tol] of Object.entries(TOL)) {
    const v = s.map((x) => x.m[key]).filter(Number.isFinite);
    if (v.length < 4) continue;
    const a = mean(v), sd = Math.sqrt(mean(v.map((x) => (x - a) ** 2)));
    parts.push({ key, v: 100 * clamp(1 - sd / tol / 2) });
  }
  if (!parts.length) return null;
  const worst = parts.reduce((a, b) => (b.v < a.v ? b : a)).key;
  return { value: Math.round(mean(parts.map((p) => p.v))), parts, varies: SERVE.find((i) => i.checks.some((c) => c.key === worst)).name };
}

const POOR = {
  frame: 'Part of you left the picture. Move the phone back',
  unclear: "I couldn't see that one clearly",
  slow: 'Tracking was too slow on that one',
  lost: 'I lost you on that one',
};

export class ServeCoach {
  /** best: this player's best serves from earlier sessions, [{ m, score }] */
  constructor({ best = [] } = {}) {
    this.best = best;
    this.shots = [];
    this.focus = null;
    this.sinceFocus = [];
    this.fixed = [];
    this.turn = 0;
    this.poor = 0;
  }
  item(id) { return SERVE.find((i) => i.id === id); }

  add(shot) {
    this.shots.push(shot);
    if (!shot.quality.ok) {
      this.poor++;
      return { say: POOR[shot.quality.why] ?? POOR.unclear, tone: 'poor' };
    }
    Object.assign(shot, scoreShot(SERVE, shot.m));
    const ok = this.shots.filter((s) => s.quality.ok);
    const before = this.best[0]?.score ?? null;
    const record = shot.score != null && before != null && ok.length > 3 && shot.score > before;
    if (shot.score != null) {
      this.best = [...this.best, { m: shot.m, score: shot.score, at: shot.wall ?? null }].sort((a, b) => b.score - a.score).slice(0, 5);
    }
    const out = this.decide(shot, ok);
    if (record && out.tone !== 'fixed') out.say = out.tone === 'fix' ? `Your best serve yet. Now: ${out.say.replace('Better. ', '')}` : 'Your best serve yet';
    shot.said = out.say;
    if (ok.length % 5 === 0) {
      const c = consistency(this.shots);
      if (c) out.extra = c.value >= 75 ? 'Very consistent.' : c.value >= 50 ? 'Fairly consistent.' : `Not consistent yet. ${c.varies} changes the most.`;
    }
    return out;
  }

  decide(shot, ok) {
    const r = Object.fromEntries(shot.items.map((i) => [i.id, i]));
    if (!this.focus) this.pick(ok, true);
    if (!this.focus) return { say: 'Good serve. Same again', tone: 'good' };
    const it = this.item(this.focus), now = r[this.focus];
    const prev = this.sinceFocus.at(-1);
    this.sinceFocus.push(now);
    if (now.status === 'unknown') {
      // Three in a row unseen: this camera position cannot judge it, so move on.
      if (this.sinceFocus.slice(-3).filter((x) => x.status === 'unknown').length === 3) {
        this.skip = [...(this.skip ?? []), this.focus];
        this.setFocus(null);
      }
      return { say: `I couldn't see your ${it.name.toLowerCase()} on that one`, tone: 'poor' };
    }
    const judged = this.sinceFocus.filter((x) => x.status !== 'unknown').slice(-4);
    if (judged.length >= 3 && judged.filter((x) => x.status === 'good').length >= 3) {
      const wasBad = this.sinceFocus.some((x) => x.status === 'fix');
      if (wasBad) this.fixed.push(this.focus);
      this.setFocus(null);
      this.pick(ok, false);
      const next = this.focus ? ` Next: ${this.item(this.focus).name.toLowerCase()}` : ' Keep going';
      return { say: `${it.fixed}.${next}`, tone: 'fixed' };
    }
    if (now.status === 'good') return { say: `${it.good}. Do it again`, tone: 'good' };
    const cue = now.check.cues[this.turn++ % now.check.cues.length];
    const better = prev?.status === 'fix' && prev.check.key === now.check.key && now.score > prev.score + 0.12;
    return { say: better ? `Better. ${cue}` : cue, tone: 'fix' };
  }

  setFocus(id) { this.focus = id; this.sinceFocus = []; }

  /** Lowest link in the chain that keeps failing. The very first serves count straight away. */
  pick(ok, now) {
    for (const it of SERVE) {
      if (this.skip?.includes(it.id)) continue;
      const last = ok.slice(-3).map((s) => s.items.find((i) => i.id === it.id)).filter((i) => i.status !== 'unknown');
      const bad = last.filter((i) => i.status === 'fix').length;
      if (bad >= 2 || (now && ok.length <= 2 && last.at(-1)?.status === 'fix')) return this.setFocus(it.id);
    }
    this.setFocus(null);
  }
}

export class RallyCoach {
  constructor() { this.shots = []; this.track = {}; this.fixed = []; this.poor = 0; }

  /** Speaks only when a mistake repeats (2 of the last 3 of that stroke) or when a mistake it mentioned is fixed. */
  add(shot) {
    this.shots.push(shot);
    if (!shot.quality.ok) {
      this.poor++;
      const last = this.shots.slice(-4);
      if (last.length === 4 && last.every((s) => !s.quality.ok)) { this.shots.push({ kind: 'mark', quality: { ok: true }, m: {} }); return { say: "I can't see you well. Check the phone position", tone: 'poor' }; }
      return { say: null, tone: 'poor' };
    }
    if (shot.kind === 'ground') return { say: null, tone: 'quiet' };
    Object.assign(shot, scoreShot(GROUND, shot.m));
    let fixed = null, cue = null;
    for (const it of GROUND) {
      const r = shot.items.find((i) => i.id === it.id);
      if (r.status === 'unknown') continue;
      const t = (this.track[shot.kind + it.id] ??= { last: [], told: false });
      t.last = [...t.last, r.status].slice(-3);
      if (t.told && t.last.length === 3 && t.last.every((x) => x === 'good')) {
        t.told = false;
        fixed ??= `${shot.kind === 'forehand' ? 'Forehand' : 'Backhand'} ${it.name} fixed`;
        this.fixed.push(`${shot.kind} ${it.name}`);
      } else if (!cue && r.status === 'fix' && t.last.filter((x) => x === 'fix').length >= 2) cue = { t, say: r.check.cues[0] };
    }
    if (fixed) return { say: fixed, tone: 'fixed' };
    if (cue) { cue.t.told = true; cue.t.last = []; return { say: cue.say, tone: 'fix' }; }
    return { say: null, tone: 'quiet' };
  }
}

const HELP = {
  knee: { drill: ['Bounce-up serves', 'Without a ball, sink until you feel your thighs load, pause for one second, then push up off the ground. Do 8, then hit 10 serves with the same pause.'], tip: 'Bend, then go up' },
  toss: { drill: ['Freeze the hand', 'Toss and leave your tossing hand pointing at the ball until it drops past your fingers. Do not hit. Do 10, then hit 10 serves with the same hand.'], tip: 'Tossing hand stays up' },
  trophy: { drill: ['Trophy hold', 'Toss, stop in the trophy position and hold for two seconds: elbow at shoulder height, front shoulder higher. Do 8, then hit 10 serves passing through that position.'], tip: 'Elbow up, front shoulder high' },
  contact: { drill: ['Reach the fence', 'Stand at a fence and touch the highest point you can with your racquet, arm straight. Then hit 10 serves at half speed, reaching for that same height.'], tip: 'Reach up to the ball' },
  finish: { drill: ['Land and hold', 'Hit 10 serves at 70 percent. After each one, land inside the baseline on your front foot and hold your balance for two seconds.'], tip: 'Land forward, balanced' },
  front: { drill: ['Catch it in front', 'Have the ball fed gently and catch it with your hitting hand, well in front of your front hip. Do 10, then hit 10 at the same spot.'], tip: 'Meet the ball in front' },
  follow: { drill: ['Finish and freeze', 'Hit 10 easy balls and freeze with your hitting hand at shoulder height or above. Check it before you recover.'], tip: 'Finish high' },
  lean: { drill: ['Quiet head', 'Hit 10 easy balls and keep your chest upright and your head still until the ball crosses the net.'], tip: 'Stay tall and balanced' },
};
const HELP_G = { ...HELP, knee: { drill: ['Low and load', 'Shadow 10 strokes with your knees bent from the split step until contact. Then hit 10 easy balls the same way.'], tip: 'Stay low to the ball' } };

export const helpFor = (mode, id) => (mode === 'serve' ? HELP : HELP_G)[id];

export function summarize(mode, shots, fixed = [], best = []) {
  const items = mode === 'serve' ? SERVE : GROUND, help = mode === 'serve' ? HELP : HELP_G;
  const all = shots.filter((s) => s.kind !== 'mark');
  const ok = all.filter((s) => s.quality.ok && s.items);
  const rows = items.map((it) => {
    const st = ok.map((s) => s.items.find((i) => i.id === it.id)).filter((i) => i.status !== 'unknown');
    const good = (a) => (a.length ? a.filter((i) => i.status === 'good').length / a.length : null);
    const h = Math.floor(st.length / 2);
    return { id: it.id, name: it.name[0].toUpperCase() + it.name.slice(1), seen: st.length, good: good(st), first: st.length >= 6 ? good(st.slice(0, h)) : null, second: st.length >= 6 ? good(st.slice(h)) : null };
  });
  const judged = rows.filter((r) => r.seen >= Math.min(3, ok.length) && r.seen);
  const top = judged.filter((r) => r.good < 0.7).sort((a, b) => a.good - b.good)[0] ?? null;
  const improved = rows.filter((r) => (mode === 'serve' && fixed.includes(r.id)) || (r.first != null && r.second - r.first >= 0.25));
  // Match reminders: the weakest first, then what is already working, so there are always three when enough was seen.
  const tips = [...judged].sort((a, b) => a.good - b.good).slice(0, 3).map((r) => help[r.id].tip);
  const scored = ok.filter((s) => s.score != null), sorted = [...scored].sort((a, b) => b.score - a.score);
  return {
    mode, total: all.length, judged: ok.length, poor: all.length - all.filter((s) => s.quality.ok).length, rows, top, improved,
    fixed, tips, drill: top ? help[top.id].drill : null,
    best: sorted[0] ?? null, worst: sorted.length > 1 ? sorted.at(-1) : null,
    average: scored.length ? Math.round(mean(scored.map((s) => s.score))) : null,
    consistency: mode === 'serve' ? consistency(shots) : null,
    unseen: ok.length ? rows.filter((r) => r.seen < ok.length * 0.4).map((r) => r.name) : [],
    allTimeBest: best[0]?.score ?? null,
  };
}

/** One serve against the average of your own top three. */
export function compareToBest(shot, best) {
  const b = best.slice(0, 3);
  if (!b.length) return [];
  return SERVE.map((it) => {
    const c = it.checks.find((c) => Number.isFinite(shot.m[c.key]) && b.some((x) => Number.isFinite(x.m[c.key])));
    if (!c) return null;
    const mine = mean(b.map((x) => x.m[c.key]).filter(Number.isFinite));
    return { id: it.id, name: it.name, label: c.label, unit: c.unit, now: shot.m[c.key], best: mine, diff: points(c, shot.m[c.key]) - points(c, mine) };
  }).filter(Boolean);
}
export { pct };
