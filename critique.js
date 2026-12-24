// The detailed breakdown after a session: what went wrong, why, what it costs and how to fix it.
// Pure logic, no browser APIs. Rule: a cause is only stated as measured when it showed up in the same shots.
// Anything the camera cannot see goes under "check yourself".
import { SERVE, GROUND, passes, helpFor } from './coach.js';

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const num = Number.isFinite;
export const fmt = (v, u) => (u === '%' ? Math.max(0, Math.min(100, Math.round(v * 100))) + '%' : u === '°' ? Math.round(v) + '°' : u === 's' ? v.toFixed(2) + ' s' : Math.abs(v).toFixed(2) + ' torso lengths');
const side = (pos, neg) => (v) => `${Math.abs(v).toFixed(2)} torso lengths ${v < 0 ? neg : pos}`;

const scored = (items) => Object.fromEntries(items.flatMap((i) => i.checks.map((c) => [c.key, { item: i.id, label: c.label, unit: c.unit, pass: c.pass, up: c.zero < c.full, bad: (v) => !passes(c, v) }])));
const extra = (label, unit, pass, up) => ({ label, unit, pass, up, bad: (v) => (up ? v < pass : v > pass) });

/* tol: a change smaller than this is measurement noise, so it is never reported as a difference.
   causes: [measurement, how it leads to this fault]. check: causes one camera cannot see. */
