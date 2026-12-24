// Shot detection and measurements. No browser APIs here, so the same code runs live on the phone and in the tests.
// Lengths are measured in "torso lengths" (shoulders to hips), so distance from the camera does not matter.

const J = {
  L: { sh: 11, el: 13, wr: 15, hip: 23, kn: 25, an: 27 },
  R: { sh: 12, el: 14, wr: 16, hip: 24, kn: 26, an: 28 },
};
const VIS = 0.5;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, v: Math.min(a.v, b.v) });
const seen = (...pts) => pts.every((p) => p.v >= VIS);
const deg = (r) => (r * 180) / Math.PI;
export const pct = (arr, q) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const angle = (a, b, c) => {
  const u = { x: a.x - b.x, y: a.y - b.y }, w = { x: c.x - b.x, y: c.y - b.y };
  return deg(Math.acos(Math.max(-1, Math.min(1, (u.x * w.x + u.y * w.y) / (Math.hypot(u.x, u.y) * Math.hypot(w.x, w.y) || 1)))));
};
// Middle value of each three neighbours: removes one-frame tracking glitches.
const med3 = (a) => a.map((v, i) => (i && i < a.length - 1 ? pct([a[i - 1], v, a[i + 1]], 0.5) : v));

/** MediaPipe landmarks -> points with equal x/y units. aspect = video width / height. */
export function toFrame(t, lm, aspect) {
  if (!lm) return { t, k: null };
  const k = lm.map((p) => ({ x: p.x * aspect, y: p.y, v: p.visibility ?? 0 }));
  const sh = mid(k[11], k[12]), hip = mid(k[23], k[24]);
  return { t, k, sh, hip, torso: dist(sh, hip) };
}

export class ShotDetector {
  constructor({ hand = 'R', mode = 'serve', net = null } = {}) {
    this.hand = hand;
    this.mode = mode;
    // Which side of the picture the net is on (+1 right, -1 left). With the phone on the hitting-arm side this is fixed.
    this.net = net ?? (hand === 'R' ? 1 : -1);
    this.reset();
  }
  reset() {
    this.buf = [];
    this.cand = null;
    this.quietUntil = 0;
    this.busy = false;
  }
  get T() { return this.torso ?? 0.2; }

  /** Feed one frame. Returns null or a finished shot. this.busy = a swing is in progress, so stay silent. */
  push(f) {
    const b = this.buf;
    b.push(f);
    while (b.length && f.t - b[0].t > 6000) b.shift();
    if (!f.k) return this.finishIfDue(f.t);
    this.torso = pct(b.filter((q) => q.k).map((q) => q.torso), 0.7);
    return this.mode === 'serve' ? this.pushServe(f) : this.pushRally(f);
  }

  pushServe(f) {
    const h = J[this.hand], o = J[this.hand === 'R' ? 'L' : 'R'], k = f.k, T = this.T;
    f.up = (k[h.sh].y - k[h.wr].y) / T;
    // Judge the previous frame against its neighbours: the tracker sometimes swaps the two wrists for one frame.
    const n = this.buf.length, g1 = this.buf[n - 2], g2 = this.buf[n - 3];
    const ok3 = g1?.up != null && g2?.up != null;
    const up = ok3 ? pct([f.up, g1.up, g2.up], 0.5) : f.up, at = ok3 ? g1.t : f.t;
    const tossUp = (k[o.sh].y - k[o.wr].y) / T;
    if (tossUp > 0.2) this.tossAt = f.t;
    this.busy = f.t - (this.tossAt ?? -1e9) < 900 || !!this.cand;
    if (f.t > this.quietUntil) {
      const armed = f.t - (this.tossAt ?? -1e9) < 1300;
      // Contact = the last moment the hitting hand is still near its highest point, just before it whips down.
      if (up > 0.45 && armed && (!this.cand || up >= 0.8 * this.cand.up)) this.cand = { t: at, up: Math.max(up, this.cand?.up ?? 0) };
    }
    return this.finishIfDue(f.t);
  }

  finishIfDue(t) {
    const c = this.cand;
    if (!c || t - c.t < (this.mode === 'serve' ? 750 : 450)) return null;
    this.cand = null;
    if (this.mode !== 'serve') { this.quietUntil = t + 300; return analyzeGround(this.buf, c.t, this); }
    // A real swing comes down fast. A stretch, a wave or an abandoned toss does not.
    const h = J[this.hand];
    const after = this.buf.filter((q) => q.k && q.t > c.t && q.t <= c.t + 500);
    const low = Math.min(...after.map((q) => (q.k[h.sh].y - q.k[h.wr].y) / this.T));
    if (!after.length || c.up - low < 0.9) return null;
    this.quietUntil = t + 1200;
    this.tossAt = null;
    this.busy = false;
    return analyzeServe(this.buf, c.t, this);
  }

