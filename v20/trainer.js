import { Chess } from '../lib/chess.js';
import { Chessground } from '../lib/chessground.js';
import { Engine, winPercent } from './core.js';
import { applyLook, savedLook } from './themes.js';
import { OPENINGS, PUZZLES, THEMES, WINS } from './trainer-data.js';
import { explainMove, CAUSE } from './explain.js';
import * as H from './history.js';
import { RULES, STORMS } from './storm-data.js';
const $ = i => document.getElementById(i);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let P = { lines: {}, puz: {}, win: {}, storm: {}, last: null };
try { P = Object.assign(P, JSON.parse(localStorage.getItem('trainer') || '{}')); } catch (e) {}
const save = () => { try { localStorage.setItem('trainer', JSON.stringify(P)); } catch (e) {} };

// ---- engine: one request at a time; a new screen makes old answers irrelevant (tok) ----
let tok = 0, eng = null, chain = Promise.resolve();
function ask(fen, depth, skill = 20, multipv = 1) {
  if (!eng) eng = new Engine(() => new Worker('engine/stockfish-19-lite-single.js'));
  const run = chain.then(async () => {
    await Promise.race([eng.started, eng.failed]); eng.setSticky('Skill Level', skill);
    const j = await eng.analyze({ fen, turn: fen.split(' ')[1], depth, multipv, limit: 6000 });
    if (!j.lines[0]) throw new Error(j.error || 'no answer');
    return { best: j.bestmove, ev: j.lines[0], pv: j.lines[0] ? j.lines[0].pv : [], lines: j.lines.filter(Boolean) };
  });
  chain = run.catch(() => {});
  return run;
}
const uci = u => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || 'q' });
function sanOf(fen, u) { try { return new Chess(fen).move(uci(u)).san; } catch (e) { return ''; } }
// score of a position for one side, in centipawns, including finished games
async function score(fen, side, depth) {
  const c = new Chess(fen);
  if (c.isCheckmate()) return { cp: (c.turn() === side[0]) ? -9999 : 9999, pv: [] };
  if (c.isGameOver()) return { cp: 0, pv: [] };
  const r = await ask(fen, depth), e = r.ev || { cp: 0 };
  const w = e.mate !== undefined ? Math.sign(e.mate) * (9000 - Math.abs(e.mate)) : e.cp;
  return { cp: side === 'white' ? w : -w, pv: r.pv, best: r.best };
}
const wpc = cp => winPercent({ cp: Math.max(-1000, Math.min(1000, cp)) });

// ---- board ----
let G = new Chess(), onMove = null, last = null;
applyLook(savedLook());
const cg = Chessground($('board'), { coordinates: true, animation: { duration: 220 }, premovable: { enabled: false }, movable: { free: false, events: { after: (from, to) => onMove && onMove(from, to) } } });
new ResizeObserver(() => cg.redrawAll()).observe($('board'));
function show(side, free, arrows = []) {
  const d = new Map(), t = G.turn() === 'w' ? 'white' : 'black';
  if (free) for (const m of G.moves({ verbose: true })) d.set(m.from, [...(d.get(m.from) || []), m.to]);
  cg.set({ fen: G.fen(), orientation: side, turnColor: t, lastMove: last || undefined, check: G.inCheck() ? t : false, movable: { color: free ? t : undefined, dests: d } });
  cg.setAutoShapes(arrows);
}
const arrow = (m, brush = 'green') => ({ orig: m.from, dest: m.to, brush });
const coach = h => { $('coach').innerHTML = h; };
const btn = (id, label, cls = '') => `<button class="b ${cls}" id="${id}">${label}</button>`;

// Sends the position to the analyzer around this page.
const send = id => parent === window ? '' : btn(id, 'Explain in the analyzer');
function sendTo(id, fen) { const b = $(id); if (b) b.onclick = () => parent.postMessage({ trainerFen: fen() }, location.origin === 'null' ? '*' : location.origin); }
addEventListener('message', e => {
  if (e.source !== parent || !e.data) return;
  if (typeof e.data.look === 'string') applyLook(e.data.look);
  if (typeof e.data.mistakes === 'string') mode('puzzle', () => mistakes(e.data.mistakes));
});
const tell = x => { if (parent !== window) parent.postMessage(x, location.origin === 'null' ? '*' : location.origin); };