const SERVE_FAULTS = {
  tempo: { ...extra('Time from toss to contact', 's', 0.95, true), tol: 0.15, title: 'The whole motion is rushed', drill: ['Count it out', 'Shadow 8 serves saying "down, up, hit" at an even pace. Then hit 10 keeping the same count.'],
    cost: 'Every position after the toss gets squeezed: less bend, less turn, less time to line up the ball.',
    causes: [], check: ['The toss is too low, so you have to hurry to reach it.'],
    fix: ['Start slower. The first half of the motion should feel lazy.', 'Toss a little higher, so the ball is just past its peak when you hit it.', 'Speed up only once the hitting arm starts going up.'], feel: 'Slow, slow, fast.', done: 'The time from toss to contact stays above 0.95 s.' },
  knee: { tol: 10, title: 'Not enough knee bend', cost: 'Your legs are where the serve starts. Without them the arm and shoulder have to make all the pace, and you hit from a lower point.',
    causes: [['tempo', 'The motion is too quick to leave time for a bend'], ['loadAt', 'You bend early and are already coming back up when the swing starts']],
    check: ['Feet too close together, which makes a deep bend feel unstable.', 'Bending at the waist instead of the knees. Your chest should stay up.'],
    fix: ['Set your feet about shoulder width apart, weight even.', 'Start to sink as your tossing hand passes your face.', 'Reach the lowest point when the tossing arm is at the top. Chest up, knees over your toes.', 'Push up through the ground before you swing the arm.'], feel: 'Your thighs working, not your back.', done: 'Knee angle of 138° or less. A smaller number is a deeper bend.' },
  loadAt: { ...extra('Deepest bend before contact', 's', 0.9, false), tol: 0.15, item: 'knee', title: 'You bend too early, then wait', drill: ['No stop at the bottom', 'Shadow 8 serves where you go down and up in one move, like a bounce. Then hit 10, starting the bend only when the tossing hand passes your face.'], cost: 'The push fades while you wait. You have bent your knees, but most of the energy is gone when you swing.',
    causes: [['tossAt', 'The tossing arm also peaks early, so everything is loaded before the ball is ready']], check: ['The toss is so high that you wait for it to drop.'],
    fix: ['Let the bend happen with the toss, not before it.', 'Stay sinking until the ball is near its peak.', 'Go down and up in one move, with no stop at the bottom.'], feel: 'A spring, not a chair.', done: 'The deepest bend comes less than 0.9 s before contact.' },
  tossUp: { tol: 0.1, title: 'The tossing arm does not go all the way up', cost: 'The toss gets less accurate, your shoulders stay level, and you lose the tilt that lets you hit up.',
    causes: [['tossElbow', 'The tossing elbow bends, so the arm never gets long'], ['tempo', 'The motion is rushed and the arm is cut short']], check: ['Flicking the ball with your wrist or fingers instead of lifting it.'],
    fix: ['Hold the ball in your fingertips, arm straight.', 'Lift from the shoulder and let go at about eye level.', 'Keep lifting after the ball has left, until your fingers point at it.'], feel: 'Placing the ball on a high shelf.', done: 'Arm raised 80% or more.' },
  tossElbow: { ...extra('Tossing arm straightness', '°', 150, true), tol: 10, item: 'toss', title: 'The tossing elbow bends', cost: 'A bent arm throws the ball along a curve, so it lands in a different place each time and you have to adjust your swing to it.',
    causes: [], check: ['Gripping the ball in your palm.', 'Tossing with the forearm instead of the whole arm.'],
    fix: ['Lock the elbow softly before you start.', 'Move the arm from the shoulder only, like a lift door going up.', 'Let the ball leave your fingers with no spin.'], feel: 'One long lever from shoulder to fingertips.', done: 'Tossing arm straightness of 150° or more at the top.' },
  tossDrop: { tol: 0.12, title: 'The tossing arm drops too early', cost: 'When that arm falls, the front shoulder and chest fall with it. You lose height and pull the ball down, often into the net.',
    causes: [['tossAt', 'The arm reaches the top too early and has nothing left to do but come down'], ['headDrop', 'Your head comes down before contact and takes the front side with it']], check: ['Using the tossing arm to pull yourself round into the hit.'],
    fix: ['Leave the hand pointing at the ball until the hitting elbow starts to go up.', 'Then fold it into your stomach. Do not let it swing down past your hip.', 'Practise 10 tosses where you catch the ball with that same arm still high.'], feel: 'Your front side stays tall while you swing.', done: 'The arm comes down less than 0.65 s before contact.' },
  tossAt: { ...extra('Tossing arm at the top before contact', 's', 0.95, false), tol: 0.15, item: 'toss', title: 'The toss and the swing are out of step', drill: ['Arms together', 'Without a ball, take both arms down together and up together, 10 times without stopping. Then hit 10 serves with a toss only as high as you can reach with the racquet.'], cost: 'There is a gap where you stand and wait. The load leaks away and you restart the swing from still.',
    causes: [], check: ['The toss is too high.', 'The hitting arm starts late, after the toss has gone up.'],
    fix: ['Start both arms together: down together, up together.', 'Lower the toss until you hit it just after its peak.', 'Do not stop in the trophy position. Pass through it.'], feel: 'Both arms on the same string.', done: 'The arm peaks less than 0.95 s before contact.' },
  elbow: { tol: 10, title: 'The hitting elbow is too low', cost: 'A low elbow makes you push the ball instead of throwing the racquet at it, and it loads the shoulder.',
    causes: [['tempo', 'There is no time to get the arm up'], ['tossAt', 'The two arms do not go up together']], check: ['Holding the racquet too tightly, which stops the arm lifting.'],
    fix: ['As the tossing arm goes up, lift the hitting elbow back and up to shoulder height.', 'Keep the elbow in line with both shoulders, not behind your back.', 'Keep the grip loose, about 3 out of 10.'], feel: 'The position just before you throw a ball hard.', done: 'Elbow lift of 75° or more.' },
  tilt: { tol: 7, title: 'The shoulders stay level when you load', cost: 'With level shoulders you swing forward instead of up, so the ball clears the net by less and you have less room for error.',
    causes: [['tossUp', 'The tossing arm is not high enough to lift the front shoulder'], ['tossDrop', 'The tossing arm falls early and takes the front shoulder with it'], ['knee', 'The knees stay straight, so the back side cannot drop']], check: ['Not pushing the front hip toward the net as you load.'],
    fix: ['Send the front hip slightly toward the net as you bend.', 'Point the tossing arm up, and let the back shoulder sink.', 'Hold that tilt until the legs start pushing.'], feel: 'A stretch down the front side of your body.', done: 'The front shoulder is at least 12° higher than the back one.' },
  headDrop: { ...extra('Head drops before contact', '%', 0.1, false), say: (v) => `${Math.max(0, Math.round(v * 100))}% of a torso length`, goal: '10% of a torso length or less', tol: 0.05, item: 'contact', title: 'Your head comes down before you hit', cost: 'Your chest follows your head. You lose height and stop seeing the ball at the moment that matters most.',
    causes: [], check: ['Looking to see where the serve is going.'],
    fix: ['Keep your chin up and your eyes on the contact point.', 'Stay looking up for a beat after the hit.', 'Only then look for the ball in the box.'], feel: 'Watch the strings hit the ball.', done: 'The head stays within 10% of a torso length of where it was.' },
  arm: { tol: 10, title: 'The arm is bent at contact', cost: 'You hit from lower down, with a shorter lever. That means less height over the net and less racquet speed.',
    causes: [['leanHit', 'Your body leans over, which happens when you chase a toss in the wrong place'], ['tempo', 'The swing is rushed and the arm does not finish going up'], ['tossDrop', 'The front side collapses early and leaves no room to extend']], check: ['The toss is too low or too close to your head.', 'A forehand grip, which makes you hit with a bent arm.'],
    fix: ['Toss higher and a little further in front.', 'Swing up at the ball, not forward at the box.', 'Hit the ball at the top of your reach, with a loose, long arm.'], feel: 'Reaching for something just out of reach.', done: 'Arm straightness of 150° or more at contact.' },
  reach: { tol: 0.07, title: 'You make contact too low', cost: 'Every centimetre you give up makes the box smaller. Low contact is a common reason for serves in the net.',
    causes: [['arm', 'The arm is still bent when you hit'], ['tossDrop', 'The tossing arm drops early and pulls the front side down'], ['over', 'The shoulders stay flat, so the hitting shoulder never gets on top'], ['headDrop', 'Your head comes down and takes your chest with it'], ['knee', 'The legs do not push you up'], ['leanHit', 'You lean sideways instead of going up']], check: ['Letting the ball drop too far before you hit it.'],
    fix: ['Hit the ball just after its peak. Do not wait for it to fall.', 'Drive up with the legs first, then the shoulder, then the arm.', 'Finish the reach before the racquet goes forward.'], feel: 'Hitting up and over a wall.', done: 'Reach of 72% or more.' },
  over: { ...extra('Hitting shoulder above the other at contact', '°', 20, true), tol: 7, item: 'contact', title: 'The shoulders do not swap over', cost: 'In a full serve the hitting shoulder ends up on top. If it does not, you lose reach, and the shoulder joint takes more strain.',
    causes: [['tilt', 'You never tilted in the load, so there is nothing to swing from'], ['tossDrop', 'The front side has already dropped before the swing']], check: ['Turning flat, like a forehand, instead of up and over.'],
    fix: ['Load with the front shoulder up and the back shoulder down.', 'As you swing, trade places: front shoulder down, hitting shoulder up.', 'Think cartwheel, not merry-go-round.'], feel: 'Your hitting shoulder close to your ear.', done: 'The hitting shoulder is at least 20° higher at contact.' },
  leanHit: { ...extra('Body lean at contact', '°', 28, false), tol: 6, item: 'contact', title: 'You lean a long way over at contact', cost: 'You are adjusting to the ball instead of hitting your own swing. Balance goes, and accuracy goes with it.',
    causes: [['tossElbow', 'The tossing elbow bends, and that moves the toss around']], check: ['The toss is too far to the side or behind you. I cannot see the ball, so let one drop and see where it lands.'],
    fix: ['Toss and let the ball bounce. It should land about one shoe length inside the baseline, in line with your hitting shoulder.', 'Do not swing at a bad toss. Catch it and start again.'], feel: 'Tall and long, not folded.', done: 'Body lean of 28° or less at contact.' },
  forward: { say: side('forward', 'backward'), tol: 0.15, title: 'You do not move into the court', cost: 'Your weight stays behind the ball, so the arm works alone and you start the next shot from further back.',
    causes: [['knee', 'There is little push from the legs to carry you forward'], ['leanHit', 'You go sideways after the toss instead of forward']], check: ['The toss is straight above you or behind you. It should be in front.'],
    fix: ['Toss further into the court.', 'Push off the back foot, up and forward.', 'Land on your front foot, inside the baseline.'], feel: 'Falling into the court and catching yourself.', done: 'The hips move at least 0.12 torso lengths forward.' },
  lean: { tol: 7, title: 'You lose balance on the landing', cost: 'You are late for the next ball, and it usually means something earlier went off line.',
    causes: [['leanHit', 'You were already leaning over when you hit'], ['tempo', 'The motion is too rushed to stay in control'], ['headDrop', 'Your head drops and pulls your body over']], check: ['Swinging harder than you can control. Try 70% effort.'],
    fix: ['Land on the front foot with that knee soft.', 'Let the back leg kick behind you as a counterweight.', 'Hold the landing for two seconds.'], feel: 'You could stop there and stand still.', done: 'Lean after landing of 38° or less.' },
  through: { tol: 0.12, title: 'The swing stops short', cost: 'Stopping early means you were slowing down before contact. That costs pace and jars the elbow and shoulder.',
    causes: [['arm', 'A bent arm at contact leaves a short, blocked finish']], check: ['Steering the ball to keep it in.', 'A tight grip.'],
    fix: ['Relax your grip before you start.', 'Let the racquet finish past your opposite hip.', 'Trust the swing. Aim higher over the net instead of slowing down.'], feel: 'The racquet pulls your arm through.', done: 'The hand finishes well below the shoulder, 75% or more.' },
};