  pushRally(f) {
    const w = J[this.hand].wr, b = this.buf, T = this.T;
    // Hand speed relative to the hips, in torso lengths per second, over about 80 ms.
    let i = b.length - 2;
    while (i >= 0 && (f.t - b[i].t < 75 || !b[i].k)) i--;
    if (i < 0 || f.t - b[i].t > 250) return this.finishIfDue(f.t);
    const a = b[i], s = J[this.hand].sh;
    const vx = (f.k[w].x - f.hip.x - (a.k[w].x - a.hip.x)) / T, vy = (f.k[w].y - f.hip.y - (a.k[w].y - a.hip.y)) / T;
    f.speed = Math.hypot(vx, vy) / ((f.t - a.t) / 1000);
    f.mt = (f.t + a.t) / 2;
    const high = (f.k[s].y - f.k[w].y) / T;
    this.busy = f.speed > 3 || !!this.cand;
    if (f.t > this.quietUntil && f.speed > 6 && high < 0.9 && seen(f.k[w], a.k[w]) && (!this.cand || f.speed > this.cand.speed))
      this.cand = { t: f.mt, speed: f.speed };
    return this.finishIfDue(f.t);
  }
}

/** Was the player seen well enough around the shot to say anything? */
function quality(fr, from, to, ids) {
  const w = fr.filter((q) => q.t >= from && q.t <= to), g = w.filter((q) => q.k);
  if (g.length < 6) return { ok: false, why: 'lost' };
  let gap = 0;
  for (let i = 1; i < g.length; i++) gap = Math.max(gap, g[i].t - g[i - 1].t);
  const fps = (g.length - 1) / ((g.at(-1).t - g[0].t) / 1000);
  const vis = mean(g.map((q) => mean(ids.map((i) => (q.k[i].v >= VIS ? 1 : 0)))));
  const inside = mean(g.map((q) => (ids.every((i) => q.k[i].y > -0.02 && q.k[i].y < 1.02) ? 1 : 0)));
  const why = fps < 11 || gap > 300 ? 'slow' : inside < 0.75 ? 'frame' : vis < 0.8 ? 'unclear' : null;
  return { ok: !why, why, fps, vis, inside };
}

/** Knee angle from how much hip-to-ankle shortens. Works even when the knee points at the camera. */
const kneeFrom = (d, full) => 2 * deg(Math.asin(Math.min(1, d / full)));