// ---- openings: learn and drill ----
const flat = OPENINGS.flatMap(o => o.lines.map(l => ({ o, l })));
let cur = flat.find(x => x.l.id === P.last) || flat[0], step = 0, drill = false, errs = 0, tries = 0;
// Where a line starts: at the beginning of the game, after some known moves (pre), or from a position (fen).
function base(l) {
  if (!l.start) { const c = l.fen ? new Chess(l.fen) : new Chess(); let m = null; for (const s of (l.pre || '').split(' ').filter(Boolean)) m = c.move(s); l.start = c.fen(); l.from = m ? [m.from, m.to] : null; const [, t, , , , n] = l.start.split(' '); l.ply = (n - 1) * 2 + (t === 'b' ? 1 : 0); }
  return l;
}
const num = i => { const p = base(cur.l).ply + i; return `${Math.floor(p / 2) + 1}${p % 2 ? '...' : '.'}`; };
const preText = l => { const c = new Chess(); return l.pre.split(' ').map((s, i) => { c.move(s); return (i % 2 ? '' : `${i / 2 + 1}.`) + s; }).join(' '); };
function pickLine() {
  if (cur.o.ex) return stormTop('lesson');
  $('pick').innerHTML = `<div class="ops">${OPENINGS.map(o => `<button data-o="${o.id}" aria-pressed="${o === cur.o}">${o.name}<small>${o.side === 'white' ? 'White' : o.id === 'caro' ? 'Black vs 1.e4' : 'Black vs 1.d4'}</small></button>`).join('')}</div>
  <label for="line" hidden>Line</label><select id="line" aria-label="Line">${cur.o.lines.map(l => `<option value="${l.id}" ${l === cur.l ? 'selected' : ''}>${esc(l.name)}${P.lines[l.id] ? ` (${P.lines[l.id]} clean ${P.lines[l.id] > 1 ? 'runs' : 'run'})` : ''}</option>`).join('')}</select>`;
  $('pick').querySelectorAll('[data-o]').forEach(b => b.onclick = () => { cur = flat.find(x => x.o.id === b.dataset.o); startLine(false); });
  $('line').onchange = e => { cur = flat.find(x => x.l.id === e.target.value); startLine(false); };
}
function setTo(n) { G = new Chess(base(cur.l).start); last = cur.l.from; for (let i = 0; i < n; i++) { const m = G.move(cur.l.moves[i][0]); last = [m.from, m.to]; } step = n; }
function startLine(d) { tok++; drill = d; errs = 0; tries = 0; if (!cur.o.ex) P.last = cur.l.id; save(); pickLine(); setTo(0); d ? drillNext() : learn(); }
const mine = i => ((base(cur.l).ply + i) % 2 === 0) === (cur.o.side === 'white');
function moveList(limit) {
  return `<div class="mv">${cur.l.moves.slice(0, limit).map(([s], i) => `${i && (base(cur.l).ply + i) % 2 ? '' : `<span>${num(i)}</span>`}<button data-s="${i + 1}" class="${i + 1 === step ? 'on' : ''}">${s}</button>`).join('')}</div>`;
}
function planHtml() { return `<p><b>Your plan from here</b></p><ul>${cur.o.plan.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`; }
function learn() {
  onMove = null; const M = cur.l.moves, end = step === M.length;
  show(cur.o.side, false, last ? [{ orig: last[0], dest: last[1], brush: mine(step - 1) ? 'green' : 'red' }] : []);
  if (!step) coach(`<p class="who">${esc(cur.o.when)}</p><h2>${esc(cur.l.name)}</h2><p>${esc(cur.l.note || cur.o.idea)}</p>${cur.l.pre ? `<p class="who">The moves before: ${preText(cur.l)}</p>` : ''}`);
  else { const [s, w] = M[step - 1]; coach(`<p class="who">${mine(step - 1) ? 'Your move' : "Opponent's move"}</p><h2>${num(step - 1)} ${s}</h2><p>${esc(w)}</p>${end ? planHtml() : ''}`); }
  $('ctl').innerHTML = btn('prev', 'Back') + btn('next', end ? 'Practise it' : 'Next move', 'p');
  $('prev').disabled = !step;
  $('prev').onclick = () => { setTo(step - 1); learn(); };
  $('next').onclick = () => { if (end) startLine(true); else { setTo(step + 1); learn(); } };
  $('under').innerHTML = `<div class="row">${btn('drill', 'Practise from memory')}${end ? btn('playon', cur.o.ex ? 'Next: solve positions' : 'Play on against Stockfish') : ''}${send('ex')}</div>${moveList(M.length)}`;
  sendTo('ex', () => G.fen());
  $('drill').onclick = () => startLine(true);
  if (end) $('playon').onclick = playOn;
  $('under').querySelectorAll('[data-s]').forEach(b => b.onclick = () => { setTo(+b.dataset.s); learn(); });
}
function drillCtl(hintable) {
  $('ctl').innerHTML = btn('hint', 'Hint') + btn('stop', 'Back to the lesson');
  $('hint').disabled = !hintable; $('stop').onclick = () => startLine(false);
  $('hint').onclick = () => { errs++; tries++; const m = new Chess(G.fen()).move(cur.l.moves[step][0]); show(cur.o.side, true, tries > 1 ? [arrow(m)] : [{ orig: m.from, brush: 'green' }]); coach(`<h2>${tries > 1 ? cur.l.moves[step][0] : 'Move this piece'}</h2><p>${esc(tries > 1 ? cur.l.moves[step][1] : 'Think about what the last move attacked. Tap Hint again to see the move.')}</p>`); };
  $('under').innerHTML = moveList(step); $('under').querySelectorAll('button').forEach(b => b.disabled = true);
}
function drillNext(note = '') {
  const M = cur.l.moves, my = tok;
  if (step === M.length) {
    onMove = null; show(cur.o.side, false);
    if (!errs) { P.lines[cur.l.id] = (P.lines[cur.l.id] || 0) + 1; save(); pickLine(); }
    coach(`${note}<h2>${errs ? 'Line finished' : 'Clean run'}</h2><p>${errs ? `You needed help or a second try ${errs} ${errs === 1 ? 'time' : 'times'}. Repeat it once more while it is fresh.` : 'Every move from memory. Come back to it tomorrow to make it stick.'}</p>${planHtml()}`);
    $('ctl').innerHTML = btn('again', 'Repeat', errs ? 'p' : '') + btn('playon', cur.o.ex ? 'Solve positions' : 'Play on against Stockfish', errs ? '' : 'p');
    $('again').onclick = () => startLine(true); $('playon').onclick = playOn;
    $('under').innerHTML = moveList(step); $('under').querySelectorAll('button').forEach(b => b.disabled = true);
    return;
  }
  if (!mine(step)) {
    onMove = null; show(cur.o.side, false); drillCtl(false);
    if (note) coach(note);
    setTimeout(() => { if (my !== tok) return; const w = M[step]; setTo(step + 1); drillNext(note + `<p class="who">Opponent played ${w[0]}</p><p>${esc(w[1])}</p>`); }, note ? 900 : 350);
    return;
  }
  tries = 0; drillCtl(true); show(cur.o.side, true);
  coach((note || `<h2>${esc(cur.l.name)}</h2>`) + `<p><b>Your move.</b></p>`);
  onMove = (from, to) => {
    const before = G.fen(), want = M[step]; let m;
    try { m = new Chess(before).move({ from, to, promotion: 'q' }); } catch (e) { show(cur.o.side, true); return; }
    if (m.san === want[0]) { setTo(step + 1); drillNext(`<h2 class="good">${want[0]}</h2><p>${esc(want[1])}</p>`); return; }
    errs++; tries++; show(cur.o.side, true);
    coach(`<h2>${esc(m.san)} is not our move</h2><p id="v">Checking what is wrong with it.</p><p>Try again, or tap Hint.</p>`);
    judge(before, m, cur.o.side).then(t => { if (my === tok && $('v') && G.fen() === before) $('v').innerHTML = t; });
  };
}
const playOn = () => (cur.o.ex ? (upTop(), stormEx(cur.o)) : playFrom(G.fen(), cur.o.side, null));
// Explain any other move with the engine: how much it costs and what the answer is.
async function judge(before, m, side) {
  try {
    const a = await score(before, side, 13), b = await score(m.after, side, 13), d = wpc(a.cp) - wpc(b.cp), r = b.pv[0] ? sanOf(m.after, b.pv[0]) : '';
    if (d < 4) return 'Stockfish says this move is also playable. The lesson uses another one because it fits the plan.';
    if (d < 12) return `It is a little worse. The opponent's best answer is <b>${esc(r)}</b>.`;
    return `<span class="bad">This loses a lot.</span> The opponent answers <b>${esc(r)}</b>.`;
  } catch (e) { return 'It does not follow the plan of this line.'; }
}