const GROUND_FAULTS = {
  base: { ...extra('Feet apart at contact', 'torso', 0.4, true), tol: 0.15, item: 'knee', title: 'Your feet are too close together', cost: 'With a narrow base you cannot bend, push or stay still while you swing.',
    causes: [], check: ['Too few small steps before the shot.'], fix: ['Split step as the other player hits.', 'Take small steps to the ball and one wide step into the shot.', 'Be set before the ball bounces.'], feel: 'Wide and low, like a goalkeeper.', done: 'Feet at least 0.4 torso lengths apart when you hit.' },
  knee: { tol: 12, title: 'You stay too upright', cost: 'You reach down with your arm instead of your legs. The swing changes for every ball height, and you get no lift from the ground.',
    causes: [['base', 'Your feet are too close together to bend']], check: ['Arriving late, so there is no time to sit down.'], fix: ['Bend at the split step and stay there.', 'Get your hips down to the ball, chest up.', 'Push up through the shot, not before it.'], feel: 'Sitting on a high stool.', done: 'Knee angle of 152° or less.' },
  upEarly: { ...extra('Hips already risen at contact', 'torso', 0.12, false), tol: 0.05, item: 'knee', title: 'You stand up before you hit', cost: 'Your swing rises with you, so you hit the ball thin or high on the strings.',
    causes: [['base', 'A narrow base makes it hard to stay down']], check: ['Lifting your head to see where the ball goes.'], fix: ['Stay down until the ball has left the strings.', 'Keep your head at the same height from backswing to contact.'], feel: 'A low ceiling just above your head.', done: 'The hips have risen less than 0.12 torso lengths at contact.' },
  front: { say: side('in front of the hips', 'behind the hips'), tol: 0.15, title: 'You hit the ball too late', cost: 'Late contact opens the racquet face and leaves only your arm to push. The ball goes wide or sits up short.',
    causes: [['base', 'You are not set, so you hit where the ball is, not where you want it'], ['height', 'You let the ball drop and come into your body']], check: ['The racquet goes back late. It should be back before the ball bounces.', 'Standing too close to the bounce.'], fix: ['Turn your shoulders as soon as you know which side it is.', 'Have the racquet back before the bounce.', 'Step toward the ball and meet it in front of your front hip.'], feel: 'You can see the ball and the racquet together.', done: 'The hand is at least 0.3 torso lengths ahead of the hips.' },
  height: { ...extra('Contact height', 'torso', 0, true), tol: 0.15, item: 'front', say: side('above the hips', 'below the hips'), goal: 'hip height or higher', title: 'You let the ball drop below your hips', cost: 'You have to lift the ball over the net, which takes pace off it and gives your opponent time.',
    causes: [['knee', 'You are not getting low enough for the balls that do stay low']], check: ['Standing too far back and waiting for the ball.'], fix: ['Move forward and take the ball nearer the top of its bounce.', 'If it is low, bend to it. Do not drop the racquet head.'], feel: 'Going to get the ball.', done: 'Contact between your hips and your chest.' },
  follow: { say: side('above the shoulder', 'below the shoulder'), goal: 'shoulder height or higher', tol: 0.15, title: 'The follow-through is too low or too short', cost: 'The racquet slows down before contact, so you lose both the topspin and the depth.',
    causes: [['front', 'Late contact leaves no room to swing out'], ['knee', 'With no lift from the legs, the swing stays flat']], check: ['Steering the ball instead of swinging.', 'A tight grip.'], fix: ['Swing from low to high.', 'Let the hand finish at shoulder height or above.', 'Hold the finish for one beat.'], feel: 'Elbow pointing at the target at the end.', done: 'The hand finishes at shoulder height or higher.' },
  lean: { tol: 6, title: 'You lose balance through the shot', cost: 'Your head moves, so the contact point moves. You also recover late.',
    causes: [['base', 'A narrow base tips over easily'], ['upEarly', 'You stand up during the swing'], ['front', 'You are reaching back for a late ball']], check: ['Still running when you hit.'], fix: ['Get set first, then swing.', 'Keep your head still until the ball crosses the net.', 'Finish with your chest over your feet.'], feel: 'You could hold the finish for two seconds.', done: 'Body lean of 25° or less.' },
};
const table = (items, faults) => {
  const s = scored(items);
  return Object.fromEntries(Object.entries(faults).map(([k, f]) => [k, { key: k, ...s[k], ...f }]));
};
const FAULTS = { serve: table(SERVE, SERVE_FAULTS), rally: table(GROUND, GROUND_FAULTS) };