export function analyzeServe(buf, tc, { hand, T }) {
  const h = J[hand], o = J[hand === 'R' ? 'L' : 'R'];
  const all = buf.filter((q) => q.k);
  const q = quality(buf, tc - 1300, tc + 500, [h.sh, h.wr, h.hip, h.kn, h.an, o.sh, o.wr, o.hip, o.an]);
  // m = the scored measurements. d = extra detail that explains them. at = key moments, in ms from contact.
  const shot = { kind: 'serve', t: tc, quality: q, m: {}, d: {}, at: { contact: 0 } };
  if (!q.ok) return shot;
  const win = (a, b) => all.filter((f) => f.t >= tc + a && f.t <= tc + b);
  const m = shot.m;
  const near = win(-130, 130);

  // 2. Tossing arm (measured first because it gives the timing of the rest)
  const armO = pct(all.map((f) => dist(f.k[o.sh], f.k[o.el]) + dist(f.k[o.el], f.k[o.wr])), 0.9);
  const tw = win(-1700, -60).filter((f) => seen(f.k[o.sh], f.k[o.wr]));
  const rise = med3(tw.map((f) => (f.k[o.sh].y - f.k[o.wr].y) / armO));
  let tossT = tc - 700;
  if (tw.length >= 6) {
    const top = Math.max(...rise), i = rise.indexOf(top);
    tossT = tw[i].t;
    m.tossUp = top;
    let j = tw.length - 1;
    while (j > 0 && rise[j] < 0.5) j--;
    m.tossDrop = (tc - tw[j].t) / 1000; // seconds between the arm coming down and contact
  }

  // 1. Knee bend
  const legs = [h, o].map((s) => {
    const full = pct(buf.filter((f) => f.k && f.t < tc - 150 && seen(f.k[s.hip], f.k[s.an])).map((f) => dist(f.k[s.hip], f.k[s.an])), 0.85);
    const load = all.filter((f) => f.t >= Math.min(tossT, tc - 500) - 250 && f.t <= tc - 80 && seen(f.k[s.hip], f.k[s.an]));
    return full && load.length > 4 ? med3(load.map((f) => dist(f.k[s.hip], f.k[s.an]) / full)) : null;
  });
  if (legs[0] && legs[1]) {
    const n = Math.min(legs[0].length, legs[1].length);
    m.knee = kneeFrom(Math.min(...Array.from({ length: n }, (_, i) => (legs[0].at(-1 - i) + legs[1].at(-1 - i)) / 2)), 1);
  }

  // 3. Trophy position. Shoulder tilt can only be read when the shoulders are not pointing at the camera.
  const tr = all.filter((f) => f.t >= tossT - 150 && f.t <= tc - 120 && seen(f.k[h.sh], f.k[o.sh], f.k[h.el]));
  if (tr.length > 3) {
    const wide = tr.filter((f) => Math.abs(f.k[o.sh].x - f.k[h.sh].x) > 0.3 * T);
    if (wide.length > 2) m.tilt = Math.max(...med3(wide.map((f) => deg(Math.atan2(f.k[h.sh].y - f.k[o.sh].y, Math.abs(f.k[o.sh].x - f.k[h.sh].x))))));
    const elb = tr.filter((f) => f.t >= tc - 650 && f.t <= tc - 200);
    if (elb.length > 2) m.elbow = pct(elb.map((f) => angle(f.k[h.hip], f.k[h.sh], f.k[h.el])), 0.5);
  }

  // 4. Contact
  const armH = pct(all.map((f) => dist(f.k[h.sh], f.k[h.el]) + dist(f.k[h.el], f.k[h.wr])), 0.9);
  const c = near.filter((f) => seen(f.k[h.sh], f.k[h.wr]));
  if (c.length > 1) {
    m.arm = Math.max(...c.map((f) => angle(f.k[h.sh], f.k[h.el], f.k[h.wr])));
    m.reach = Math.max(...c.map((f) => (f.k[h.sh].y - f.k[h.wr].y) / armH));
  }

  // 5. Finish. The net is on the side of the tossing shoulder while the player stands sideways.
  const st = win(-1500, -500);
  const side = st.length ? pct(st.map((f) => (f.k[o.sh].x - f.k[h.sh].x) / T), 0.5) : 0;
  const end = win(450, 760);
  if (st.length && end.length) {
    const lean = mean(end.map((f) => Math.abs(deg(Math.atan2(f.sh.x - f.hip.x, f.hip.y - f.sh.y)))));
    if (seen(end.at(-1).sh, end.at(-1).hip)) m.lean = lean;
    if (Math.abs(side) > 0.35) m.forward = ((mean(end.map((f) => f.hip.x)) - pct(st.map((f) => f.hip.x), 0.5)) * Math.sign(side)) / T;
  }
  const down = win(0, 760).filter((f) => f.k[h.wr].v >= VIS);
  if (down.length > 3) m.through = Math.max(...down.map((f) => (f.k[h.wr].y - f.k[h.sh].y) / T));
  serveDetail(shot, { all, win, near, tossT, tossSeen: tw.length >= 6, h, o, T, tc, armO });
  return shot;
}

/** The why behind the scored numbers: timing, legs, shoulders and head around contact.
 *  Tried and left out because one camera cannot read them reliably: elbow fold in the racquet drop, knee angle at contact. */
function serveDetail(shot, { all, win, near, tossT, tossSeen, h, o, T, tc, armO }) {
  const { d, at } = shot, r = (f) => Math.round(f - tc);
  const legFull = [h, o].map((s) => pct(all.filter((f) => f.t < tc - 150 && seen(f.k[s.hip], f.k[s.an])).map((f) => dist(f.k[s.hip], f.k[s.an])), 0.85));
  const bend = (f) => [h, o].map((s, i) => (legFull[i] && seen(f.k[s.hip], f.k[s.an]) ? dist(f.k[s.hip], f.k[s.an]) / legFull[i] : null));
  const legs = all.map((f) => ({ t: f.t, b: bend(f) })).filter((x) => x.b[0] != null && x.b[1] != null).map((x) => ({ t: x.t, v: (x.b[0] + x.b[1]) / 2 }));
  const sm = med3(legs.map((x) => x.v));
  let low = null;
  legs.forEach((x, i) => { if (x.t >= Math.min(tossT, tc - 500) - 250 && x.t <= tc - 80 && (low == null || sm[i] < sm[low])) low = i; });
  if (low != null) { at.bend = r(legs[low].t); d.loadAt = -at.bend / 1000; }

  if (tossSeen) {
    at.toss = r(tossT);
    d.tossAt = -at.toss / 1000;
    const st = all.filter((f) => Math.abs(f.t - tossT) <= 120 && seen(f.k[o.sh], f.k[o.el], f.k[o.wr]));
    if (st.length > 1) d.tossElbow = pct(st.map((f) => angle(f.k[o.sh], f.k[o.el], f.k[o.wr])), 0.5);
    let i = all.findIndex((f) => f.t >= tossT);
    while (i > 0 && all[i].t > tossT - 1600 && (all[i].k[o.sh].y - all[i].k[o.wr].y) / armO > -0.5) i--;
    if (i > 0) d.tempo = (tc - all[i].t) / 1000;
  }
  const stand = win(-3000, -1300);
  const hipUp = near.filter((f) => seen(f.hip));
  if (stand.length > 4 && hipUp.length) d.rise = (pct(stand.map((f) => f.hip.y), 0.5) - Math.min(...win(-60, 200).map((f) => f.hip.y))) / T;
  const c = win(-70, 70).filter((f) => seen(f.sh, f.hip));
  if (c.length > 1) {
    d.leanHit = mean(c.map((f) => Math.abs(deg(Math.atan2(f.sh.x - f.hip.x, f.hip.y - f.sh.y)))));
    const w = c.filter((f) => Math.abs(f.k[o.sh].x - f.k[h.sh].x) > 0.25 * T);
    if (w.length > 1) d.over = mean(w.map((f) => deg(Math.atan2(f.k[o.sh].y - f.k[h.sh].y, Math.abs(f.k[o.sh].x - f.k[h.sh].x)))));
    const head = (a) => (a.length > 1 ? mean(a.map((f) => (f.sh.y - f.k[0].y) / T)) : null);
    const before = head(win(-600, -250).filter((f) => seen(f.k[0], f.sh))), hit = head(c.filter((f) => seen(f.k[0])));
    if (before != null && hit != null) d.headDrop = before - hit;
  }
  const body = stand.filter((f) => seen(f.k[27], f.k[28]));
  if (body.length > 4) d.stance = pct(body.map((f) => Math.abs(f.k[27].x - f.k[28].x)), 0.5) / T;
  at.trophy = Math.min(-350, Math.max(at.toss ?? -600, -650));
  at.finish = 500;
}