// ---- your own mistakes: positions from your games that come back after 1, 3, 7 and 21 days ----
let C = null;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const inDays = t => { const d = Math.round((H.today(t) - H.today()) / 864e5); return d <= 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`; };
async function mistakes(cause = '', extra = 0) {
  const my = ++tok; onMove = null; let cards = [];
  try { cards = await H.all('cards'); } catch (e) {}
  if (my !== tok) return;
  if (!cards.length) return puzzle();
  if (cause && !cards.some(c => H.fits(c, cause))) cause = '';
  const s = H.session(cards, cause), pick = cards.filter(c => H.fits(c, cause));
  const add = extra ? pick.filter(H.isNew).sort((a, b) => (b.w0 - b.w1) - (a.w0 - a.w1)).slice(0, extra) : [];
  C = { cards, cause, s, q: extra ? add : [...s.due, ...s.fresh], n: 0, ok: 0 };
  C.total = C.q.length; card();
}
function cardTop() {
  const n = {}, storms = C.cards.filter(c => H.stormOn(c.fen)).length; for (const c of C.cards) n[c.cause] = (n[c.cause] || 0) + 1;
  $('pick').innerHTML = `<label for="why" hidden>Kind of mistake</label><select id="why" aria-label="Kind of mistake"><option value="">All my mistakes (${C.cards.length})</option>${Object.keys(CAUSE).filter(k => n[k]).map(k => `<option value="${k}"${k === C.cause ? ' selected' : ''}>${esc(CAUSE[k].name)} (${n[k]})</option>`).join('')}${storms ? `<option value="~storm"${C.cause === '~storm' ? ' selected' : ''}>Pawn storms against me (${storms})</option>` : ''}<option value="*">Starter puzzles</option></select>
    <div class="pg" role="progressbar" aria-label="Positions done" aria-valuemin="0" aria-valuemax="${C.total}" aria-valuenow="${C.n}"><i style="width:${C.total ? C.n / C.total * 100 : 100}%"></i></div>`;
  $('why').onchange = e => (e.target.value === '*' ? puzzle() : mistakes(e.target.value));
}
function card() {
  const my = ++tok, c = C.q[0]; cardTop();
  if (!c) return cardsDone();
  G = new Chess(c.fen); last = c.p ? [c.p.from, c.p.to] : null;
  const side = G.turn() === 'w' ? 'white' : 'black', no = Math.floor((c.k + (c.fen.split(' ')[1] === (c.k % 2 ? 'b' : 'w') ? 0 : 1)) / 2) + 1, bad = c.uci, best = c.b.pv[0], red = () => [{ orig: bad.slice(0, 2), dest: bad.slice(2, 4), brush: 'red' }];
  let helped = false, over = false;
  const ask1 = `<p class="who">${C.n + 1} of ${C.total}. Your game against ${esc(c.vs)}, move ${no}. You play ${side}.</p>`;
  coach(`${ask1}<h2>Find a better move</h2><p>In the game you played <b>${esc(c.san)}</b>. Your winning chance fell from ${c.w0}% to ${c.w1}%.</p>${c.tries ? `<p class="who">You have seen this position ${c.tries === 1 ? 'once' : c.tries + ' times'} before.</p>` : ''}`);
  $('ctl').innerHTML = btn('hint', 'Hint') + btn('sol', 'Answer') + btn('nx', 'Skip');
  $('nx').onclick = () => { C.q.push(C.q.shift()); card(); }; $('nx').disabled = C.q.length < 2;
  $('hint').onclick = () => { helped = true; coach(`${ask1}<h2>Hint</h2><p>${esc(CAUSE[c.cause].hint)}</p>`); $('hint').textContent = 'Piece'; $('hint').onclick = () => { show(side, true, [...red(), { orig: best.slice(0, 2), brush: 'green' }]); $('hint').disabled = true; }; };
  $('sol').onclick = () => { helped = true; done(new Chess(c.fen).move(uci(best))); };
  $('under').innerHTML = `<div class="row">${send('ex')}${parent === window ? '' : btn('og', 'Open the game')}</div>`;
  sendTo('ex', () => c.fen); if ($('og')) $('og').onclick = () => tell({ trainerGame: c.g, ply: c.k + 1 });
  const info = (fen, x) => ({ fen, ev: x.ev, lines: x.pv.length ? [{ pv: x.pv, ...x.ev }] : [] });
  function why(u) { // the reasons behind the best move, or behind the mistake
    try {
      const m = new Chess(c.fen).move(uci(u)), after = u === bad ? info(m.after, c.a) : info(m.after, { ev: c.b.ev, pv: c.b.pv.slice(1) });
      return explainMove(info(c.fen, c.b), u, after, null, null, { prev: c.p, cls: u === bad ? c.lab : 'best' }).why.slice(0, 2);
    } catch (e) { return []; }
  }
  function done(m) {
    if (over) return; over = true; onMove = null; const isBest = m.from + m.to + (m.promotion || '') === best, b = isBest ? m : new Chess(c.fen).move(uci(best));
    G = new Chess(m.after); last = [m.from, m.to]; show(side, false, [arrow(b)]);
    const n = H.schedule(c, !helped); C.q.shift(); C.n++; if (!helped) C.ok++;
    H.put('cards', [n]).then(() => tell({ trainerCards: true })).catch(() => {}); C.cards = C.cards.map(x => (x.id === n.id ? n : x)); cardTop();
    coach(`<h2 class="good">${esc(m.san)}</h2>${isBest ? '' : `<p>This works too. The strongest move is <b>${esc(b.san)}</b>.</p>`}${why(best).map(t => `<p>${t}</p>`).join('')}
      <p><b>Your move ${esc(c.san)} in the game:</b> ${why(bad).join(' ')}</p><p><b>Habit to train:</b> ${esc(CAUSE[c.cause].tip)}</p>
      <p class="who">${H.learned(n) ? 'Learned. This position will not come back.' : `This position comes back ${inDays(n.due)}${helped ? ', because you needed help or a second try' : ''}.`}</p>`);
    $('ctl').innerHTML = btn('nx', C.q.length ? 'Next position' : 'Finish', 'p'); $('nx').onclick = card;
  }
  show(side, true, red());
  onMove = async (from, to) => {
    const m = new Chess(c.fen).move({ from, to, promotion: 'q' }), u = m.from + m.to + (m.promotion || '');
    if (u === best) return done(m);
    const wrong = t => { helped = true; show(side, true, red()); coach(`<h2>${esc(m.san)} does not work</h2><p>${t}</p><p>Look again. ${esc(CAUSE[c.cause].hint)}</p>`); };
    if (u === bad) return wrong('<span class="bad">This is what you played in the game.</span>');
    show(side, false); coach(`<h2>${esc(m.san)}</h2><p>Checking your move.</p>`);
    let a = null, b = null; try { a = await score(c.fen, side, 15); b = await score(m.after, side, 15); } catch (e) {}
    if (my !== tok || over) return;
    if (!b) { show(side, true, red()); coach(`<h2>${esc(m.san)} could not be checked</h2><p>Stockfish gave no answer. Try again.</p>`); return; }
    if (wpc(b.cp) >= Math.min(c.w0, wpc(a.cp)) - 5) return done(m); // about as good as the best move
    const re = b.pv[0] ? sanOf(m.after, b.pv[0]) : ''; wrong(re ? `The opponent answers <b>${esc(re)}</b>, and your winning chance is ${Math.round(wpc(b.cp))}%.` : '');
  };
}
function cardsDone() {
  onMove = null; G = new Chess(); last = null; show('white', false);
  const s = H.session(C.cards, C.cause), next = C.cards.filter(c => c.due > Date.now() && !H.learned(c) && H.fits(c, C.cause)).sort((a, b) => a.due - b.due)[0], left = C.cards.filter(c => H.isNew(c) && H.fits(c, C.cause)).length;
  coach(`<h2 class="good">${C.total ? 'Done for today' : 'Nothing to repeat today'}</h2>${C.total ? `<p>${C.ok} of ${plural(C.total, 'position')} solved at the first try.</p>` : ''}<p>${s.learned} of ${s.total} learned.${next ? ` The next one comes back ${inDays(next.due)}.` : ''}</p>${left ? `<p>${plural(left, 'position')} from your games ${left === 1 ? 'is' : 'are'} still waiting. A few every day work better than many at once.</p>` : ''}`);
  $('ctl').innerHTML = (left ? btn('more', `${Math.min(left, 10)} more now`, 'p') : '') + btn('st', 'Starter puzzles');
  if (left) $('more').onclick = () => mistakes(C.cause, 10); $('st').onclick = puzzle; $('under').innerHTML = '';
}

// ---- starter puzzles ----
let pi = Math.max(0, PUZZLES.findIndex((_, i) => !P.puz[i]));
async function puzzle() {
  if (!C) { const t = tok; let n = 0; try { n = (await H.all('cards')).length; } catch (e) {} if (t !== tok) return; if (n) C = { own: n }; }
  const my = ++tok, z = PUZZLES[pi]; G = new Chess(z.fen); last = null; let closed = false;
  const side = G.turn() === 'w' ? 'white' : 'black';
  $('pick').innerHTML = `<div class="dots">${PUZZLES.map((_, i) => `<button data-i="${i}" class="${P.puz[i] ? 'ok' : ''}" aria-current="${i === pi}" aria-label="Puzzle ${i + 1}${P.puz[i] ? ', solved' : ''}">${i + 1}</button>`).join('')}</div>${C ? `<div class="row" style="margin-top:12px">${btn('own', 'Back to my own mistakes')}</div>` : '<p class="who" style="margin:12px 0 0">These are starter puzzles. When you study your games (My games), your own mistakes appear here instead.</p>'}`;
  if ($('own')) $('own').onclick = () => mistakes();
  $('pick').querySelectorAll('[data-i]').forEach(b => b.onclick = () => { pi = +b.dataset.i; puzzle(); });
  coach(`<p class="who">Puzzle ${pi + 1} of ${PUZZLES.length}. You play ${side}.</p><h2>${THEMES[z.t]}</h2><p>Find a good move. In a real game, the player went wrong here.</p>`);
  if (!z.played) coach(`<p class="who">Puzzle ${pi + 1} of ${PUZZLES.length}. You play ${side}.</p><h2>${THEMES[z.t]}</h2><p>Find the winning move.</p>`);
  $('ctl').innerHTML = btn('hint', 'Hint') + btn('sol', 'Show the answer') + btn('nx', 'Next', 'p');
  $('nx').onclick = () => { pi = (pi + 1) % PUZZLES.length; puzzle(); };
  $('hint').onclick = () => { coach(`<h2>${THEMES[z.t]}</h2><p>${esc(z.hint)}</p>`); };
  $('sol').onclick = () => { done(new Chess(z.fen).move(z.best), true); };
  $('under').innerHTML = send('ex');
  sendTo('ex', () => z.fen);
  function done(m, shown) {
    closed = true; G = new Chess(m.after); last = [m.from, m.to]; onMove = null; show(side, false, [arrow(m)]);
    if (!shown) { P.puz[pi] = 1; save(); const d = $('pick').querySelector(`[data-i="${pi}"]`); if (d) d.className = 'ok'; }
    $('hint').disabled = $('sol').disabled = true;
    coach(`<h2 class="good">${esc(m.san)}</h2>${m.san !== z.best ? `<p>This works too. The strongest move is <b>${z.best}</b>.</p>` : ''}<p>${esc(z.why)}</p>${z.played ? `<p>In the game: ${z.played}, and ${z.reply} followed.</p>` : ''}`);
  }
  show(side, true);
  onMove = async (from, to) => {
    const m = new Chess(z.fen).move({ from, to, promotion: 'q' });
    if (m.san === z.best) return done(m);
    onMove && show(side, false); coach(`<h2>${esc(m.san)}</h2><p>Checking your move.</p>`);
    let r = null; try { r = await score(m.after, side, 15); } catch (e) {}
    if (my !== tok || closed) return; // another puzzle, or the answer was shown meanwhile
    if (!r) { show(side, true); coach(`<h2>${esc(m.san)} could not be checked</h2><p>Stockfish gave no answer. ${esc(z.hint)}</p>`); return; }
    if (r.cp >= z.min && m.san !== z.played) return done(m);
    show(side, true); const a = r.pv[0] ? sanOf(m.after, r.pv[0]) : '';
    coach(`<h2>${esc(m.san)} does not work</h2><p>${m.san === z.played ? '<span class="bad">This is what was played in the game.</span> ' : ''}${a ? `The opponent answers <b>${esc(a)}</b>.` : ''} Look again.</p><p>${esc(z.hint)}</p>`);
  };
}

// ---- defending against a pawn storm: rules, lessons, positions, and a storm to hold ----
let sx = 0, xi = 0, ri = 0; // storm (-1: the rules), position, rule
let ownStorms = 0; // positions with a pawn storm among the player's own mistakes
const solved = s => s.ex.filter((_, i) => P.storm[`${s.id}-${i + 1}`]).length;
function stormMode() {
  const at = P.stormLast; sx = at === undefined ? -1 : Math.max(-1, Math.min(STORMS.length - 1, at));
  openStorm(sx); const my = tok;
  H.all('cards').then(c => { ownStorms = c.filter(x => H.stormOn(x.fen)).length; const o = $('stown'); if (o && my && ownStorms) { o.textContent = `From my own games (${ownStorms})`; o.hidden = o.disabled = false; } }).catch(() => {});
}
// On a phone the buttons are below the board: show the board again after a choice.
const upTop = () => { if (innerWidth < 760) scrollTo(0, 0); };
function openStorm(i) {
  upTop();
  sx = i; P.stormLast = i; save(); if (i < 0) return rule(ri = 0);
  const s = STORMS[i]; xi = Math.max(0, s.ex.findIndex((_, k) => !P.storm[`${s.id}-${k + 1}`])); cur = { o: s, l: s.lines[0] }; startLine(false);
}
function stormTop(part) {
  const s = STORMS[sx], own = `<option value="own" id="stown"${ownStorms ? '' : ' hidden disabled'}>From my own games (${ownStorms})</option>`;
  const all = (side, name) => `<optgroup label="${name}">${STORMS.map((x, i) => (x.side !== side ? '' : `<option value="${i}"${i === sx ? ' selected' : ''}>${esc(x.name)}${solved(x) === x.ex.length && P.storm[x.id + '-hold'] ? ' (done)' : ''}</option>`)).join('')}</optgroup>`;
  $('top').innerHTML = `<label for="stsel" hidden>Kind of storm</label><select id="stsel" aria-label="Kind of storm"><option value="-1"${sx < 0 ? ' selected' : ''}>Start here: the ${RULES.length} rules</option>${all('black', 'You play Black')}${all('white', 'You play White')}${own}</select>`;
  $('pick').innerHTML = `${s ? `<div class="ops" style="margin:0"><button data-p="lesson" aria-pressed="${part === 'lesson'}">Lesson<small>${s.lines.length > 1 ? s.lines.length + ' lines' : '1 line'}</small></button><button data-p="ex" aria-pressed="${part === 'ex'}">Positions<small>${solved(s)} of ${s.ex.length} solved</small></button><button data-p="hold" aria-pressed="${part === 'hold'}">Hold it<small>${P.storm[s.id + '-hold'] ? 'Done' : 'vs Stockfish'}</small></button></div>` : ''}
    ${s && part === 'lesson' && s.lines.length > 1 ? `<select id="line" aria-label="Line" style="margin-top:10px">${s.lines.map(l => `<option value="${l.id}"${l === cur.l ? ' selected' : ''}>${esc(l.name)}</option>`).join('')}</select>` : ''}
    ${s && part === 'ex' ? `<div class="dots" style="margin-top:10px">${s.ex.map((_, i) => `<button data-i="${i}" class="${P.storm[`${s.id}-${i + 1}`] ? 'ok' : ''}" aria-current="${i === xi}" aria-label="Position ${i + 1}">${i + 1}</button>`).join('')}</div>` : ''}`;
  $('stsel').onchange = e => (e.target.value === 'own' ? mode('puzzle', () => mistakes('~storm')) : openStorm(+e.target.value));
  if ($('line')) $('line').onchange = e => { upTop(); cur = { o: s, l: s.lines.find(l => l.id === e.target.value) }; startLine(false); };
  $('pick').querySelectorAll('[data-p]').forEach(b => b.onclick = () => { upTop(); ({ lesson: () => { cur = { o: s, l: s.lines.includes(cur.l) ? cur.l : s.lines[0] }; startLine(false); }, ex: () => stormEx(s), hold: () => holdStorm(s) })[b.dataset.p](); });
  $('pick').querySelectorAll('[data-i]').forEach(b => b.onclick = () => { upTop(); xi = +b.dataset.i; stormEx(s); });
}
function rule() {
  tok++; onMove = null; const r = RULES[ri]; stormTop(''); G = new Chess(r.fen); last = null;
  show(r.side, false, r.draw.map(([a, b, brush]) => ({ orig: a, dest: b, brush })));
  coach(`<p class="who">Rule ${ri + 1} of ${RULES.length}. ${r.side === 'white' ? 'White' : 'Black'} is under attack and to move.</p><h2>${esc(r.name)}</h2><p>${esc(r.text)}</p>`);
  const end = ri === RULES.length - 1;
  $('ctl').innerHTML = btn('prev', 'Back') + btn('next', end ? 'First storm' : 'Next rule', 'p');
  $('prev').disabled = !ri; $('prev').onclick = () => { ri--; rule(); }; $('next').onclick = () => { if (end) openStorm(0); else { ri++; rule(); } };
  $('under').innerHTML = `<div class="row">${send('ex')}</div><p class="who" style="margin-top:12px"><b>Ask in this order:</b> ${RULES.slice(0, 4).map(x => esc(x.name)).join(' ')}</p>`; sendTo('ex', () => r.fen);
}
function stormEx(s) {
  const my = ++tok, x = s.ex[xi], key = `${s.id}-${xi + 1}`, side = s.side; let over = false; cur = { o: s, l: s.lines.includes(cur.l) ? cur.l : s.lines[0] };
  stormTop('ex'); G = new Chess(x.fen); last = x.last ? [x.last.slice(0, 2), x.last.slice(2)] : null;
  const best = new Chess(x.fen).move(x.best), top = `<p class="who">Position ${xi + 1} of ${s.ex.length}. You play ${side}.</p>`;
  const next = () => { if (xi < s.ex.length - 1) { xi++; stormEx(s); } else holdStorm(s); }, nextName = xi < s.ex.length - 1 ? 'Next position' : 'Now hold the storm';
  coach(`${top}<h2>How do you defend?</h2><p>${esc(s.idea.split('. ')[0].replace(/\.$/, ''))}.</p><p><b>Your move.</b></p>`);
  $('ctl').innerHTML = btn('hint', 'Hint') + btn('sol', 'Answer') + btn('nx', 'Skip'); $('nx').onclick = next;
  $('hint').onclick = () => coach(`${top}<h2>Hint</h2><p>${esc(x.hint)}</p>`); $('sol').onclick = () => done(best, true);
  $('under').innerHTML = send('ex'); sendTo('ex', () => x.fen);
  const again = html => { show(side, true); coach(html); };
  function done(m, shown) {
    if (over) return; over = true; onMove = null; G = new Chess(m.after); last = [m.from, m.to]; show(side, false, [arrow(best)]);
    if (!shown) { P.storm[key] = 1; save(); stormTop('ex'); }
    coach(`${top}<h2 class="good">${esc(m.san)}</h2>${m.san === x.best ? '' : `<p>This works too. The main answer is <b>${esc(x.best)}</b>:</p>`}<p>${esc(x.why)}</p>${Object.entries(x.bad).slice(0, 2).map(([b, t]) => `<p><b>Not ${esc(b)}:</b> ${esc(t)}</p>`).join('')}`);
    $('ctl').innerHTML = btn('nx', nextName, 'p'); $('nx').onclick = next;
  }
  show(side, true);
  onMove = async (from, to) => {
    const m = new Chess(x.fen).move({ from, to, promotion: 'q' });
    if (m.san === x.best) return done(m);
    const no = (t, r = '') => again(`${top}<h2>${esc(m.san)} does not hold</h2><p>${t}</p>${r}<p>Look again, or tap Hint.</p>`);
    if (x.bad[m.san]) return no(esc(x.bad[m.san]));
    show(side, false); coach(`${top}<h2>${esc(m.san)}</h2><p>Checking your move.</p>`);
    let a = null, b = null; try { a = await score(x.fen, side, 15); b = await score(m.after, side, 15); } catch (e) {}
    if (my !== tok || over) return;
    if (!b) return again(`${top}<h2>${esc(m.san)} could not be checked</h2><p>Stockfish gave no answer. Try again.</p>`);
    const d = wpc(a.cp) - wpc(b.cp), re = b.pv[0] ? sanOf(m.after, b.pv[0]) : '';
    if (d <= 4) return done(m);
    if (d <= 9) return again(`${top}<h2>${esc(m.san)} is playable</h2><p>It holds, but there is a clearer answer to the storm${re ? `: after <b>${esc(re)}</b> the attack goes on` : ''}. Can you find it?</p>`);
    no(re ? `The opponent answers <b>${esc(re)}</b>, and your winning chance falls from ${Math.round(wpc(a.cp))}% to ${Math.round(wpc(b.cp))}%.` : 'It loses too much.');
  };
}
function holdStorm(s) { cur = { o: s, l: s.lines.includes(cur.l) ? cur.l : s.lines[0] }; stormTop('hold'); playFrom(s.hold.fen, s.side, { ...s.hold, hold: true, id: s.id, name: s.name, wing: s.id === 'long' ? 'abc' : 'fgh' }); }
// The attacker in "Hold it": among the good moves it prefers pawns that run at the king. The strength decides how good they must be.
async function stormMove(fen, wing) {
  const r = await ask(fen, level < 8 ? 10 : 13, 20, 5), w = fen.split(' ')[1] === 'w', val = l => { const c = l.mate !== undefined ? Math.sign(l.mate) * 2000 : l.cp; return wpc(w ? c : -c); }, top = val(r.lines[0]), tol = { 0: 14, 3: 9, 8: 5, 20: 2 }[level];
  let pick = r.best, most = -1e9;
  for (const l of r.lines) {
    const loss = top - val(l); if (loss > tol || !l.pv[0]) continue; const m = new Chess(fen).move(uci(l.pv[0])), near = wing.includes(m.to[0]);
    const v = (near ? (m.piece === 'p' ? 3 : 1) : 0) + (/[+#]/.test(m.san) ? 1 : 0) - loss / tol * 2.5 + (level ? 0 : Math.random() * 2);
    if (v > most) { most = v; pick = l.pv[0]; }
  }
  return { ...r, best: pick };
}

// ---- play a position out against Stockfish ----
let wi = 0, level = 3, hist = [];
function winMode() {
  const w = WINS[wi];
  $('pick').innerHTML = `<select id="wsel" aria-label="Position">${WINS.map((x, i) => `<option value="${i}" ${i === wi ? 'selected' : ''}>${esc(x.name)}${P.win[i] ? ' (won)' : ''}</option>`).join('')}</select>`;
  $('wsel').onchange = e => { wi = +e.target.value; winMode(); };
  playFrom(w.fen, w.side, w);
}
function playFrom(fen, side, w) {
  const my = ++tok; G = new Chess(fen); last = null; hist = [];
  if (!w) $('pick').innerHTML = `<p><b>${esc(cur.o.name)}</b>: playing on from the end of the line.</p>`;
  const held = w && w.hold, HOLD = 12;
  const intro = held ? `<p class="who">You play ${side}. Stockfish prefers pawn moves towards your king.</p><h2>Hold the storm</h2><p>${esc(w.tip)}</p><p>Play ${HOLD} moves and keep your winning chance at 40% or more.</p>` : w ? `<p class="who">You play ${side}. A real player had this position and did not win.</p><h2>${esc(w.name)}</h2><p>${esc(w.tip)}</p><p>Now win it.</p>` : `<h2>Use your plan</h2><ul>${cur.o.plan.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`;
  $('ctl').innerHTML = btn('undo', 'Take back') + btn('best', 'Best move') + btn('re', 'Start again');
  $('under').innerHTML = `<label class="row" for="lvl">Stockfish strength <select id="lvl" style="width:auto">${[[0, 'Easy'], [3, 'Medium'], [8, 'Hard'], [20, 'Full']].map(([v, t]) => `<option value="${v}" ${v === level ? 'selected' : ''}>${t}</option>`).join('')}</select></label><div class="row" style="margin-top:10px">${w ? '' : btn('bk', 'Back to the lesson')}${send('ex')}</div>`;
  sendTo('ex', () => G.fen());
  $('lvl').onchange = e => { level = +e.target.value; };
  if (!w) $('bk').onclick = () => startLine(false);
  $('re').onclick = () => playFrom(fen, side, w);
  const noAnswer = () => { if (my === tok) { busy = false; coach('<h2>Stockfish did not answer</h2><p>Tap Start again, or reload the page.</p>'); } };
  const myTurn = () => G.turn() === side[0];
  let busy = false;
  const over = () => {
    if (!G.isGameOver()) return false;
    onMove = null; show(side, false);
    const won = G.isCheckmate() && !myTurn();
    if (won && w) { if (held) P.storm[w.id + '-hold'] = 1; else P.win[wi] = 1; save(); if (held) stormTop('hold'); }
    coach(won ? '<h2 class="good">Checkmate. You won it.</h2><p>Try it again at a higher strength, or take the next position.</p>' : G.isCheckmate() ? '<h2>Checkmate against you</h2><p>Take back a few moves and find where it turned.</p>' : held ? '<h2>Draw</h2><p>The storm did not break through.</p>' : '<h2>Draw</h2><p>With a winning position, watch out for stalemate: always leave his king a move, or give check. Take back and try again.</p>');
    return true;
  };
  $('undo').onclick = () => { if (busy || !hist.length) return; G = new Chess(hist.pop()); last = null; wait('<h2>Taken back</h2><p>Ask what he can check or take after your move.</p>'); };
  $('best').onclick = async () => { if (busy || !myTurn() || G.isGameOver()) return; const f = G.fen(); let r; try { r = await score(f, side, 16); } catch (e) { return noAnswer(); } if (my !== tok || G.fen() !== f || !r.best) return; const m = new Chess(f).move(uci(r.best)); show(side, true, [arrow(m)]); };
  const wire = () => { if ($('nst')) $('nst').onclick = next1; };
  function wait(html) { busy = false; if (html) coach(html); wire(); show(side, true); onMove = mv; }
  async function mv(from, to) {
    const before = G.fen(), m = G.move({ from, to, promotion: 'q' }); hist.push(before); last = [m.from, m.to]; busy = true; onMove = null; show(side, false);
    if (over()) { busy = false; return; }
    try {
      const a = await score(before, side, 13), b = await score(G.fen(), side, 13);
      if (my !== tok) return;
      const d = wpc(a.cp) - wpc(b.cp), better = a.best ? sanOf(before, a.best) : '', threat = b.pv[0] ? sanOf(G.fen(), b.pv[0]) : '';
      let msg = `<h2>${esc(m.san)}</h2><p>${d < 4 ? 'Good move.' : d < 12 ? `Fine, but <b>${esc(better)}</b> was better.` : `<span class="bad">Careful.</span> This allows <b>${esc(threat)}</b>. Better was <b>${esc(better)}</b>. Take back if you want to try again.`} Your winning chance: ${Math.round(wpc(b.cp))}%.</p>`;
      if (held) {
        const n = hist.length, c = Math.round(wpc(b.cp)), ok = n >= HOLD && c >= 40;
        if (ok && !P.storm[w.id + '-hold']) { P.storm[w.id + '-hold'] = 1; save(); stormTop('hold'); }
        msg += ok ? `<p class="good">You held the storm for ${n} moves. Play on if you like, or take the next storm.</p><div class="row" style="margin-bottom:10px">${btn('nst', 'Next storm')}</div>` : c < 20 ? '<p class="bad">The storm is breaking through. Take back a few moves and try another plan.</p>' : `<p class="who">Move ${n} of ${HOLD}.</p>`;
      }
      coach(msg); wire();
      await reply(msg);
    } catch (e) { noAnswer(); }
  }
  async function reply(msg) {
    const f = G.fen(), r = held ? await stormMove(f, w.wing) : await ask(f, level < 20 ? 8 : 15, level);
    if (my !== tok || !r.best) return;
    const m = G.move(uci(r.best)); last = [m.from, m.to];
    if (over()) { busy = false; return; }
    wait(msg + `<p>Stockfish played <b>${esc(m.san)}</b>. What does it attack?</p>`);
  }
  coach(intro);
  if (myTurn()) wait(); else { busy = true; show(side, false); reply(intro).catch(noAnswer); }
}

const next1 = () => openStorm(sx + 1 < STORMS.length ? sx + 1 : -1);
const modes = { learn: () => { if (cur.o.ex) cur = flat.find(x => x.l.id === P.last) || flat[0]; startLine(false); }, storm: stormMode, puzzle: () => mistakes(), win: winMode };
function mode(m, start) { $('top').innerHTML = ''; document.querySelectorAll('nav button').forEach(x => x.setAttribute('aria-pressed', x.dataset.m === m)); (start || modes[m])(); }
document.querySelectorAll('nav button').forEach(b => b.onclick = () => mode(b.dataset.m));
document.addEventListener('keydown', e => { if (e.target.matches('select')) return; const b = e.key === 'ArrowRight' ? $('next') : e.key === 'ArrowLeft' ? $('prev') : null; if (b && !b.disabled) { e.preventDefault(); b.click(); } });
startLine(false);
window.__t = { mistakes, card: () => C && C.q && C.q[0], G: () => G, move: (a, b) => onMove && onMove(a, b), OPENINGS, PUZZLES, WINS, STORMS, RULES, openStorm, best: (f, s) => score(f, s, 12) };