const val = (s, k) => s.m[k] ?? s.d?.[k];
const show = (f, v) => (f.say ? f.say(v) : fmt(v, f.unit));
const target = (f) => f.goal ?? `${fmt(f.pass, f.unit)} or ${f.up ? 'more' : 'less'}`;

/** One group of shots (all serves, or all forehands) taken apart. Shots keep their number in the session. */
function study(mode, shots, word) {
  const faults = FAULTS[mode];
  const F = Object.values(faults), found = [], good = [], rare = [];
  for (const f of F) {
    const rows = shots.map((s) => ({ s, v: val(s, f.key) })).filter((r) => num(r.v));
    // Seen on too few shots to say anything about a habit.
    if (!rows.length || (rows.length < 3 && rows.length < shots.length / 2)) { rare.push(f.label); continue; }
    const bad = rows.filter((r) => f.bad(r.v)), rate = bad.length / rows.length;
    if (!(bad.length >= 2 && rate >= 0.3) && !(shots.length <= 2 && bad.length)) { if (rows.length >= 3 && rate <= 0.2) good.push(f); continue; }
    const by = [...rows].sort((a, b) => (f.up ? a.v - b.v : b.v - a.v)), avg = mean(rows.map((r) => r.v));
    const saw = [`Average ${show(f, avg)}, target ${target(f)}.`];
    if (rows.length > 1) saw.push(`Worst: ${show(f, by[0].v)} on number ${by[0].s.n}. Best: ${show(f, by.at(-1).v)} on number ${by.at(-1).s.n}.`);
    let worse = false;
    if (rows.length >= 9) {
      const k = Math.floor(rows.length / 3), a = mean(rows.slice(0, k).map((r) => r.v)), z = mean(rows.slice(-k).map((r) => r.v));
      if (Math.abs(a - z) > 1.5 * f.tol) saw.push(!(worse = (z > a) !== f.up) ? `It improved as you went on: ${show(f, a)} at the start, ${show(f, z)} at the end.` : `It got worse as you went on: ${show(f, a)} at the start, ${show(f, z)} at the end. That is often tired legs or lost focus.`);
    }
    const why = [];
    for (const [k, how] of f.causes) {
      const c = faults[k], both = bad.filter((r) => num(val(r.s, k))), hit = both.filter((r) => c.bad(val(r.s, k)));
      if (!hit.length || hit.length / both.length < 0.5 || (hit.length < 2 && shots.length > 2)) continue;
      const w = { key: k, n: hit.length, text: `${how}. Seen in ${hit.length} of the ${both.length} ${word}s with this fault.` };
      // The player's own evidence: the same measurement on shots with and without the cause.
      const on = rows.filter((r) => num(val(r.s, k)) && c.bad(val(r.s, k))).map((r) => r.v), off = rows.filter((r) => num(val(r.s, k)) && !c.bad(val(r.s, k))).map((r) => r.v);
      if (on.length >= 3 && off.length >= 3) {
        const d = (mean(off) - mean(on)) * (f.up ? 1 : -1);
        w.proof = d > f.tol;
        if (w.proof) w.text += ` When that part was right, this number averaged ${show(f, mean(off))}. When it was wrong, ${show(f, mean(on))}.`;
        else w.text += ' But this number was about the same without it, so it is probably not the main reason.';
      }
      why.push(w);
    }
    why.sort((a, b) => (b.proof === true) - (a.proof === true) || (a.proof === false) - (b.proof === false) || b.n - a.n);
    found.push({ worse, key: f.key, item: f.item, title: f.title, rate, bad: bad.length, seen: rows.length, saw, why, check: f.check, cost: f.cost, fix: f.fix, feel: f.feel, done: f.done, drill: f.drill ?? helpFor(mode, f.item).drill, tip: f.item ? helpFor(mode, f.item).tip : f.feel, leads: [] });
  }
  // Everything a fault leads to, directly or through another fault, so the start of a chain ranks above its middle.
  const next = (k) => found.filter((x) => x.why.some((w) => w.key === k && w.proof !== false));
  for (const x of found) {
    const reached = new Set(), go = (k) => next(k).forEach((y) => { if (y !== x && !reached.has(y)) { reached.add(y); go(y.key); } });
    go(x.key);
    x.leads = [...reached].map((y) => y.title);
  }
  // Start with the fault behind the most others. On a tie, the more frequent one, then the earlier one in the motion.
  const order = Object.keys(faults), weight = (x) => x.rate * (1 + 0.5 * x.leads.length) * (x.item ? 1 : 0.9);
  found.sort((a, b) => weight(b) - weight(a) || order.indexOf(a.key) - order.indexOf(b.key));
  return { found, rare, good: good.map((f) => ({ key: f.key, label: f.label, avg: show(f, mean(shots.map((s) => val(s, f.key)).filter(num))) })) };
}