export function analyzeGround(buf, tc, { hand, T, net }) {
  const h = J[hand], o = J[hand === 'R' ? 'L' : 'R'];
  const q = quality(buf, tc - 600, tc + 400, [h.sh, h.wr, h.hip, h.an, o.sh, o.hip, o.an]);
  const all = buf.filter((f) => f.k), win = (a, b) => all.filter((f) => f.t >= tc + a && f.t <= tc + b);
  const shot = { kind: 'ground', t: tc, quality: q, m: {}, d: {}, at: { contact: 0, finish: 350 } }, m = shot.m, d = shot.d;
  const prep = win(-700, -120), hit = win(-60, 60), end = win(100, 450);
  if (!q.ok || prep.length < 3 || !hit.length || end.length < 2) { shot.quality = { ...q, ok: false, why: q.why ?? 'lost' }; return shot; }
  // Forehand: the free shoulder points at the net in the backswing. Backhand: the hitting shoulder does.
  const turn = pct(prep.map((f) => ((f.k[o.sh].x - f.k[h.sh].x) * net) / T), 0.5);
  shot.turn = turn;
  shot.kind = Math.abs(turn) < 0.12 ? 'ground' : turn > 0 ? 'forehand' : 'backhand';
  const legs = [h, o].map((s) => {
    const full = pct(all.map((f) => dist(f.k[s.hip], f.k[s.an])), 0.9);
    return pct(win(-400, 50).map((f) => dist(f.k[s.hip], f.k[s.an]) / full), 0.2);
  });
  m.knee = kneeFrom((legs[0] + legs[1]) / 2, 1);
  // Distance in front is only visible side-on. Wide shoulders most of the time mean the phone is in front or behind.
  shot.sideOn = pct(all.map((f) => Math.abs(f.k[11].x - f.k[12].x) / T), 0.5) < 0.42;
  if (shot.sideOn) m.front = mean(hit.map((f) => (f.k[h.wr].x - f.hip.x) * net)) / T;
  m.follow = Math.max(...end.map((f) => (f.k[h.sh].y - f.k[h.wr].y) / T));
  m.lean = mean(end.map((f) => Math.abs(deg(Math.atan2(f.sh.x - f.hip.x, f.hip.y - f.sh.y)))));
  // Contact this far behind the hip means the view was misread, not that the shot was late.
  if (m.front < -0.4) delete m.front;
  // Detail that explains the scored numbers. Arm bend at contact was tried and left out: one camera cannot read it.
  d.height = mean(hit.map((f) => (f.hip.y - f.k[h.wr].y) / T)); // 0 = hip height, 1 = shoulder height
  const load = win(-700, 50), hips = med3(load.map((f) => f.hip.y));
  const low = Math.max(...hips);
  shot.at.bend = Math.round(load[hips.indexOf(low)].t - tc);
  d.upEarly = (low - mean(hit.map((f) => f.hip.y))) / T; // how far the hips have already risen at contact
  d.base = pct(win(-250, 100).map((f) => dist(f.k[o.an], f.k[h.an])), 0.5) / T;
  return shot;
}
