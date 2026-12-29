import { Chess } from '../lib/chess.js';
import { Chessground } from '../lib/chessground.js';
import { Engine, winPercent } from './core.js';
import { applyLook, savedLook } from './themes.js';
import { OPENINGS, PUZZLES, THEMES, WINS } from './trainer-data.js';
const $ = i => document.getElementById(i);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let P = { lines: {}, puz: {}, win: {}, last: null };
try { P = Object.assign(P, JSON.parse(localStorage.getItem('trainer') || '{}')); } catch (e) {}
const save = () => { try { localStorage.setItem('trainer', JSON.stringify(P)); } catch (e) {} };

// ---- engine: one request at a time; a new screen makes old answers irrelevant (tok) ----
let tok = 0, eng = null, chain = Promise.resolve();
function ask(fen, depth, skill = 20) {
  if (!eng) eng = new Engine(() => new Worker('engine/stockfish-19-lite-single.js'));
  const run = chain.then(async () => {
    await Promise.race([eng.started, eng.failed]); eng.setSticky('Skill Level', skill);
    const j = await eng.analyze({ fen, turn: fen.split(' ')[1], depth, multipv: 1, limit: 6000 });
    if (!j.lines[0]) throw new Error(j.error || 'no answer');
    return { best: j.bestmove, ev: j.lines[0], pv: j.lines[0] ? j.lines[0].pv : [] };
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
const num = (i, c) => `${Math.floor(i / 2) + 1}${c === 'w' ? '.' : '...'}`;

// Sends the position to the analyzer around this page.
const send = id => parent === window ? '' : btn(id, 'Explain in the analyzer');
function sendTo(id, fen) { const b = $(id); if (b) b.onclick = () => parent.postMessage({ trainerFen: fen() }, location.origin === 'null' ? '*' : location.origin); }
addEventListener('message', e => { if (e.source === parent && e.data && typeof e.data.look === 'string') applyLook(e.data.look); });

// ---- openings: learn and drill ----
const flat = OPENINGS.flatMap(o => o.lines.map(l => ({ o, l })));
let cur = flat.find(x => x.l.id === P.last) || flat[0], step = 0, drill = false, errs = 0, tries = 0;
function pickLine() {
  $('pick').innerHTML = `<div class="ops">${OPENINGS.map(o => `<button data-o="${o.id}" aria-pressed="${o === cur.o}">${o.name}<small>${o.side === 'white' ? 'White' : o.id === 'caro' ? 'Black vs 1.e4' : 'Black vs 1.d4'}</small></button>`).join('')}</div>
  <label for="line" hidden>Line</label><select id="line" aria-label="Line">${cur.o.lines.map(l => `<option value="${l.id}" ${l === cur.l ? 'selected' : ''}>${esc(l.name)}${P.lines[l.id] ? ` (${P.lines[l.id]} clean ${P.lines[l.id] > 1 ? 'runs' : 'run'})` : ''}</option>`).join('')}</select>`;
  $('pick').querySelectorAll('[data-o]').forEach(b => b.onclick = () => { cur = flat.find(x => x.o.id === b.dataset.o); startLine(false); });
  $('line').onchange = e => { cur = flat.find(x => x.l.id === e.target.value); startLine(false); };
}
function setTo(n) { G = new Chess(); last = null; for (let i = 0; i < n; i++) { const m = G.move(cur.l.moves[i][0]); last = [m.from, m.to]; } step = n; }
function startLine(d) { tok++; drill = d; errs = 0; tries = 0; P.last = cur.l.id; save(); pickLine(); setTo(0); d ? drillNext() : learn(); }
const mine = i => (i % 2 === 0) === (cur.o.side === 'white');
function moveList(limit) {
  return `<div class="mv">${cur.l.moves.slice(0, limit).map(([s], i) => `${i % 2 ? '' : `<span>${i / 2 + 1}.</span>`}<button data-s="${i + 1}" class="${i + 1 === step ? 'on' : ''}">${s}</button>`).join('')}</div>`;
}
function planHtml() { return `<p><b>Your plan from here</b></p><ul>${cur.o.plan.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`; }
function learn() {
  onMove = null; const M = cur.l.moves, end = step === M.length;
  show(cur.o.side, false, last ? [{ orig: last[0], dest: last[1], brush: mine(step - 1) ? 'green' : 'red' }] : []);
  if (!step) coach(`<p class="who">${esc(cur.o.when)}</p><h2>${esc(cur.l.name)}</h2><p>${esc(cur.o.idea)}</p>`);
  else { const [s, w] = M[step - 1]; coach(`<p class="who">${mine(step - 1) ? 'Your move' : "Opponent's move"}</p><h2>${num(step - 1, step % 2 ? 'w' : 'b')} ${s}</h2><p>${esc(w)}</p>${end ? planHtml() : ''}`); }
  $('ctl').innerHTML = btn('prev', 'Back') + btn('next', end ? 'Practise it' : 'Next move', 'p');
  $('prev').disabled = !step;
  $('prev').onclick = () => { setTo(step - 1); learn(); };
  $('next').onclick = () => { if (end) startLine(true); else { setTo(step + 1); learn(); } };
  $('under').innerHTML = `<div class="row">${btn('drill', 'Practise from memory')}${end ? btn('playon', 'Play on against Stockfish') : ''}${send('ex')}</div>${moveList(M.length)}`;
  sendTo('ex', () => G.fen());
  $('drill').onclick = () => startLine(true);
  if (end) $('playon').onclick = () => playFrom(G.fen(), cur.o.side, null);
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
    $('ctl').innerHTML = btn('again', 'Repeat', errs ? 'p' : '') + btn('playon', 'Play on against Stockfish', errs ? '' : 'p');
    $('again').onclick = () => startLine(true); $('playon').onclick = () => playFrom(G.fen(), cur.o.side, null);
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
// Explain any other move with the engine: how much it costs and what the answer is.
async function judge(before, m, side) {
  try {
    const a = await score(before, side, 13), b = await score(m.after, side, 13), d = wpc(a.cp) - wpc(b.cp), r = b.pv[0] ? sanOf(m.after, b.pv[0]) : '';
    if (d < 4) return 'Stockfish says this move is also playable. The lesson uses another one because it fits the plan.';
    if (d < 12) return `It is a little worse. The opponent's best answer is <b>${esc(r)}</b>.`;
    return `<span class="bad">This loses a lot.</span> The opponent answers <b>${esc(r)}</b>.`;
  } catch (e) { return 'It does not follow the plan of this line.'; }
}

// ---- puzzles from the player's games ----
let pi = Math.max(0, PUZZLES.findIndex((_, i) => !P.puz[i]));
function puzzle() {
  const my = ++tok, z = PUZZLES[pi]; G = new Chess(z.fen); last = null; let closed = false;
  const side = G.turn() === 'w' ? 'white' : 'black';
  $('pick').innerHTML = `<div class="dots">${PUZZLES.map((_, i) => `<button data-i="${i}" class="${P.puz[i] ? 'ok' : ''}" aria-current="${i === pi}" aria-label="Puzzle ${i + 1}${P.puz[i] ? ', solved' : ''}">${i + 1}</button>`).join('')}</div>`;
  $('pick').querySelectorAll('button').forEach(b => b.onclick = () => { pi = +b.dataset.i; puzzle(); });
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
  const intro = w ? `<p class="who">You play ${side}. A real player had this position and did not win.</p><h2>${esc(w.name)}</h2><p>${esc(w.tip)}</p><p>Now win it.</p>` : `<h2>Use your plan</h2><ul>${cur.o.plan.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`;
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
    if (won && w) { P.win[wi] = 1; save(); }
    coach(won ? '<h2 class="good">Checkmate. You won it.</h2><p>Try it again at a higher strength, or take the next position.</p>' : G.isCheckmate() ? '<h2>Checkmate against you</h2><p>Take back a few moves and find where it turned.</p>' : '<h2>Draw</h2><p>With a winning position, watch out for stalemate: always leave his king a move, or give check. Take back and try again.</p>');
    return true;
  };
  $('undo').onclick = () => { if (busy || !hist.length) return; G = new Chess(hist.pop()); last = null; wait('<h2>Taken back</h2><p>Ask what he can check or take after your move.</p>'); };
  $('best').onclick = async () => { if (busy || !myTurn() || G.isGameOver()) return; const f = G.fen(); let r; try { r = await score(f, side, 16); } catch (e) { return noAnswer(); } if (my !== tok || G.fen() !== f || !r.best) return; const m = new Chess(f).move(uci(r.best)); show(side, true, [arrow(m)]); };
  function wait(html) { busy = false; if (html) coach(html); show(side, true); onMove = mv; }
  async function mv(from, to) {
    const before = G.fen(), m = G.move({ from, to, promotion: 'q' }); hist.push(before); last = [m.from, m.to]; busy = true; onMove = null; show(side, false);
    if (over()) { busy = false; return; }
    try {
      const a = await score(before, side, 13), b = await score(G.fen(), side, 13);
      if (my !== tok) return;
      const d = wpc(a.cp) - wpc(b.cp), better = a.best ? sanOf(before, a.best) : '', threat = b.pv[0] ? sanOf(G.fen(), b.pv[0]) : '';
      let msg = `<h2>${esc(m.san)}</h2><p>${d < 4 ? 'Good move.' : d < 12 ? `Fine, but <b>${esc(better)}</b> was better.` : `<span class="bad">Careful.</span> This allows <b>${esc(threat)}</b>. Better was <b>${esc(better)}</b>. Take back if you want to try again.`} Your winning chance: ${Math.round(wpc(b.cp))}%.</p>`;
      coach(msg);
      await reply(msg);
    } catch (e) { noAnswer(); }
  }
  async function reply(msg) {
    const f = G.fen(), r = await ask(f, level < 20 ? 8 : 15, level);
    if (my !== tok || !r.best) return;
    const m = G.move(uci(r.best)); last = [m.from, m.to];
    if (over()) { busy = false; return; }
    wait(msg + `<p>Stockfish played <b>${esc(m.san)}</b>. What does it attack?</p>`);
  }
  coach(intro);
  if (myTurn()) wait(); else { busy = true; show(side, false); reply(intro).catch(noAnswer); }
}

const modes = { learn: () => startLine(false), puzzle, win: winMode };
document.querySelectorAll('nav button').forEach(b => b.onclick = () => { document.querySelectorAll('nav button').forEach(x => x.setAttribute('aria-pressed', x === b)); modes[b.dataset.m](); });
document.addEventListener('keydown', e => { if (e.target.matches('select')) return; const b = e.key === 'ArrowRight' ? $('next') : e.key === 'ArrowLeft' ? $('prev') : null; if (b && !b.disabled) { e.preventDefault(); b.click(); } });
startLine(false);
window.__t = { G: () => G, move: (a, b) => onMove && onMove(a, b), OPENINGS, PUZZLES, WINS };