/** One shot, measurement by measurement, in the order the motion happens. */
export function breakdown(mode, s) {
  const F = FAULTS[mode], rows = Object.values(F).filter((f) => num(val(s, f.key))).map((f) => ({ key: f.key, label: f.label, title: f.title, value: show(f, val(s, f.key)), target: target(f), bad: f.bad(val(s, f.key)), fix: f.fix[0] }));
  const bad = rows.filter((r) => r.bad), keys = new Set(bad.map((r) => r.key));
  // The first link: a fault that no other fault in this same shot explains.
  const first = bad.find((r) => !F[r.key].causes.some(([k]) => keys.has(k))) ?? bad[0] ?? null;
  const after = [];
  const follow = (k) => bad.forEach((r) => { if (r.key !== first.key && !after.includes(r) && F[r.key].causes.some(([c]) => c === k)) { after.push(r); follow(r.key); } });
  if (first) follow(first.key);
  return { rows, bad, first, after, unseen: Object.values(F).filter((f) => !num(val(s, f.key))).map((f) => f.label) };
}

/** What each still picture of a clip is about. */
export const MOMENTS = { bend: ['Deepest bend', ['knee', 'loadAt']], trophy: ['Trophy', ['tossUp', 'tossElbow', 'elbow', 'tilt', 'tossAt']], contact: ['Contact', ['arm', 'reach', 'over', 'leanHit', 'headDrop', 'tossDrop']], finish: ['Finish', ['forward', 'lean', 'through']] };

const low = (t) => t[0].toLowerCase() + t.slice(1);
/** The same breakdown as speech, for between shots. */
export function explain(mode, s) {
  if (!s?.quality.ok) return "I couldn't see that one well enough to explain it.";
  const b = breakdown(mode, s);
  if (!b.first) return 'Everything I could see on that one was inside the targets. Do it again.';
  const f = FAULTS[mode][b.first.key];
  return [`On that one: ${low(f.title)}.`, `I measured ${b.first.value}. The target is ${b.first.target}.`.replaceAll('°', ' degrees').replaceAll(' s.', ' seconds.').replaceAll(' s or', ' seconds or'),
    b.after.length ? `That can also lead to the next problem: ${low(b.after[0].title)}.` : '', f.cost, `To fix it: ${f.fix.slice(0, 2).join(' ')}`, `It should feel like this: ${f.feel}`].filter(Boolean).join(' ');
}

export function critique(mode, all) {
  let n = 0;
  const shots = all.filter((s) => s.kind !== 'mark').map((s) => ({ ...s, n: ++n }));
  const ok = shots.filter((s) => s.quality.ok && s.items);
  const groups = (mode === 'serve' ? [['serve', 'Serve']] : [['forehand', 'Forehand'], ['backhand', 'Backhand']])
    .map(([kind, name]) => ({ kind, name, shots: ok.filter((s) => s.kind === kind) })).filter((g) => g.shots.length)
    .map((g) => ({ ...g, ...study(mode, g.shots, g.kind) }));
  // The one thing to start with, across strokes.
  const first = groups.flatMap((g) => g.found.slice(0, 1).map((x) => ({ ...x, kind: g.kind }))).sort((a, b) => b.rate * (1 + b.leads.length / 2) - a.rate * (1 + a.leads.length / 2))[0] ?? null;
  return { groups, shots, first };
}

/** How much each part changes from serve to serve. */
export function repeatability(parts, shots) {
  return parts.map((p) => {
    const f = FAULTS.serve[p.key], v = shots.map((s) => val(s, p.key)).filter(num);
    return { label: f.label, from: show(f, Math.min(...v)), to: show(f, Math.max(...v)), score: Math.round(p.v) };
  }).sort((a, b) => a.score - b.score);
}
