import { Chess } from '../lib/chess.js';
import { Chessground } from '../lib/chessground.js';
import { HINT, LIVE, applyLook, savedLook, saveLook } from './themes.js';
import { toGrey, locate, readBoard, loadModel, interpret, flipMap } from './vision.js';
import { explainMove, overview, toThreat, passFen, ideas, phrase, walk, standing, materialText, evFor } from './explain.js';
import { Engine, fmtEval, winChances, winPercent, gameAccuracy, classifyMove, CLASSES, CLASS_INFO, material, engineProblem } from './core.js';
import { setupMine } from './mine.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('sfa.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('sfa.' + k, JSON.stringify(v)); } catch (e) {} },
};
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const SAMPLE = `[Event "Paris"]
[Site "Paris FRA"]
[Date "1858.??.??"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7
8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7
14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;
const CI = CLASS_INFO;
const ERR = new Set(['inaccuracy', 'mistake', 'miss', 'blunder']);
const KEY = new Set(['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder']);
const badge = (c, big) => c && CI[c] ? `<span class="cls${big ? ' big' : ''}" style="background:${CI[c].color}" title="${CI[c].label}">${CI[c].glyph}</span>` : '';
const epd = f => f.split(' ').slice(0, 4).join(' ');
let BOOK = null; // { n: [[eco, name]], p: { epd: nameIndex | -1 } } from lichess's CC0 opening list
async function loadBook() {
  if (BOOK) return BOOK;
  try { BOOK = await (await fetch('openings.json')).json(); } catch (e) { BOOK = { n: [], p: {} }; }
  return BOOK;
}
// Book moves: the unbroken run from the standard start that stays inside the opening list; and the opening's name.
function bookInfo(B, moves = S.moves, startFen = S.startFen) {
  const isBook = [], fens = moves.map(m => m.after);
  let name = null;
  if (startFen === START) for (let k = 0; k < fens.length; k++) {
    const idx = B.p[epd(fens[k])];
    if (idx === undefined) break;
    isBook[k] = true;
    if (idx >= 0) name = B.n[idx];
  }
  return { isBook, opening: name ? { eco: name[0], name: name[1] } : null };
}

const S = {
  headers: {}, startFen: START, moves: [], ply: 0, var: null, games: [],
  orient: store.get('orient', 'white'), engineOn: true, review: null, reviewing: false, live: null,
  set: Object.assign({ depth: 20, lines: 3, hash: 32, arrow: true, coords: true, rdepth: 14 }, store.get('set', {})),
};

// ---------- engine ----------
const status = (t, on) => { $('status').textContent = t; $('status').classList.toggle('on', !!on); };
let engineFailed = false;
// Multi-threaded Stockfish needs a cross-origin-isolated page (set up by sw.js); otherwise use the single-threaded build.
const CORES = Math.max(1, navigator.hardwareConcurrency || 1);
const MT = !!self.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined' && CORES > 1;
const MAX_THREADS = MT ? Math.min(CORES, 16) : 1;
if (S.set.threads == null || S.set.threads > MAX_THREADS) S.set.threads = MT ? Math.max(1, Math.min(CORES - 1, 8)) : 1;
const ENGINE_URL = MT ? 'engine/stockfish-19-lite.js' : 'engine/stockfish-19-lite-single.js';
const engine = new Engine(() => new Worker(ENGINE_URL), why => {
  engineFailed = true; status('Engine failed to load'); if (typeof X === 'object') update();
  $('emeta').textContent = `The engine could not start: ${why}. Check the connection, then reload the page.`;
});
setTimeout(() => { if (engine.name === 'Stockfish' && !engineFailed && $('emeta').textContent === 'Thinking…') $('emeta').textContent = 'Still loading the engine (about 2 MB). The first start is slow on a weak connection.'; }, 12000);
if (MT) engine.setSticky('Threads', S.set.threads);
engine.setSticky('Hash', S.set.hash);
engine.started.then(() => {
  status(MT ? `Engine ready · ${S.set.threads} thread${S.set.threads > 1 ? 's' : ''}` : 'Engine ready · 1 thread', true);
  $('engname').textContent = engine.name.replace(/ WASM$/, '');
  analyzeCurrent();
});

// ---------- board ----------
applyLook(savedLook());
const cg = Chessground($('board'), {
  fen: START, orientation: S.orient, coordinates: S.set.coords,
  animation: { enabled: true, duration: 180 },
  highlight: { lastMove: true, check: true },
  movable: { free: false, color: 'white', showDests: true, events: { after: onUserMove } },
  events: { select: () => onTouch() },
  premovable: { enabled: false },
  drawable: { enabled: true, visible: true },
});
new ResizeObserver(() => cg.redrawAll()).observe($('board'));
// Arrows in colours that stand out on the green board.
Object.assign(cg.state.drawable.brushes, {
  green: { key: 'hint', color: HINT, opacity: 1, lineWidth: 10 },
  paleGreen: { key: 'hint2', color: HINT, opacity: .5, lineWidth: 15 },
  blue: { key: 'live', color: LIVE, opacity: .8, lineWidth: 10 },
  paleBlue: { key: 'live2', color: LIVE, opacity: .45, lineWidth: 15 },
});

const pack = r => ({ captured: r.captured, san: r.san, uci: r.from + r.to + (r.promotion || ''), from: r.from, to: r.to, promotion: r.promotion, before: r.before, after: r.after, color: r.color });
const inVar = () => S.var && S.var.i > 0;
const curFen = () => inVar() ? S.var.moves[S.var.i - 1].after : S.ply ? S.moves[S.ply - 1].after : S.startFen;
const curMove = () => inVar() ? S.var.moves[S.var.i - 1] : S.ply ? S.moves[S.ply - 1] : null;
function dests(c) {
  const d = new Map();
  for (const m of c.moves({ verbose: true })) { if (!d.has(m.from)) d.set(m.from, []); d.get(m.from).push(m.to); }
  return d;
}
function syncBoard() {
  const fen = curFen(), c = new Chess(fen), turn = c.turn() === 'w' ? 'white' : 'black', m = curMove();
  cg.set({
    fen, turnColor: turn, orientation: S.orient, lastMove: m ? [m.from, m.to] : undefined,
    check: c.inCheck() ? turn : false, movable: S.show ? { color: undefined, dests: new Map() } : { color: turn, dests: dests(c) },
  });
  cg.setAutoShapes(shapes());
}
let hint = null; // { fen, uci } shown by the Best move button
function shapes() {
  const fen = curFen();
  if (S.show) return S.show.steps[S.show.i].arrows || [];
  if (hint && hint.fen === fen) return [{ orig: hint.uci.slice(0, 2), dest: hint.uci.slice(2, 4), brush: 'green' }];
  if (X.on) return X.arrows;
  if (S.retry) return []; // no help while the user is looking for the better move
  const bad = S.review && !inVar() && S.ply ? S.ply - 1 : -1; // after a weak move: what would have been better
  if (bad >= 0 && ERR.has(S.review.judg[bad]) && S.review.best[bad]) return [{ orig: S.review.best[bad].slice(0, 2), dest: S.review.best[bad].slice(2, 4), brush: 'green' }];
  if (S.view === 'walk' && inVar()) { // own line: one arrow, the best move for the side to move
    const u = (linePos(fen) || {}).best; return u ? [{ orig: u.slice(0, 2), dest: u.slice(2, 4), brush: 'green' }] : [];
  }
  if (S.view !== 'normal') return []; // the review screen shows one arrow only: the better move
  if (!S.set.arrow) return [];
  const l = S.live && S.live.fen === fen && S.live.lines[0];
  if (l && l.pv[0]) return [{ orig: l.pv[0].slice(0, 2), dest: l.pv[0].slice(2, 4), brush: 'paleBlue' }];
  const r = S.review, k = !inVar() ? S.ply : -1;
  if (r && k >= 0 && r.best[k]) return [{ orig: r.best[k].slice(0, 2), dest: r.best[k].slice(2, 4), brush: 'paleGreen' }];
  return [];
}

// ---------- moves & navigation ----------
function applyMove(mv) {
  let r;
  try { r = new Chess(curFen()).move(mv); } catch (e) { return false; }
  const m = pack(r);
  if (S.var && S.var.i === 0) S.var = null;
  if (!S.var) {
    const next = S.moves[S.ply];
    if (next && next.uci === m.uci) { S.ply++; return true; }
    S.var = { base: S.ply, moves: [m], i: 1 };
  } else {
    const nx = S.var.moves[S.var.i];
    if (nx && nx.uci === m.uci) S.var.i++;
    else { S.var.moves = S.var.moves.slice(0, S.var.i); S.var.moves.push(m); S.var.i++; }
  }
  return true;
}
const uciToMove = u => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
function playUcis(list) { for (const u of list) if (!applyMove(uciToMove(u))) break; update(); }

function onUserMove(orig, dest) {
  if (S.retry && !S.var) { const g = S.moves[S.retry.k]; if (g.from === orig && g.to === dest && !g.promotion) { toast(`${g.san} is the move from the game. Try another one.`); syncBoard(); return; } }
  const p = new Chess(curFen()).get(orig);
  if (p && p.type === 'p' && (dest[1] === '8' || dest[1] === '1')) {
    askPromo(p.color).then(pr => { if (!pr || (S.retry && !S.var && S.moves[S.retry.k].uci === orig + dest + pr) || !applyMove({ from: orig, to: dest, promotion: pr })) syncBoard(); else moved(); });
    return;
  }
  if (!applyMove({ from: orig, to: dest })) syncBoard(); else moved();
}
const moved = () => { if (S.view === 'summary' && S.review) setView('walk'); else update(); }; // a move on the board opens the review board
function askPromo(color) {
  const d = $('promo'), names = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' };
  for (const b of d.querySelectorAll('button[data-p]'))
    b.innerHTML = `<div class="cg-wrap" style="width:100%;height:100%;pointer-events:none"><piece class="${names[b.dataset.p]} ${color === 'w' ? 'white' : 'black'}" style="position:static;display:block;width:100%;height:100%;background-size:cover"></piece></div>`;
  d.hidden = false;
  return new Promise(res => {
    d.onclick = e => { const b = e.target.closest('button[data-p]'); if (b || e.target === d) { d.hidden = true; res(b ? b.dataset.p : null); } };
  });
}
function go(delta) {
  if (S.show) return showStep(delta);
  if (S.var) {
    const i = S.var.i + delta;
    if (i < 0) { S.var = null; S.ply = Math.max(0, S.ply - 1); }
    else S.var.i = Math.min(i, S.var.moves.length);
  } else S.ply = Math.max(0, Math.min(S.moves.length, S.ply + delta));
  update();
}
function gotoPly(p) { S.show = null; S.var = null; S.ply = Math.max(0, Math.min(S.moves.length, p)); update(); }
$('bFirst').onclick = () => gotoPly(0);
$('bLast').onclick = () => { if (S.var) { S.var.i = S.var.moves.length; update(); } else gotoPly(S.moves.length); };
$('bPrev').onclick = () => go(-1);
$('bNext').onclick = () => go(1);
$('bBack').onclick = () => lineBack();
$('bFlip').onclick = () => { S.orient = S.orient === 'white' ? 'black' : 'white'; store.set('orient', S.orient); syncBoard(); renderPlayers(); renderEvalBar(); };
$('bEngine').onclick = () => {
  S.engineOn = !S.engineOn;
  $('bEngine').classList.toggle('on', S.engineOn); $('bEngine').setAttribute('aria-pressed', S.engineOn);
  if (!S.engineOn && !S.reviewing) { engine.stop(); S.live = null; }
  update();
};
const DLG = ['promo', 'picDlg', 'edDlg', 'userDlg'];
const busyElsewhere = () => !$('trainer').hidden || !$('mine').hidden || !$('busy').hidden || DLG.some(d => !$(d).hidden);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { // closes the window on top
    const d = DLG.find(x => !$(x).hidden); if (!d) return;
    if (d === 'promo') $('promo').click(); else $({ picDlg: 'picCancel', edDlg: 'edCancel', userDlg: 'userCancel' }[d]).click(); return;
  }
  if (e.ctrlKey || e.altKey || e.metaKey || busyElsewhere() || e.target.closest('textarea,input,select')) return;
  const k = { ArrowLeft: () => go(-1), ArrowRight: () => go(1), ArrowUp: () => gotoPly(0), ArrowDown: () => $('bLast').onclick(), Home: () => gotoPly(0), End: () => $('bLast').onclick(), f: () => $('bFlip').onclick() }[e.key];
  if (k) { e.preventDefault(); k(); }
});

// ---------- rendering ----------
function update() { if (hint && hint.fen !== curFen()) { hint = null; $('hint').hidden = true; } checkRetry(); syncBoard(); renderMoves(); renderVar(); renderPlayers(); analyzeCurrent(); renderJudge(); }
// Best move button: first tap shows the engine's best move here (arrow and text); a second tap plays it.
function bestHere() {
  const fen = curFen(), l = !S.retry && S.live && S.live.fen === fen && S.live.lines[0];
  if (l && l.pv[0]) return { uci: l.pv[0], ev: l, depth: S.live.depth, src: 'live' };
  const r = S.review;
  if (r && S.retry && !S.var && r.best[S.ply]) return { uci: r.best[S.ply], ev: r.evals[S.ply], depth: r.deep, src: 'review' };
  if (r && !S.var && r.best[S.ply]) return { uci: r.best[S.ply], ev: r.evals[S.ply], depth: r.depth, src: 'review' };
  return null;
}
$('bBest').onclick = () => {
  const fen = curFen(), c = new Chess(fen);
  if (c.isGameOver()) { toast('The game is over in this position'); return; }
  // second tap: play the move that is being shown
  if (hint && hint.fen === fen) { const u = hint.uci; hint = null; $('hint').hidden = true; playUcis([u]); return; }
  const b = bestHere();
  if (!b) { toast(S.engineOn ? 'Stockfish is still thinking, try again in a moment' : 'Turn the engine on, or review the game, to get the best move'); return; }
  hint = { fen, uci: b.uci }; if (S.retry) S.retry.told = true;
  const san = sanLine(fen, [b.uci], 1)[0];
  $('hint').innerHTML = `<span>Best move: <b>${esc(san ? san.san : b.uci)}</b> (${fmtEval(b.ev)}, depth ${b.depth})</span><button id="bPlayBest">Play it</button>`;
  $('hint').hidden = false;
  $('bPlayBest').onclick = () => $('bBest').onclick();
  cg.setAutoShapes(shapes()); renderJudge();
};
// ---------- own line: moves that were not played in the game, judged like the game's own moves ----------
// LINE: what Stockfish found for a position of such a line: { ev, best, pv, alt: value of the second-best move, if it was needed }
const LINE = new Map();
const lineDepth = () => Math.max(20, (S.review && S.review.deep) || 0);
function linePos(fen) {
  const key = lineDepth() + fen; if (LINE.has(key)) return LINE.get(key);
  const t = terminalEval(new Chess(fen)), x = t ? { ev: t, best: null, pv: [] } : null;
  if (x) LINE.set(key, x);
  return x;
}
// Is the engine judging an own line now? On the review screen always; on the analysis board when it is free for it.
const lineLive = () => !!(S.review && inVar() && !S.show && !S.retry && !engineFailed && !S.var.fail && (S.view === 'walk' || (S.view === 'normal' && S.engineOn && !X.on && !S.reviewing)));
const baseFen = v => v.base ? S.moves[v.base - 1].after : S.startFen;
// What to search next: first the two positions around the move on the board, then the rest of the line; and last,
// where the best move was played, how good the second best was. Only that tells a Great move from a Best one.
function lineNeed() {
  if (early && early === curFen() && S.view === 'walk' && S.review && !inVar() && !S.show && !S.retry && !engineFailed && !linePos(early)) return { fen: early };
  if (!lineLive()) return null;
  const v = S.var, all = [baseFen(v), ...v.moves.map(m => m.after)], order = [v.i - 1, v.i, ...all.keys()];
  const i = order.find(q => !linePos(all[q]));
  if (i !== undefined) return { fen: all[i] };
  const k = order.find(q => {
    const m = v.moves[q], x = linePos(all[q]), prev = q ? v.moves[q - 1] : S.moves[v.base - 1];
    return m && x.alt === undefined && x.best === m.uci && !(prev && prev.captured && prev.to === m.to) && EP(x.ev, m.color) >= 0.15;
  });
  return k === undefined ? null : { fen: all[k], not: linePos(all[k]).best };
}
// A touched piece on the review board often means an own move is coming: start with the position before it.
let early = null;
function onTouch() { if (S.view === 'walk' && S.review && !inVar() && !S.show && !S.retry) { early = curFen(); checkLine(); } }
let lineJob = null;
const checkLine = () => lineJob || (lineJob = runLine().finally(() => { lineJob = null; }));
async function runLine() {
  await loadBook();
  for (let need, bad = 0; (need = lineNeed());) {
    const { fen, not } = need, c = fen.split(' ')[1], x = linePos(fen), nodes = Math.round(1e6 * Math.max(1, 1.6 ** (S.review.depth - 14)) * (1 + (S.set.threads - 1) / 4)); // at least as much work as in the review
    const ask = (depth, more) => engine.analyze({ fen, turn: c, depth, multipv: 1, limit: 6000, nodes, ...more });
    if (not) { // a quick look first, and a full search only if the gap could be big enough
      const moves = new Chess(fen).moves({ verbose: true }).map(uciM).filter(u => u !== not); let j = null;
      if (moves.length) {
        j = await ask(8, { moves });
        if (!j.cancelled && j.lines[0] && EP(x.ev, c) - EP(evOf(j.lines[0]), c) >= 0.08) j = await ask(Math.max(14, S.review.depth), { moves });
        if (j.cancelled) continue;
      }
      x.alt = j && j.lines[0] ? evOf(j.lines[0]) : null;
    } else {
      const j = await ask(lineDepth(), { onInfo: j => {
        if (fen !== curFen() || !lineLive()) return;
        S.live = j; if (!rafPending) { rafPending = true; requestAnimationFrame(() => { rafPending = false; if (S.live && S.live.fen === curFen() && lineLive() && !linePos(S.live.fen)) renderLive(); }); }
      } });
      if (j.cancelled) continue; // the user went on: look again at what is needed
      if (!j.lines[0]) { if (++bad > 2 && S.var) { S.var.fail = true; renderJudge(); } continue; }
      if (LINE.size > 600) LINE.clear();
      LINE.set(lineDepth() + fen, { ev: evOf(j.lines[0]), best: j.bestmove || j.lines[0].pv[0], pv: j.lines[0].pv.slice(0, 10) });
    }
    if (!lineLive()) continue;
    const now = linePos(curFen()); if (now) { evNow = now.ev; renderEvalBar(); $('ebig').textContent = fmtEval(evNow); }
    cg.setAutoShapes(shapes()); renderVar(); renderJudge();
  }
}
// The moves behind the position shown with their results: the review itself, or the game up to the branch and then the own line.
let lastTrack = {};
function track(v = inVar() ? S.var : null) {
  const r = S.review;
  if (!r || !v || !v.moves.length) return r;
  const line = [...S.moves.slice(0, v.base), ...v.moves], got = [baseFen(v), ...v.moves.map(m => m.after)].map(linePos);
  const sig = [v.base, lineDepth(), !!BOOK, line.map(m => m.uci).join(' '), got.map(x => !x ? 0 : x.alt === undefined ? 1 : 2).join('')].join('|');
  if (lastTrack.of === r && lastTrack.sig === sig) return lastTrack.t;
  const cut = a => (a || []).slice(0, v.base), t = { line, evals: cut(r.evals), best: cut(r.best), pvs: cut(r.pvs), judg: cut(r.judg), depth: r.depth, deep: r.deep };
  got.forEach((x, i) => { if (x) { t.evals[v.base + i] = x.ev; t.best[v.base + i] = x.best; t.pvs[v.base + i] = x.pv; } });
  let book = S.startFen === START && !!BOOK && S.moves.slice(0, v.base).every(m => BOOK.p[epd(m.after)] !== undefined);
  v.moves.forEach((m, i) => {
    const k = v.base + i; book = book && BOOK.p[epd(m.after)] !== undefined;
    if (got[i] && got[i + 1]) t.judg[k] = labelOf(m, got[i], got[i + 1], line[k - 1], t.judg[k - 1], book);
  });
  lastTrack = { of: r, sig, t };
  return t;
}
const movesOf = r => r.line || S.moves;
const at = () => (inVar() ? S.var.base + S.var.i : S.ply) - 1; // index of the move just played, in track()
const lineBack = () => { const v = S.var; if (v) gotoPly(v.back !== undefined ? v.back : v.base); };

// ---------- coach: one message about the position on the board ----------
const WHAT = { brilliant: 'is brilliant', great: 'is a great move', best: 'is the best move', excellent: 'is excellent', good: 'is good',
  book: 'is a book move', inaccuracy: 'is an inaccuracy', mistake: 'is a mistake', miss: 'is a missed chance', blunder: 'is a blunder' };
const mateKeep = new Map(); // positions Stockfish refuses -> the quick mate the app found
const reasons = new WeakMap(); // review -> sentences already worked out
// The most useful sentence of the full explanation, worked out from the review's own evaluations.
// What the review knows about position i, in the form the explanations need.
function rInfo(r, i) {
  const pv = r.pvs && r.pvs[i] && r.pvs[i].length && r.pvs[i][0] === r.best[i] ? r.pvs[i] : r.best[i] ? [r.best[i]] : [];
  return { fen: i ? movesOf(r)[i - 1].after : S.startFen, ev: r.evals[i], lines: pv.length ? [{ ...r.evals[i], pv }] : [] };
}
const explained = (r, k) => explainMove(rInfo(r, k), movesOf(r)[k].uci, rInfo(r, k + 1), null, null, { prev: movesOf(r)[k - 1], book: r.judg[k] === 'book', cls: r.judg[k] });
function reasonFor(r, k) {
  if (!reasons.has(r)) reasons.set(r, []);
  const memo = reasons.get(r);
  if (memo[k] !== undefined) return memo[k];
  let t = '';
  try { const e = explained(r, k); t = (e.bad ? e.why.find(x => !/ has a point: /.test(x)) : e.why[0]) || ''; } catch (e) {}
  return memo[k] = t;
}
const evPill = (ev, live) => live && !ev ? '<span data-live class="cev">…</span>' : ev ? `<span${live ? ' data-live' : ''} class="cev ${ev.mate !== undefined ? (ev.mate > 0 ? '' : 'b') : ev.mateIn0 ? (ev.mateIn0 > 0 ? '' : 'b') : ev.cp < 0 ? 'b' : ''}">${fmtEval(ev)}</span>` : '<span></span>';
const msg = (b, t, p, ev, live) => `${b}<h2>${t}</h2>${evPill(ev, live)}${p ? `<p>${p}</p>` : ''}`;
// One judged move: its label, the reason, and what would have been better. more: added at the end.
function moveMsg(r, k, more = '') {
  const j = r.judg[k], m = movesOf(r)[k], bm = !['best', 'book', 'great', 'brilliant'].includes(j) && r.best[k] !== m.uci && r.best[k] ? sanLine(m.before, [r.best[k]], 1)[0] : null;
  const extra = r.line ? '' : k === lastBook(r) && r.opening ? `The opening is the <b>${esc(r.opening.name)}</b>. This was the last known book move.`
    : k === S.moves.length - 1 && S.headers.Termination ? `${esc(S.headers.Termination)}.`.replace(/\.\.$/, '.') : '';
  const why = extra ? '' : reasonFor(r, k), better = bm ? `${ERR.has(j) ? 'Better was' : 'First choice:'} <b>${esc(bm.san)}</b>.` : '';
  return msg(badge(j, true), `${esc(m.san)} ${WHAT[j]}`, [ERR.has(j) ? better + ' ' + (why || extra) : extra || why || better].join('').trim() + more, r.evals[k + 1]);
}
function coachHtml() {
  const r = S.review;
  if (S.show) { const h = S.show, x = h.steps[h.i]; return msg(x.badge ? badge(x.badge, true) : '<span class="cls big" style="background:#c9a227"><svg viewBox="0 0 24 24"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.500 10.900c.6.5 1 1.200 1 2.100h5c0-.9.4-1.600 1-2.100A6 6 0 0 0 12 3z"/></svg></span>', `${x.title}${h.steps.length > 1 ? ` <small>${h.i + 1}/${h.steps.length}</small>` : ''}`, x.text, x.ev); }
  if (S.retry && !hint) {
    const q = S.retry, m = S.moves[q.k];
    if (!S.var) return msg(badge(r.judg[q.k], true), `Find a better move than ${esc(m.san)}`, `Play it on the board for ${m.color === 'w' ? 'White' : 'Black'}. Tap Best if you want to see the answer.`);
    const mine = S.var.moves[0];
    if (q.state === 'wait') return msg('', `Checking ${esc(mine.san)}…`, S.reviewing ? 'Stockfish is still busy with the review. The answer comes right after it.' : '');
    if (q.state === 'best') return msg(badge('best', true), `${esc(mine.san)} is the best move`, q.told ? 'That is the answer. Tap Next to go on with the game.' : 'You found it. Tap Next to go on with the game.', q.ev);
    if (q.state === 'fine') return msg(badge('excellent', true), `${esc(mine.san)} is good enough`, `It is better than ${esc(m.san)}. Stockfish's first choice is <b>${esc(sanLine(m.before, [r.best[q.k]], 1)[0].san)}</b>.`, q.ev);
    return msg(badge('mistake', true), `${esc(mine.san)} is not it`, q.off ? 'It is not the first choice of the review. Turn the engine on to have other moves checked.' : 'There is something better. Tap Try again.', q.ev);
  }
  if (hint) { const x = sanLine(hint.fen, [hint.uci], 1)[0]; return msg(badge('best', true), `Best move: ${esc(x ? x.san : hint.uci)}`, '<button data-c="play">Play it on the board</button>', evNow); }
  if (S.var && S.var.i) {
    const v = S.var, m = v.moves[v.i - 1], t = track(), k = at();
    if (t && t.judg[k]) {
      const u = t.best[k + 1], now = u ? sanLine(m.after, [u], 1)[0] : null;
      return moveMsg(t, k, now ? ` Best for ${sideOf(now.color)} now: <button data-c="now">${esc(now.san)}</button>.` : '');
    }
    if (v.fail) return msg('', 'No answer from Stockfish', '<button data-c="back">Back to the game</button>');
    if (lineLive()) return msg('', `Checking ${esc(m.san)}…`, 'Stockfish compares your move with the best one.', evNow, true);
    return msg('', `${S.moves.length ? 'Your own line' : 'You played'}: ${esc(m.san)}`, S.moves.length ? '<button data-c="back">Back to the game</button>' : 'Tap Explain to learn what this move does.', S.engineOn ? evNow : null, S.engineOn);
  }
  if (!S.moves.length) return S.startFen === START ? msg('', 'Load a game to review', '<button data-c="last">Get my last chess.com game</button>, or play moves on the board.')
    : engineProblem(S.startFen) ? (mateKeep.get(S.startFen) || {}).n ? msg(badge('best', true), `${S.startFen.split(' ')[1] === 'w' ? 'White' : 'Black'} has mate in ${mateKeep.get(S.startFen).n}`, `Found by the app itself. Stockfish refuses this position: ${engineProblem(S.startFen)}`, evNow) : msg('', 'Stockfish refuses this position', `${engineProblem(S.startFen)} Tap Explain to look for a quick mate.`, evNow)
    : msg('', 'Position loaded', `It is ${S.startFen.split(' ')[1] === 'w' ? 'White' : 'Black'}'s move. Tap Explain to see what matters here.`);
  if (!r) return S.reviewing ? msg('', 'Reviewing the game…', 'The first results appear in a few seconds.') : msg('', 'Ready to review', 'Tap Review and Stockfish will check every move of this game.');
  if (!S.ply) return msg('', r.partial ? 'First results' : 'Game review', `Accuracy: White <b>${r.acc.w != null ? r.acc.w.toFixed(1) + '%' : '–'}</b>, Black <b>${r.acc.b != null ? r.acc.b.toFixed(1) + '%' : '–'}</b>. Tap ${S.view === 'summary' ? 'Continue review' : 'Next'} to go through the moves.`);
  return moveMsg(r, S.ply - 1);
}
function renderJudge() {
  const t = S.review && !S.retry ? track() : null, k = at(), x = S.show && S.show.steps[S.show.i];
  $('coach').innerHTML = coachHtml(); fitCoach();
  if (x) { if (x.mark) placeBadge(x.mark, x.markAs); else $('sqbadge').hidden = true; }
  else if (t && k >= 0 && t.judg[k]) placeBadge(movesOf(t)[k], t.judg[k]);
  else if (S.retry && S.var && S.retry.state !== 'wait') placeBadge(S.var.moves[0], { best: 'best', fine: 'excellent' }[S.retry.state] || 'mistake');
  else $('sqbadge').hidden = true;
  renderStrip(); renderActs();
}
// Long texts get a smaller type, so that everything stays visible inside the message box without scrolling.
function fitCoach() {
  const c = $('coach'), p = c.querySelector('p'), walk = S.view === 'walk'; c.classList.remove('clip');
  if (!p) return;
  const room = walk && (phone.matches || low.matches) ? c.parentElement.clientHeight : c.clientHeight;
  c.style.cssText = 'height:auto;min-height:0;max-height:none;align-self:start'; p.style.display = 'block'; // its natural height
  const ok = (walk ? [16.5, 15.5, 14.5, 13.5, 12.5] : [15, 14, 13, 12.5]).some(f => { p.style.fontSize = f + 'px'; return c.offsetHeight <= room; });
  c.style.cssText = ''; if (!ok) { p.style.display = ''; c.classList.add('clip'); }
}
// Review screen of a phone: big arrows under the board when there is room for them, else the small ones beside the moves.
function fitWalk() { document.body.classList.toggle('bignav', low.matches || (phone.matches && innerHeight - innerWidth >= 334)); }
addEventListener('resize', () => { fitWalk(); fitCoach(); });
$('coach').onclick = e => {
  const c = (e.target.closest('button[data-c]') || { dataset: {} }).dataset.c;
  if (c === 'play') $('bBest').onclick(); else if (c === 'now') { const u = track().best[at() + 1]; if (u) playUcis([u]); } else if (c === 'back') $('bBack').onclick(); else if (c === 'last') $('bCdc').onclick();
};

// ---------- phone: moves in one row, and the four main buttons ----------
let stripKey = '';
function renderStrip() {
  const v = S.show ? S.show.var : S.retry ? null : S.var, own = v && v.moves.length ? v : null, r = own ? track(own) : S.review;
  const mv = own ? [...S.moves.slice(0, own.base), ...own.moves] : S.moves, base = own ? own.base : mv.length, box = $('strip');
  const key = [base, mv.map(m => m.uci).join(), r ? r.judg.join() : ''].join('|');
  if (key !== stripKey || !box.firstChild) {
    stripKey = key; const lb = r ? lastBook(r) : -1, mark = k => r && r.judg[k] && (k >= base || KEY.has(r.judg[k]) || k === lb);
    box.innerHTML = mv.length ? mv.map((m, k) => (k === base && S.moves.length ? '<span class="own">Your line</span>' : '') + (m.color === 'w' || !k || k === base ? `<span>${m.before.split(' ')[5]}${m.color === 'w' ? '.' : '…'}</span>` : '') +
      `<button ${k >= base ? `data-v="${k - base + 1}"` : `data-ply="${k + 1}"`}${mark(k) ? ` style="color:${CI[r.judg[k]].color}"` : ''}>${mark(k) ? badge(r.judg[k]) : ''}${esc(m.san)}</button>`).join('') : '<span>No moves yet</span>';
  }
  const old = box.querySelector('.cur'), cur = own && own.i ? box.querySelector(`[data-v="${own.i}"]`) : (S.show ? S.show.ply : S.ply) ? box.querySelector(`[data-ply="${S.show ? S.show.ply : S.ply}"]`) : null;
  if (old && old !== cur) old.classList.remove('cur');
  if (cur) { cur.classList.add('cur'); box.scrollLeft = cur.offsetLeft - (box.clientWidth - cur.offsetWidth) / 2; } else box.scrollLeft = 0;
  $('stPrev').disabled = !S.ply && !S.var; $('stNext').disabled = S.var ? S.var.i >= S.var.moves.length : S.ply >= S.moves.length;
}
// Tapping a move: of the game, or of the own line.
const toMove = e => { const b = e.target.closest('button[data-ply],button[data-v]'); if (!b) return; if (b.dataset.v && S.var) { S.var.i = +b.dataset.v; update(); } else gotoPly(+b.dataset.ply); };
$('strip').onclick = toMove; $('vartxt').onclick = toMove;
$('stPrev').onclick = () => go(-1);
$('stNext').onclick = () => go(1);
$('nPrev').onclick = () => go(-1);
$('nNext').onclick = () => go(1);
const canRetry = () => !!(S.review && !inVar() && !S.retry && S.ply && ERR.has(S.review.judg[S.ply - 1]) && S.review.best[S.ply - 1]);
// Key moves, where the Next button stops: the last book move, everything marked, and the end of the game.
const lastBook = r => { let k = -1; while (r.judg[k + 1] === 'book') k++; return k; };
const isStop = (r, k) => S.set.nextAll || KEY.has(r.judg[k]) || k === lastBook(r) || k === S.moves.length - 1;
function nextStop() { const r = S.review; for (let k = S.ply; k < S.moves.length; k++) if (isStop(r, k)) return k + 1; return S.moves.length; }
// The move the Best button is about: the one just played, never the coming one.
const judged = () => S.retry ? S.review : track();
function bestFor() {
  const t = judged(); if (!t) return -1;
  const k = S.retry ? S.retry.k : at();
  return k >= 0 && t.best[k] && t.judg[k] ? k : -1;
}
const wasBest = k => { const t = judged(), m = movesOf(t)[k]; return (m.uci === t.best[k] || /#$/.test(m.san)) && !S.retry; };
function nextLabel() {
  if (S.retry) return S.retry.state === 'wrong' ? 'Try again' : 'Next';
  if (S.view === 'summary') return 'Continue review';
  if (S.view === 'walk') return inVar() ? 'Back to game' : S.ply >= S.moves.length ? 'Finish' : 'Next';
  if (!S.moves.length && !S.var) return S.startFen === START ? 'Load' : 'Explain';
  return !S.review && !S.reviewing && !S.var && S.moves.length ? 'Review' : 'Next';
}
function renderActs() {
  const l = nextLabel(), walk = S.view === 'walk', bk = bestFor(); $('aNext').textContent = l;
  $('aNext').disabled = l === 'Next' && !S.retry && !walk && (S.var ? S.var.i >= S.var.moves.length : S.ply >= S.moves.length);
  $('aRetry').disabled = !canRetry() && !S.retry; $('aRetry').setAttribute('aria-pressed', !!S.retry);
  $('aExplain').setAttribute('aria-pressed', X.on); $('aExplain').disabled = walk && (at() < 0 || !!S.retry || !judged().judg[at()]);
  $('aBest').disabled = walk && (bk < 0 || wasBest(bk));
  document.body.classList.toggle('showing', !!S.show);
  if (S.show) { $('sPrev').disabled = !S.show.i; $('sNextS').disabled = S.show.i >= S.show.steps.length - 1; }
  $('nPrev').disabled = S.show ? $('sPrev').disabled : $('stPrev').disabled;
  $('nNext').disabled = S.show ? $('sNextS').disabled : $('stNext').disabled;
}
// phone: held upright; low: a phone held sideways
const phone = matchMedia('(max-width:699px)'), low = matchMedia('(max-height:520px) and (min-width:560px)'), calm = matchMedia('(prefers-reduced-motion:reduce)');
const showPanel = () => { if (phone.matches && S.view === 'normal') document.querySelector('.tabs').scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'start' }); };
const showBoard = () => { if (phone.matches) scrollTo({ top: 0, behavior: calm.matches ? 'auto' : 'smooth' }); };
$('aExplain').onclick = () => {
  if (S.view !== 'normal') { if (S.view === 'summary') setView('walk'); if (at() >= 0) startExplain(at()); return; }
  if (S.retry) endRetry();
  if (X.on && (!phone.matches || scrollY > 80)) { showTab('analysis'); showBoard(); } else { showTab('explain'); showPanel(); }
};
$('aBest').onclick = () => {
  showBoard();
  const k = bestFor();
  if (k < 0) return $('bBest').onclick(); // no reviewed move here: the engine's best move for this position
  if (wasBest(k)) return toast(`${movesOf(judged())[k].san} was already the best move`);
  startBest(k);
};
$('aRetry').onclick = () => { if (S.retry) { const k = S.retry.k; S.retry = null; gotoPly(k + 1); } else if (canRetry()) startRetry(S.ply - 1); };
$('aNext').onclick = () => {
  const l = nextLabel();
  if (l === 'Continue review') return continueReview();
  if (l === 'Finish') return setView('summary');
  if (l === 'Back to game') return lineBack();
  if (l === 'Try again') return startRetry(S.retry.k);
  if (S.retry) { const k = S.retry.k; S.retry = null; return gotoPly(k + 1); }
  if (S.view === 'walk') return gotoPly(nextStop());
  if (l === 'Review') return runReview();
  if (l === 'Load') { showTab('load'); return showPanel(); }
  if (l === 'Explain') { showTab('explain'); return showPanel(); }
  go(1);
};
$('bGear').onclick = () => { if (!$('trainer').hidden) showTrainer(false); showTab('settings'); showPanel(); };

// ---------- Best and Explain: a few steps on the board, closed with "Got it" ----------
// S.show = { ply: where to return to, var: the own line to return to, off: moves of S.var before the shown line (Best only), i, steps: [{ title, text, ev, badge, arrows, mark, markAs, at: moves of the shown line }] }
const plain = t => t.replace(/<[^>]*>/g, '');
const cap1 = t => t.charAt(0).toUpperCase() + t.slice(1);
const sideOf = c => c === 'w' ? 'White' : 'Black';
function startBest(k) {
  const r = judged(), mv = movesOf(r), g = mv[k], u = r.best[k], pv = r.pvs && r.pvs[k] && r.pvs[k][0] === u ? r.pvs[k] : [u], line = [];
  const c = new Chess(g.before);
  for (const x of pv.slice(0, 7)) { try { line.push(pack(c.move(uciToMove(x)))); } catch (e) { break; } }
  if (!line.length) return;
  const b = line[0], me = e => g.color === 'w' ? winPercent(e) : 100 - winPercent(e), end = terminalEval(new Chess(b.after));
  let t = '';
  try {
    const e = explainMove(rInfo(r, k), u, { fen: b.after, ev: end || r.evals[k], lines: pv.length > 1 ? [{ ...r.evals[k], pv: pv.slice(1) }] : [] }, null, null, { prev: mv[k - 1], cls: 'best' });
    t = e.why[0]; const more = e.why[1] && !/still worse/.test(e.why[1]) ? ' ' + e.why[1] : ''; if (plain(t + more).length < 90) t += more;
  } catch (e) {}
  const a = Math.round(me(r.evals[k])), z = Math.round(me(r.evals[k + 1]));
  const chance = ` ${sideOf(g.color)}'s winning chance stays at ${a}%. After ${esc(g.san)} it was ${z}%.`;
  if (a - z >= 2 && plain(t + chance).length < 185) t += chance;
  const words = walk(g.before, pv, 7, mv[k - 1]);
  const steps = line.map((m, i) => i ? {
    title: `${words[i].num}${m.color === 'w' ? '.' : '…'} ${esc(m.san)}`, text: `${sideOf(m.color)} ${m.color === g.color ? 'goes on' : 'answers'} with ${esc(m.san)}.${words[i].t ? ` It ${words[i].t}.` : ''}`, ev: r.evals[k], badge: 'best', arrows: [],
  } : { title: `${esc(m.san)} is best`, text: t.trim(), ev: end || r.evals[k], badge: 'best', arrows: [], mark: m, markAs: 'best' });
  const own = S.retry ? null : S.var, off = r.line && k >= own.base ? k - own.base : 0;
  S.retry = null; hint = null; $('hint').hidden = true;
  S.show = { ply: k + 1, var: own, off, i: 0, steps };
  if (r.line && k >= own.base) S.var = { base: own.base, moves: [...own.moves.slice(0, off), ...line], i: off + 1 };
  else { S.ply = k; S.var = { base: k, moves: line, i: 1 }; }
  update();
}
function startExplain(k) {
  const r = track(); if (!r) return; const m = movesOf(r)[k];
  let e; try { e = explained(r, k); } catch (x) { return toast('No explanation for this move'); }
  const arrow = (u, brush) => [{ orig: u.slice(0, 2), dest: u.slice(2, 4), brush }], reply = r.best[k + 1];
  const items = e.why.map(t => ({ t, a: e.bad && reply && t.includes(sanLine(m.after, [reply], 1)[0].san) ? arrow(reply, 'red') : [] }));
  if (e.better) items.push({ t: `${e.bad ? 'Better was' : "Stockfish's first choice was"} <b>${esc(e.better.san)}</b>: it ${e.better.t}.`, a: arrow(e.better.uci, 'green') });
  if (reply && !e.bad) { const w = walk(m.after, [reply], 1, m)[0]; if (w) items.push({ t: `Now ${sideOf(w.color)}'s best move is <b>${esc(w.san)}</b>.${w.t ? ` It ${w.t}.` : ''}`, a: arrow(reply, 'blue') }); }
  items.push({ t: `<b>Remember:</b> ${esc(e.lesson)}`, a: [] });
  // Short sentences share a page when they show the same arrows.
  const pages = [];
  for (const x of items) { const p = pages[pages.length - 1]; if (p && JSON.stringify(p.a) === JSON.stringify(x.a) && plain(p.t + x.t).length < 135) p.t += ' ' + x.t; else pages.push({ ...x }); }
  S.show = { ply: k + 1, var: S.var, i: 0, steps: pages.map(p => ({ title: `Explaining ${esc(m.san)}`, text: p.t, ev: r.evals[k + 1], arrows: p.a, mark: m, markAs: r.judg[k] })) };
  update();
}
function showStep(d) {
  const h = S.show; h.i = Math.max(0, Math.min(h.steps.length - 1, h.i + d));
  if (h.off !== undefined) S.var.i = h.off + h.i + 1;
  update();
}
// Back to where Best or Explain was opened: a move of the game or of the own line.
function dropShow() { const h = S.show; if (!h) return; S.show = null; S.var = h.var || null; S.ply = h.var ? h.var.base : h.ply; }
function endShow() { if (S.show) { dropShow(); update(); } }
$('sPrev').onclick = () => showStep(-1);
$('sNextS').onclick = () => showStep(1);
$('sDone').onclick = endShow;

// ---------- the review screens: summary, then the board move by move ----------
S.view = 'normal';
const VIEW = { summary: 'rv rv-sum', walk: 'rv rv-walk' };
let guard = false; // one extra history entry, so that the phone's Back button goes back inside the review
function setView(v) {
  if (v !== 'normal' && !S.review && !S.reviewing) v = 'normal';
  if (v === 'walk' && !S.review) v = 'summary';
  S.view = v; dropShow();
  document.body.classList.remove('rv', 'rv-sum', 'rv-walk'); if (VIEW[v]) document.body.classList.add(...VIEW[v].split(' '));
  lockScroll();
  if (v !== 'normal') { scrollTo(0, 0); if (X.on || v === 'walk') showTab('analysis'); hold(); }
  fitWalk(); cg.redrawAll(); update(); renderSummary();
}
const lockScroll = () => document.documentElement.classList.toggle('rvlock', S.view === 'walk' ? phone.matches || low.matches : S.view === 'summary' && phone.matches);
for (const q of [phone, low]) q.addEventListener('change', lockScroll);
function rvBack() { if (S.show) return endShow(); if (S.retry) return $('aRetry').onclick(); if (S.view === 'walk' && inVar()) return lineBack();
  if (S.fromMine === S.view) { S.fromMine = null; setView('normal'); return mine.open(); } // opened from My games: go back there
  setView(S.view === 'walk' ? 'summary' : 'normal'); }
const hold = () => { if (!guard && (S.view !== 'normal' || !$('mine').hidden || !$('trainer').hidden)) try { history.pushState({ sfa: 1 }, ''); guard = true; } catch (e) {} };
addEventListener('popstate', () => { guard = false; if (!$('mine').hidden) mine.close(); else if (!$('trainer').hidden) showTrainer(false); else if (S.view !== 'normal') rvBack(); hold(); });
$('rvBack').onclick = rvBack;
$('rvBoard').onclick = () => { S.fromMine = null; setView('normal'); showTab('analysis'); };
$('rvGear').onclick = () => { S.fromMine = null; setView('normal'); showTab('settings'); showPanel(); };
function continueReview() { if (!S.review) return; if (!S.ply && !S.var) S.ply = 1; if (S.var) { S.ply = S.var.base; S.var = null; } S.retry = null; if (S.ply >= S.moves.length) S.ply = 1; setView('walk'); }

// Which colour is the user? Known when the chess.com name in the settings is one of the players.
function myColor() {
  const u = (S.set.cdcUser || '').trim().toLowerCase(), h = S.headers;
  return !u ? null : (h.White || '').toLowerCase() === u ? 'w' : (h.Black || '').toLowerCase() === u ? 'b' : null;
}
const winner = () => ({ '1-0': 'w', '0-1': 'b', '1/2-1/2': 'd' }[S.headers.Result] || null);
function summaryWords(r) {
  const me = myColor(), win = winner(), who = c => esc((S.headers[c === 'w' ? 'White' : 'Black'] || '').replace(/^\?$/, '') || sideOf(c));
  const head = win === 'd' ? 'A draw. See where it could have turned.' : !win ? "Let's go through the game." : me ? (win === me ? "You won! Let's go through it." : "You lost this one. Let's see why.") : `${who(win)} won. Let's go through it.`;
  // The move that changed the winning chances most.
  let top = -1, big = 0.1;
  r.judg.forEach((j, k) => { if (!ERR.has(j)) return; const d = Math.abs(winPercent(r.evals[k]) - winPercent(r.evals[k + 1])) / 100; if (d > big) { big = d; top = k; } });
  const m = S.moves[top];
  return [head, m ? `The biggest turn was <b>${m.before.split(' ')[5]}${m.color === 'w' ? '.' : '…'} ${esc(m.san)}</b>, a ${CI[r.judg[top]].label.toLowerCase()} by ${me ? (m.color === me ? 'you' : 'your opponent') : sideOf(m.color)}.` : 'No move was marked as a big mistake.'];
}
function renderSummary() {
  const box = $('sumv'); if (S.view !== 'summary') { box.innerHTML = ''; return; }
  const r = S.review, w = r ? summaryWords(r) : ['Reviewing your game', 'Stockfish is looking at every move.'], keep = box.scrollTop, win = winner();
  const cnt = (c, k) => r ? r.judg.filter((j, i) => j === k && S.moves[i].color === c).length : 0;
  const nm = c => esc((S.headers[c === 'w' ? 'White' : 'Black'] || '').replace(/^\?$/, '') || sideOf(c)), av = c => `<span class="av${win === c ? ' win' : ''}"><span class="cg-wrap"><piece class="${c === 'w' ? 'white' : 'black'} king"></piece></span></span>`;
  const acc = c => `<span class="ac${c === 'b' ? ' k' : ''}">${r && r.acc[c] != null ? r.acc[c].toFixed(1) : '–'}</span>`;
  box.innerHTML = `<div class="bub"><b class="t">${w[0]}</b>${w[1]}</div>
    ${S.reviewing ? `<div class="prog"><i id="svBar" style="width:${$('rbar').style.width}"></i></div><p class="note" id="svTxt" style="margin:0 0 10px">${$('rtxt').textContent}</p>` : ''}
    ${r ? '<div class="fig" id="svGraph" role="img" aria-label="Winning chances during the game. Tap to open a move."><svg></svg></div>' : ''}
    <div class="st${r ? '' : ' wait'}"><span></span><span class="nm">${nm('w')}</span><span></span><span class="nm">${nm('b')}</span>
      <span class="l">Players</span>${av('w')}<span></span>${av('b')}
      <span class="l">Accuracy</span>${acc('w')}<span></span>${acc('b')}<i class="sep"></i>
      ${CLASSES.map(k => { const n = c => { const v = cnt(c, k); return `<button data-k="${k}" data-c="${c}" style="color:${CI[k].color}" aria-label="${CI[k].label}, ${sideOf(c)}: ${v}"${v ? '' : ' disabled'}>${v}</button>`; }; return `<span class="l">${CI[k].label}</span>${n('w')}${badge(k)}${n('b')}`; }).join('')}
    </div>
    ${r && r.opening ? `<p class="note" style="margin:12px 0 4px;font-size:14px">Opening: ${esc(r.opening.name)}</p>` : ''}
    ${r && r.quick ? '<p class="note" style="margin:12px 0 4px;font-size:14px">This is the quick look from My games. <button class="lnk" id="svFull">Review it in full depth</button></p>' : ''}
    <div class="goon"><button id="svGo"${r ? '' : ' disabled'}>${r ? 'Continue review' : 'Reviewing…'}</button></div>`;
  box.scrollTop = keep;
  $('svGo').onclick = continueReview; if ($('svFull')) $('svFull').onclick = runReview;
  const fig = $('svGraph'); if (!fig) return;
  const draw = () => {
    const W = fig.clientWidth, H = fig.clientHeight, n = r.wins.length - 1; if (!W || n < 1) return;
    const x = i => i / n * W, y = v => H - 4 - v / 100 * (H - 8), lb = lastBook(r);
    fig.querySelector('svg').innerHTML = `<polygon points="0,${H} ${r.wins.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} ${W},${H}" fill="#f4f1ea"/><line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#8a8a8a" stroke-width="1"/>`
      + r.judg.map((j, i) => KEY.has(j) || i === lb ? `<circle cx="${x(i + 1).toFixed(1)}" cy="${y(r.wins[i + 1]).toFixed(1)}" r="4.6" fill="${CI[j].color}"/>` : '').join('');
  };
  if (window.sumRO) window.sumRO.disconnect();
  window.sumRO = new ResizeObserver(draw); window.sumRO.observe(fig);
  fig.onclick = e => { const b = fig.getBoundingClientRect(); S.var = null; S.ply = Math.max(1, Math.round((e.clientX - b.left) / b.width * (r.wins.length - 1))); setView('walk'); };
}
// Tapping a number opens the first such move of that player.
$('sumv').addEventListener('click', e => {
  const b = e.target.closest('button[data-k]'); if (!b || !S.review) return;
  const i = S.review.judg.findIndex((j, q) => j === b.dataset.k && S.moves[q].color === b.dataset.c); if (i < 0) return;
  S.var = null; S.ply = i + 1; setView('walk');
});

// ---------- retry: look for a better move than the one that was played ----------
function startRetry(k) { S.show = null; if (X.on) showTab('analysis'); hint = null; $('hint').hidden = true; S.retry = { k, state: 'ask' }; S.var = null; S.ply = k; showBoard(); update(); }
function endRetry() { S.retry = null; }
// Called on every update and with every new engine result while a try is being checked.
function checkRetry(done) {
  const q = S.retry; document.body.classList.toggle('retry', !!q && (!S.var || q.state === 'wrong'));
  if (!q) return;
  if (!S.var) { if (S.ply !== q.k) S.retry = null; else q.state = 'ask'; document.body.classList.toggle('retry', !!S.retry); return; }
  if (S.var.base !== q.k || S.var.i !== 1) { S.var.back = q.k + 1; S.retry = null; document.body.classList.remove('retry'); return; }
  const m = S.var.moves[0], r = S.review, c = m.color, me = e => c === 'w' ? winPercent(e) / 100 : 1 - winPercent(e) / 100;
  if (q.uci !== m.uci) { q.uci = m.uci; q.state = 'wait'; q.off = false; q.ev = null; }
  if (q.state !== 'wait') return;
  if (m.uci === r.best[q.k]) { q.state = 'best'; q.ev = r.evals[q.k]; return; }
  const term = terminalEval(new Chess(m.after)), l = S.live && S.live.fen === m.after && S.live.lines[0];
  if (term) q.ev = term;
  else if ((!S.engineOn && S.view === 'normal') || engineFailed) { q.state = 'wrong'; q.off = true; return; }
  else if (l && (done || S.live.depth >= 17)) q.ev = { ...(l.mate !== undefined ? { mate: l.mate } : { cp: l.cp }) };
  else return;
  // Same limit as the label Good: less than 5 points of winning chance below the best move, and better than the game move.
  const loss = me(r.evals[q.k]) - me(q.ev);
  q.state = loss < 0.05 && me(q.ev) > me(r.evals[q.k + 1]) ? 'fine' : 'wrong';
}
// badge in the top-right corner of the destination square
function placeBadge(m, j) {
  const sb = $('sqbadge'); sb.hidden = false;
  const f = m.to.charCodeAt(0) - 97, rk = +m.to[1] - 1, white = S.orient === 'white';
  const col = white ? f : 7 - f, row = white ? 7 - rk : rk;
  sb.style.left = `min(calc(${(col + 1) * 12.5}% - 16px), calc(100% - 23px))`; sb.style.top = `calc(${row * 12.5}% - 6px)`;
  sb.style.background = CI[j].color; sb.innerHTML = CI[j].glyph; sb.title = CI[j].label;
}

function sanLine(fen, pv, max = 12) {
  const c = new Chess(fen), out = [];
  for (const u of pv.slice(0, max)) {
    let r; try { r = c.move(uciToMove(u)); } catch (e) { break; }
    out.push({ san: r.san, color: r.color, num: +r.before.split(' ')[5], uci: u });
  }
  return out;
}
function sanHtml(moves, attrs) {
  return moves.map((m, k) => (m.color === 'w' ? `<span class="num">${m.num}.</span>` : k === 0 ? `<span class="num">${m.num}…</span>` : '') +
    `<button ${attrs(k)}>${esc(m.san)}</button>`).join('');
}

function renderMoves() {
  const box = $('moves'), r = S.review, mv = S.moves;
  if (!mv.length) { box.innerHTML = `<p class="empty result">No moves yet. Play on the board, or load a game.</p>`; return; }
  const startBlack = mv[0].color === 'b', firstNum = +mv[0].before.split(' ')[5];
  let html = '', i = 0, num = firstNum;
  const cell = k => {
    if (k >= mv.length) return '<span></span>';
    const g = r ? badge(r.judg[k]) : '';
    const ev = r ? `<span class="x">${fmtEval(r.evals[k + 1])}</span>` : '';
    return `<button data-ply="${k + 1}" class="${!inVar() && S.ply === k + 1 ? 'cur' : ''}"><span>${esc(mv[k].san)}${g}</span>${ev}</button>`;
  };
  if (startBlack) { html += `<span class="n">${num}.</span><button disabled>…</button>${cell(0)}`; i = 1; num++; }
  for (; i < mv.length; i += 2, num++) html += `<span class="n">${num}.</span>${cell(i)}${cell(i + 1)}`;
  const res = S.headers.Result;
  if (res && res !== '*') html += `<div class="result">${esc(res)}</div>`;
  box.innerHTML = html;
  const cur = box.querySelector('.cur');
  if (cur) { const t = cur.offsetTop - box.offsetTop; if (t < box.scrollTop || t > box.scrollTop + box.clientHeight - 40) box.scrollTop = t - box.clientHeight / 2; }
  else if (!S.var && S.ply === 0) box.scrollTop = 0;
}
$('moves').onclick = e => { const b = e.target.closest('button[data-ply]'); if (b) gotoPly(+b.dataset.ply); };

function renderVar() {
  const v = S.var;
  $('varbar').hidden = !v || !!S.show;
  if (!v) return;
  const t = track(v);
  $('vartxt').innerHTML = `${S.moves.length ? 'Your line' : 'Moves'}: ` + sanLine(baseFen(v), v.moves.map(m => m.uci), 40).map((m, k) => (m.color === 'w' ? m.num + '. ' : k === 0 ? m.num + '… ' : '')
    + `<button data-v="${k + 1}"${k === v.i - 1 ? ' class="cur"' : ''}>${esc(m.san)}${t ? badge(t.judg[v.base + k]) : ''}</button>`).join(' ');
}

function nameOf(c) {
  const h = S.headers, n = h[c === 'w' ? 'White' : 'Black'], e = h[c === 'w' ? 'WhiteElo' : 'BlackElo'];
  const nm = n && n !== '?' ? n : c === 'w' ? 'White' : 'Black';
  return e && e !== '?' ? `${nm} (${e})` : nm;
}
// Time left for a player at the position shown.
function clockAt(c) {
  const t = S.clocks || []; if (!t.some(x => x != null)) return '';
  let v = null;
  for (let k = Math.min(S.ply, t.length) - 1; k >= 0 && v == null; k--) if (S.moves[k].color === c) v = t[k];
  if (v == null) { const x = /^(?:\d+\/)?(\d+)/.exec(S.headers.TimeControl || ''); if (!x) return ''; v = +x[1]; }
  const h = Math.floor(v / 3600), m = Math.floor(v / 60) % 60, s = String(v % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
// Pieces a player has taken, and the lead in points.
const playedList = () => S.var ? [...S.moves.slice(0, S.var.base), ...S.var.moves.slice(0, S.var.i)] : S.moves.slice(0, S.ply);
function captured(c) {
  const him = c === 'w' ? 'black' : 'white', took = playedList().filter(m => m.color === c && m.captured).map(m => m.captured), d = material(new Chess(curFen()).board(), c);
  const names = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen' };
  const out = Object.keys(names).flatMap(t => took.filter(x => x === t).map(() => `<span class="cg-wrap"><piece class="${him} ${names[t]}"></piece></span>`)).join('');
  return out + (d > 0 ? `<b>+${d}</b>` : '');
}
function renderPlayers() {
  const top = S.orient === 'white' ? 'b' : 'w', bot = top === 'w' ? 'b' : 'w', a = S.review && S.review.acc;
  for (const [id, c] of [['ptop', top], ['pbot', bot]]) {
    const el = $(id);
    el.querySelector('.pname').textContent = nameOf(c);
    el.querySelector('.dot').style.background = c === 'w' ? '#f4f1ea' : '#2b2b2b';
    el.querySelector('.acc').textContent = a && a[c] != null ? `${a[c].toFixed(1)}%` : ''; el.querySelector('.acc').title = 'Accuracy';
    el.querySelector('.clk').textContent = clockAt(c); el.querySelector('.clk').classList.toggle('on', curFen().split(' ')[1] === c);
    el.querySelector('.cap').innerHTML = captured(c);
  }
}

// ---------- explain: every move and position in words ----------
var X = { on: false, tok: 0, arrows: [], info: new Map(), pass: new Map(), cls: new Map() }; // var: read by code that runs earlier
const xDepth = () => +(S.set.xdepth || 16);
const xLimit = () => ({ 12: 1200, 16: 3500, 20: 12000 }[xDepth()] || 3500); // milliseconds per search
function terminalInfo(fen) {
  const c = new Chess(fen), t = c.isCheckmate() ? { mateIn0: c.turn() === 'w' ? -1 : 1 } : c.isStalemate() || c.isInsufficientMaterial() ? { cp: 0, draw: true } : null;
  return t && { fen, term: true, ev: t, lines: [] };
}
async function xInfo(fen, tok) {
  const key = xDepth() + fen, t = X.info.get(key) || terminalInfo(fen);
  if (t) return t;
  const j = await engine.analyze({ fen, turn: fen.split(' ')[1], depth: xDepth(), multipv: 3, limit: xLimit() });
  if (tok !== X.tok || j.cancelled || !j.lines[0]) return null;
  const lines = j.lines.filter(Boolean), v = { fen, lines, ev: lines[0], depth: j.depth };
  if (X.info.size > 400) X.info.clear();
  X.info.set(key, v);
  return v;
}
// What the side NOT to move would do if it were its turn: its threat.
async function xThreat(info, tok) {
  if (info.term || new Chess(info.fen).inCheck()) return null;
  const key = xDepth() + info.fen;
  if (!X.pass.has(key)) {
    const fen = passFen(info.fen), term = terminalInfo(fen);
    let v = null;
    if (!term) {
      const j = await engine.analyze({ fen, turn: fen.split(' ')[1], depth: Math.max(10, xDepth() - 4), multipv: 1, limit: xLimit() / 2 });
      if (tok !== X.tok || j.cancelled) return undefined;
      if (j.lines[0]) v = toThreat(info, { fen, lines: [j.lines[0]], ev: j.lines[0] });
    }
    if (X.pass.size > 400) X.pass.clear();
    X.pass.set(key, v);
  }
  return X.pass.get(key);
}
// Stockfish refuses some set-up positions (nine pawns, for example). Then the app looks for a quick mate itself.
const uciM = m => m.from + m.to + (m.promotion || '');
async function quickMate(fen, alive) {
  const c = new Chess(fen), all = c.moves({ verbose: true }), one = all.filter(m => /#/.test(m.san));
  if (one.length) return { n: 1, moves: one, line: [one[0]] };
  const two = []; let t = Date.now();
  for (const m of all) {
    if (Date.now() - t > 40) { await new Promise(r => setTimeout(r)); if (!alive()) return null; t = Date.now(); }
    const d = new Chess(m.after), rs = d.moves({ verbose: true }); let line = null;
    if (!rs.length) continue;
    const ok = rs.every(r => { const x = new Chess(r.after).moves({ verbose: true }).find(y => /#/.test(y.san)); if (x) line = [m, r, x]; return !!x; });
    if (ok) two.push({ m, line, n: rs.length });
  }
  two.sort((a, b) => a.n - b.n); // fewest replies first: the easiest to follow
  if (two.length) return { n: 2, moves: two.map(x => x.m), line: two[0].line };
  // No mate for this side. Is it getting mated instead, whatever it plays?
  const lost = all.length && all.every(m => new Chess(m.after).moves().some(x => /#/.test(x)));
  return { n: 0, moves: [], lost };
}
async function noEngine(fen, bad, alive, put) {
  const side = fen.split(' ')[1] === 'w' ? 'White' : 'Black', why = `<h3>Stockfish cannot evaluate this position</h3><p>${esc(bad)} Stockfish only accepts positions that can happen in a real game.</p>`;
  const fix = '<p>If a piece was read wrongly, open <b>Set up a position</b> in the Explain tab and correct it.</p>';
  if (!mateKeep.has(fen)) {
    put(why + '<p class="empty">Looking for a quick mate without Stockfish…</p>'); await new Promise(r => setTimeout(r, 30));
    const q = await quickMate(fen, alive); if (!q || !alive()) return;
    mateKeep.set(fen, q);
  }
  const q = mateKeep.get(fen);
  if (!alive()) return;
  if (q.lost) { evNow = { mate: side === 'White' ? -1 : 1 }; renderEvalBar(); put(`<h2 class="xh"><span>${side} cannot stop mate</span></h2><p>Whatever ${side} plays, ${side === 'White' ? 'Black' : 'White'} mates on the next move. Play any reply on the board to see it.</p>${why}`); return; }
  if (!q.n) { put(`${why}<p>I also looked for a quick mate without Stockfish: ${side} has no forced mate in 1 or 2 moves.</p>${fix}`); return; }
  const first = uciM(q.moves[0]), num = new Chess(fen).moveNumber(), l = q.line;
  evNow = { mate: side === 'White' ? q.n : -q.n }; renderEvalBar();
  S.live = { fen, lines: [{ ...evNow, pv: l.map(uciM), multipv: 1, depth: 0 }], depth: 0, nps: 0 };
  X.arrows = [{ orig: first.slice(0, 2), dest: first.slice(2, 4), brush: 'green' }]; cg.setAutoShapes(shapes()); renderJudge();
  put(`<h2 class="xh">${badge('best', true)}<span>${side} has mate in ${q.n}</span></h2><p>${q.moves.length === 1 ? 'There is one move that forces it' : `${q.moves.length} moves force it`}. Tap one to play it:</p>
    <div class="row">${q.moves.map(m => `<button class="btn alt" data-mate="${uciM(m)}">${esc(m.san)}</button>`).join('')}</div>
    <p>For example: <b>${num}${side === 'White' ? '.' : '…'} ${l.map(m => esc(m.san)).join(' ')}</b>${q.n === 2 ? '. Every other reply also ends in mate on the next move' : ''}.</p>${why}<p>This mate was found by the app itself, by trying every move.</p>${fix}`);
}
document.addEventListener('click', e => { const b = e.target.closest('button[data-mate]'); if (b) playUcis([b.dataset.mate]); });
async function explainNow() {
  const tok = ++X.tok, fen = curFen(), m = curMove();
  X.arrows = []; S.live = null; cg.setAutoShapes(shapes());
  $('xNow').innerHTML = `<p class="empty">Stockfish is studying ${m ? esc(m.san) : 'the position'}…</p>`;
  $('xPos').innerHTML = ''; $('xBack').disabled = !m; $('xReply').disabled = true;
  const bad = engineProblem(fen);
  if (bad && !terminalInfo(fen)) { engine.stop(); return noEngine(fen, bad, () => tok === X.tok && X.on, h => { $('xNow').innerHTML = h; }); }
  const cur = await xInfo(fen, tok);
  if (!cur) { if (tok === X.tok) $('xNow').innerHTML = '<p class="empty">Stockfish gave no answer for this position. Please try again.</p>'; return; }
  if (tok !== X.tok) return;
  if (!cur.term) { S.live = { fen, lines: cur.lines, depth: cur.depth, nps: 0 }; $('xReply').disabled = false; }
  evNow = cur.ev; renderEvalBar();
  let ex = null;
  if (m && !engineProblem(m.before)) {
    const b = await xInfo(m.before, tok); if (tok !== X.tok) return;
    if (!b) { $('xNow').innerHTML = '<p class="empty">Stockfish gave no answer for this position. Please try again.</p>'; return; }
    const tb = await xThreat(b, tok); if (tb === undefined || tok !== X.tok) return;
    const ta = await xThreat(cur, tok); if (ta === undefined || tok !== X.tok) return;
    const list = playedList(), prev = list[list.length - 2];
    const B = await loadBook(); if (tok !== X.tok) return;
    ex = explainMove(b, m.uci, cur, tb, ta, { prev, book: S.startFen === START && list.length <= 24 && list.every(x => B.p[epd(x.after)] !== undefined), prevBad: prev && ['mistake', 'blunder', 'miss'].includes(X.cls.get(prev.before + prev.uci)) });
    X.cls.set(m.before + m.uci, ex.cls);
    X.arrows = ex.arrows; placeBadge(m, ex.cls);
  }
  const th = await xThreat(cur, tok); if (th === undefined || tok !== X.tok) return;
  cg.setAutoShapes(shapes());
  renderExplain(ex, cur, th, m);
}
const xLine = (w, id) => `<ol class="xl">${w.map((x, k) => `<li><button data-x="${id}" data-k="${k}">${x.num}${x.color === 'w' ? '.' : '…'} ${esc(x.san)}</button>${x.t ? `<span>${esc(x.t)}</span>` : ''}</li>`).join('')}</ol>`;
// Material, with "for now" when the side that is behind on the board is the one that is winning.
function xMat(cur) {
  const t = materialText(cur.fen), ev = cur.ev, w = ev.mate !== undefined ? ev.mate * 1000 : ev.cp || 0, d = material(new Chess(cur.fen).board(), 'w');
  return Math.abs(w) >= 110 && d && Math.sign(d) !== Math.sign(w) ? 'For now, ' + t : t;
}
function renderExplain(e, cur, th, m) {
  let h = '';
  if (e) {
    const side = e.color === 'w' ? 'White' : 'Black', a = Math.round(e.wb), z = Math.round(e.wa);
    h += `<h2 class="xh">${badge(e.cls, true)}<span>${e.num}${e.color === 'w' ? '.' : '…'} ${esc(e.san)}: ${CI[e.cls].label.toLowerCase()}</span></h2>
      <div class="xw"><span>${side}'s winning chance</span><b>${a <= z ? `${z}%` : `${a}% → ${z}%`}</b><i><u style="width:${z}%"></u></i></div>
      <h3>Why</h3>${e.why.map(t => `<p>${t}</p>`).join('')}`;
    if (e.better) h += `<h3>${e.bad ? 'What was better' : "Stockfish's first choice"}</h3><p><b>${esc(e.better.san)}</b> ${esc(e.better.t)}.${e.bad ? ` It keeps the winning chance at ${a}%.` : ''}</p>${xLine(e.better.line, 'b')}`;
    if (e.next && e.next.length) h += `<h3>${e.bad ? 'How it gets punished' : 'How play may continue'}</h3>${xLine(e.next, 'n')}`;
    h += `<p class="xr"><b>Remember:</b> ${esc(e.lesson)}</p>`;
  } else h += '<p class="note" style="margin:0 0 4px">Play any move on the board. You will get a full explanation of it here.</p>';
  $('xNow').innerHTML = h;
  let p = `<h2>${e ? 'The position now' : 'What matters here'}</h2><p>${esc(standing(cur))} ${esc(xMat(cur))}${cur.term ? '' : ` It is ${cur.fen.split(' ')[1] === 'w' ? 'White' : 'Black'}'s move.`}</p>`;
  const pts = cur.term ? [] : overview(cur, th);
  if (pts.length) p += `<ul class="xp">${pts.map(x => `<li class="${x.k}">${x.t}</li>`).join('')}</ul>`;
  if (!cur.term) {
    const me = cur.fen.split(' ')[1];
    p += `<details><summary>Show the best moves and their ideas</summary>${cur.lines.map((l, i) => { const w = walk(cur.fen, l.pv, 1)[0], t = phrase(ideas(cur.fen, l.pv[0], th).filter(x => x.w >= 30), 3); return `<p><button class="xm" data-x="c" data-k="${i}">${esc(w.san)}</button> (${Math.round(evFor({ ev: l }, me))}%) ${t ? esc(t) : 'improves the position quietly'}.</p>`; }).join('')}</details>`;
  }
  $('xPos').innerHTML = p;
  X.play = { b: e && e.better && e.better.line.map(x => x.uci), n: e && e.next && e.next.map(x => x.uci), c: cur.lines.map(l => l.pv[0]), m };
}
$('tab-explain').addEventListener('click', ev => {
  const b = ev.target.closest('button[data-x]'); if (!b) return;
  const k = +b.dataset.k, x = b.dataset.x, L = X.play;
  if (x === 'c') return playUcis([L.c[k]]);
  if (x === 'b') { if (S.var) { S.var.i--; if (S.var.i <= 0) { S.ply = S.var.base; S.var = null; } } else S.ply--; }
  playUcis(L[x].slice(0, k + 1));
});
$('xBack').onclick = () => go(-1);
$('xReply').onclick = () => { const l = S.live && S.live.lines[0]; if (l) playUcis([l.pv[0]]); };
$('xDepth').value = String(xDepth());
$('xDepth').onchange = e => { S.set.xdepth = +e.target.value; store.set('set', S.set); update(); };

// ---------- position editor ----------
const ED = { map: {}, tool: 'wP', turn: 'w' };
const PN = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const edPiece = t => t ? `<piece class="${PN[t[1].toLowerCase()]} ${t[0] === 'w' ? 'white' : 'black'}"></piece>` : '';
function edFromFen(fen) {
  const [b, t, c] = fen.split(' '); ED.map = {}; ED.turn = t;
  b.split('/').forEach((row, i) => { let f = 0; for (const ch of row) { if (/\d/.test(ch)) f += +ch; else { ED.map[String.fromCharCode(97 + f) + (8 - i)] = (ch === ch.toUpperCase() ? 'w' : 'b') + ch.toUpperCase(); f++; } } });
  for (const x of 'KQkq') $('ed' + x).checked = (c || '').includes(x);
}
function edFen() {
  let s = ''; const has = (q, t) => ED.map[q] === t;
  for (let r = 8; r > 0; r--) { let e = 0; for (const f of 'abcdefgh') { const t = ED.map[f + r]; if (!t) e++; else { if (e) s += e; e = 0; s += t[0] === 'w' ? t[1] : t[1].toLowerCase(); } } if (e) s += e; if (r > 1) s += '/'; }
  const ok = { K: has('e1', 'wK') && has('h1', 'wR'), Q: has('e1', 'wK') && has('a1', 'wR'), k: has('e8', 'bK') && has('h8', 'bR'), q: has('e8', 'bK') && has('a8', 'bR') };
  const c = [...'KQkq'].filter(x => { $('ed' + x).disabled = !ok[x]; return ok[x] && $('ed' + x).checked; }).join('') || '-';
  return `${s} ${ED.turn} ${c} - 0 1`;
}
function edCheck(fen) {
  const v = Object.values(ED.map);
  if (v.filter(x => x === 'wK').length !== 1 || v.filter(x => x === 'bK').length !== 1) return 'Each side needs exactly one king.';
  if (Object.entries(ED.map).some(([q, t]) => t[1] === 'P' && /[18]/.test(q[1]))) return 'A pawn cannot stand on the first or last rank.';
  try { new Chess(fen); if (new Chess(passFen(fen)).inCheck()) return `${ED.turn === 'w' ? 'Black' : 'White'} is in check, so it must be ${ED.turn === 'w' ? "Black's" : "White's"} move.`; if (new Chess(fen).isGameOver()) return 'The game is already over in this position.'; } catch (e) { return 'This position is not possible: ' + e.message; }
  return '';
}
function edDraw() {
  const seen = ED.pic; $('edSeen').hidden = !seen;
  const files = S.orient === 'white' ? 'abcdefgh' : 'hgfedcba', ranks = S.orient === 'white' ? '87654321' : '12345678';
  $('edBoard').innerHTML = [...ranks].map(r => [...files].map(f => `<button type="button" data-q="${f + r}" aria-label="${f + r}${ED.map[f + r] ? ' ' + (ED.map[f + r][0] === 'w' ? 'white ' : 'black ') + PN[ED.map[f + r][1].toLowerCase()] : ''}" class="${('abcdefgh'.indexOf(f) + +r) % 2 ? 'dk' : 'lt'}${seen && seen.unsure.has(f + r) ? ' un' : ''}">${edPiece(ED.map[f + r])}</button>`).join('')).join('');
  $('edTools').innerHTML = ['wP', 'wN', 'wB', 'wR', 'wQ', 'wK', '', 'bP', 'bN', 'bB', 'bR', 'bQ', 'bK'].map(t => `<button type="button" data-t="${t}" aria-pressed="${ED.tool === t}" aria-label="${t ? (t[0] === 'w' ? 'White ' : 'Black ') + PN[t[1].toLowerCase()] : 'Eraser'}">${t ? edPiece(t) : 'Erase'}</button>`).join('');
  $('edTurn').value = ED.turn;
  const fen = edFen(), err = edCheck(fen);
  const odd = err ? '' : engineProblem(fen); // possible to load, but Stockfish will refuse it
  $('edFen').value = fen; $('edErr').textContent = err || (odd ? `${odd} If a piece was read wrongly, correct it here. Otherwise the app can only look for a quick mate, because Stockfish refuses such positions.` : '');
  $('edErr').classList.toggle('warn', !!odd); $('edOk').disabled = !!err;
}
$('edBoard').onclick = e => { const b = e.target.closest('button'); if (!b) return; const q = b.dataset.q; if (ED.pic) ED.pic.unsure.delete(q); if (!ED.tool || ED.map[q] === ED.tool) delete ED.map[q]; else ED.map[q] = ED.tool; edDraw(); };
$('edTools').onclick = e => { const b = e.target.closest('button'); if (b) { ED.tool = b.dataset.t; edDraw(); } };
$('edTurn').onchange = e => { ED.turn = e.target.value; edDraw(); };
for (const x of 'KQkq') $('ed' + x).onchange = edDraw;
$('edClear').onclick = () => { ED.pic = null; ED.map = {}; edDraw(); };
$('edStart').onclick = () => { ED.pic = null; edFromFen(START); edDraw(); };
$('edFen').onchange = e => { const t = e.target.value.trim(); if (isFen(t)) { edFromFen(t); edDraw(); } else $('edErr').textContent = 'This is not a valid FEN.'; };
$('xEdit').onclick = () => { ED.pic = null; edFromFen(curFen()); edDraw(); $('edDlg').hidden = false; };
$('edCancel').onclick = () => { $('edDlg').hidden = true; };
$('edOk').onclick = () => { const f = edFen(); $('edDlg').hidden = true; if (loadFen(f)) { renderGames([]); showTab('explain'); } };

// ---------- position from a picture (read on this device, never uploaded) ----------
const PIC = { full: null, grey: null, model: null, box: null };
async function pieceModel() {
  if (!PIC.model) { const t = atob((await import('./pieces.js')).default), a = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) a[i] = t.charCodeAt(i); PIC.model = loadModel(a.buffer); }
  return PIC.model;
}
function scaled(src, w0, h0, max) {
  const k = Math.min(1, max / Math.max(w0, h0)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
  const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
const greyOf = c => toGrey(c.getContext('2d').getImageData(0, 0, c.width, c.height).data, c.width, c.height);
const breathe = () => new Promise(r => setTimeout(r, 40)); // lets the message appear before the work starts
async function openPicture(file) {
  if (!file) return;
  busy('Looking for the board…');
  try {
    const url = URL.createObjectURL(file), im = new Image(); im.src = url;
    try { await im.decode(); } catch (e) { toast('This file could not be opened as a picture'); return; } finally { URL.revokeObjectURL(url); }
    PIC.full = scaled(im, im.naturalWidth, im.naturalHeight, 2600); await breathe();
    PIC.grey = greyOf(PIC.full);
    const b = locate(PIC.grey, greyOf(scaled(PIC.full, PIC.full.width, PIC.full.height, 700)));
    if (b) await readPicture(b); else openCrop('No board was found by itself. Place the square exactly over the board.');
  } catch (e) { toast('The picture could not be read: ' + e.message); } finally { busy(''); }
}
async function readPicture(b) {
  busy('Reading the pieces…'); await breathe();
  const sq = readBoard(await pieceModel(), PIC.grey, b), r = interpret(PIC.grey, b, sq);
  PIC.box = b; ED.map = r.map; ED.pic = { unsure: new Set(r.unsure), turnSeen: !!r.turn };
  ED.pic.sure = r.labels;
  S.orient = r.flipped ? 'black' : 'white'; store.set('orient', S.orient); syncBoard(); renderPlayers(); renderEvalBar();
  ED.turn = r.turn || (r.flipped ? 'b' : 'w'); for (const x of 'KQkq') $('ed' + x).checked = true;
  if (/is in check, so/.test(edCheck(edFen()))) { ED.turn = ED.turn === 'w' ? 'b' : 'w'; ED.pic.turnSeen = true; }
  const c = $('edPic'); c.width = c.height = 480; c.getContext('2d').drawImage(PIC.full, b.x, b.y, b.size, b.size, 0, 0, 480, 480);
  $('picDlg').hidden = true; edDraw(); edSeenNote(); $('edDlg').hidden = false; busy('');
}
function edSeenNote() {
  const n = ED.pic.unsure.size, k = Object.keys(ED.map).length;
  $('edSeenTxt').textContent = `${k} pieces read. ${n ? `Check the ${n === 1 ? 'yellow square' : `${n} yellow squares`}; I am less sure there.` : 'Compare it with your picture.'} ${ED.pic.turnSeen ? `It looks like ${ED.turn === 'w' ? "White's" : "Black's"} move.` : 'The picture does not show whose move it is, so please choose.'}`;
}
$('edTurnBoard').onclick = () => { ED.map = flipMap(ED.map); ED.pic.unsure = new Set(Object.keys(flipMap(Object.fromEntries([...ED.pic.unsure].map(q => [q, 1]))))); S.orient = S.orient === 'white' ? 'black' : 'white'; store.set('orient', S.orient); syncBoard(); renderPlayers(); renderEvalBar(); edDraw(); };
$('edArea').onclick = () => { $('edDlg').hidden = true; openCrop('Place the square exactly over the board, edge to edge.'); };
function busy(t) { $('busy').hidden = !t; $('busy').textContent = t; }
// Placing the square by hand
const CR = { x: 0, y: 0, s: 0, k: 1 };
function openCrop(msg) {
  $('picMsg').textContent = msg; $('picDlg').hidden = false;
  const c = $('picView'), f = PIC.full, W = Math.min(innerWidth * 0.92 - 28, 620), H = innerHeight * 0.62; CR.k = Math.min(W / f.width, H / f.height);
  c.width = Math.round(f.width * CR.k); c.height = Math.round(f.height * CR.k); c.getContext('2d').drawImage(f, 0, 0, c.width, c.height);
  const b = PIC.box; CR.s = b ? b.size * CR.k : Math.min(c.width, c.height) * 0.9; CR.x = b ? b.x * CR.k : (c.width - CR.s) / 2; CR.y = b ? b.y * CR.k : (c.height - CR.s) / 2; drawCrop();
}
function drawCrop() {
  const c = $('picView'); CR.s = Math.max(60, Math.min(CR.s, c.width, c.height)); CR.x = Math.max(0, Math.min(CR.x, c.width - CR.s)); CR.y = Math.max(0, Math.min(CR.y, c.height - CR.s));
  Object.assign($('picBox').style, { left: CR.x + 'px', top: CR.y + 'px', width: CR.s + 'px', height: CR.s + 'px' });
}
$('picBox').onpointerdown = e => {
  e.preventDefault(); const h = e.target.dataset.h, o = { ...CR }, X = e.clientX, Y = e.clientY, el = $('picBox'); el.setPointerCapture(e.pointerId);
  el.onpointermove = m => {
    const dx = m.clientX - X, dy = m.clientY - Y;
    if (!h) { CR.x = o.x + dx; CR.y = o.y + dy; }
    else { const L = h[1] === 'l', T = h[0] === 't', d = ((L ? -dx : dx) + (T ? -dy : dy)) / 2, c = $('picView'), room = Math.min(L ? o.x + o.s : c.width - o.x, T ? o.y + o.s : c.height - o.y); CR.s = Math.max(60, Math.min(o.s + d, room)); CR.x = L ? o.x + o.s - CR.s : o.x; CR.y = T ? o.y + o.s - CR.s : o.y; }
    drawCrop();
  };
  el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; };
};
$('picBox').onkeydown = e => { const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); CR.x += d[0]; CR.y += d[1]; } else if (e.key === '+') CR.s++; else if (e.key === '-') CR.s--; drawCrop(); };
$('picCancel').onclick = () => { $('picDlg').hidden = true; };
$('picOk').onclick = () => readPicture({ x: CR.x / CR.k, y: CR.y / CR.k, size: CR.s / CR.k, score: 1 }).catch(e => { busy(''); toast('The picture could not be read: ' + e.message); });
for (const id of ['xPic', 'lPic']) $(id).onchange = e => { const f = e.target.files[0]; e.target.value = ''; openPicture(f); };
const picIn = l => [...(l || [])].map(i => i.getAsFile ? (i.kind === 'file' ? i.getAsFile() : null) : i).find(f => f && f.type.startsWith('image/'));
document.addEventListener('paste', e => { const f = picIn(e.clipboardData && e.clipboardData.items); if (f) { e.preventDefault(); openPicture(f); } });
document.addEventListener('dragover', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
document.addEventListener('drop', async e => {
  const all = e.dataTransfer && e.dataTransfer.files; if (!all || !all.length) return;
  e.preventDefault(); // otherwise the browser would leave the app and open the file
  const f = picIn(all); if (f) return openPicture(f);
  if (/\.(pgn|txt|fen)$/i.test(all[0].name)) loadText(await all[0].text()); else toast('Drop a picture of a position or a .pgn file');
});
// Android: "Share" a screenshot to the installed app. sw.js stores it and opens the page with ?shared=1.
const SHARED = /[?&]shared=1/.test(location.search);
async function openShared() {
  try { history.replaceState(null, '', './'); const c = await caches.open('sfa-share'), r = await c.match('picture'); if (r) { await c.delete('picture'); await openPicture(await r.blob()); } } catch (e) { toast('The shared picture could not be opened'); }
}

let evNow = null;
function renderEvalBar() {
  const bar = $('evalbar'), ev = evNow;
  bar.classList.toggle('flip', S.orient === 'black');
  const pct = ev ? 50 + 50 * winChances(ev) : 50;
  $('evalfill').style.height = pct + '%';
  const t = $('evaltxt'); t.textContent = ev ? fmtEval(ev).replace(/^\+/, '').replace(/\.(\d)\d$/, '.$1') : '';
  const whiteAhead = pct >= 50, atBottom = whiteAhead !== (S.orient === 'black');
  t.style.top = atBottom ? '' : '4px'; t.style.bottom = atBottom ? '4px' : '';
  t.style.color = whiteAhead ? '#1a1a1a' : '#f4f1ea';
}

function terminalEval(c) {
  if (c.isCheckmate()) return { mateIn0: c.turn() === 'w' ? -1 : 1 };
  if (c.isStalemate() || c.isInsufficientMaterial()) return { cp: 0, draw: true };
  return null;
}

let liveToken = 0, rafPending = false;
function analyzeCurrent() {
  const fen = curFen(), c = new Chess(fen), term = terminalEval(c);
  const rv = S.review && !inVar() ? S.review.evals[S.ply] : null;
  evNow = S.show ? S.show.steps[S.show.i].ev : term || rv || (lineLive() && (linePos(fen) || {}).ev) || null;
  renderEvalBar();
  if (S.show || (S.view !== 'normal' && !inVar())) { // everything shown here comes from the review
    liveToken++; X.tok++; S.live = null; if (!S.reviewing) engine.stop();
    $('ebig').textContent = fmtEval(evNow); $('emeta').textContent = S.review ? `From the review, depth ${S.review.depth}` : ''; $('lines').innerHTML = '';
    cg.setAutoShapes(shapes()); return;
  }
  if (X.on && (S.reviewing || engineFailed)) { X.tok++; X.arrows = []; $('xPos').innerHTML = ''; $('xNow').innerHTML = `<p class="empty">${engineFailed ? 'The engine could not start, so there is no explanation.' : 'Stockfish is busy with the game review. The explanation comes right after it.'}</p>`; }
  if (X.on && !S.reviewing && !engineFailed) { liveToken++; explainNow(); return; }
  if (lineLive() && (S.view !== 'normal' || lineNeed())) { // an own line: judge its moves first; the analysis board then goes on as usual
    const token = ++liveToken; S.live = null;
    $('ebig').textContent = evNow ? fmtEval(evNow) : '–'; $('emeta').textContent = 'Checking your line'; $('lines').innerHTML = ''; cg.setAutoShapes(shapes());
    checkLine().then(() => { if (token === liveToken && S.view === 'normal') analyzeCurrent(); });
    return;
  }
  if (term) {
    liveToken++; if (!S.reviewing) engine.stop(); S.live = null;
    $('ebig').textContent = fmtEval(term);
    $('emeta').textContent = c.isCheckmate() ? 'Checkmate' : c.isStalemate() ? 'Stalemate' : 'Draw: insufficient material';
    $('lines').innerHTML = ''; cg.setAutoShapes([]);
    return;
  }
  if ((!S.engineOn && S.view === 'normal') || S.reviewing || engineFailed) {
    liveToken++; S.live = null;
    $('ebig').textContent = rv ? fmtEval(rv) : '–';
    $('emeta').textContent = S.reviewing ? 'Engine busy with the game review' : !S.engineOn ? 'Engine off' + (rv ? ` · review eval, depth ${S.review.depth}` : '') : 'Engine unavailable';
    $('lines').innerHTML = ''; cg.setAutoShapes(shapes());
    return;
  }
  const token = ++liveToken;
  S.live = null;
  const bad = engineProblem(fen);
  if (bad) {
    engine.stop(); $('ebig').textContent = '–'; $('emeta').textContent = 'No evaluation'; cg.setAutoShapes(shapes());
    noEngine(fen, bad, () => token === liveToken && !X.on, h => { $('lines').innerHTML = h; $('ebig').textContent = evNow ? fmtEval(evNow) : '–'; });
    return;
  }
  $('emeta').textContent = 'Thinking…';
  engine.analyze({
    fen, turn: c.turn(), depth: S.set.depth >= 99 ? 245 : S.set.depth, multipv: S.set.lines,
    onInfo: j => { if (token !== liveToken) return; S.live = j; if (!rafPending) { rafPending = true; requestAnimationFrame(() => { rafPending = false; if (token === liveToken) renderLive(); }); } },
  }).then(j => { if (token !== liveToken || j.cancelled) return; if (j.error) { $('emeta').textContent = 'Stockfish gave no answer: ' + j.error; return; } S.live = j; renderLive(true); });
}
function renderLive(done) {
  const j = S.live;
  if (!j || !j.lines[0]) return;
  const lines = j.lines.filter(Boolean);
  evNow = lines[0]; renderEvalBar();
  const pill = document.querySelector('#coach [data-live]'); if (pill) pill.outerHTML = evPill(evNow, true);
  $('ebig').textContent = fmtEval(lines[0]);
  const kn = j.nps ? (j.nps >= 1e6 ? (j.nps / 1e6).toFixed(1) + ' MN/s' : Math.round(j.nps / 1e3) + ' kN/s') : '';
  $('emeta').textContent = `Depth ${j.depth}${done ? ' (done)' : ''} · ${kn}`;
  $('lines').innerHTML = lines.map((l, li) => {
    const ms = sanLine(j.fen, l.pv);
    const cls = l.mate !== undefined ? (l.mate > 0 ? 'w' : 'b') : l.cp > 30 ? 'w' : l.cp < -30 ? 'b' : '';
    return `<div class="pv"><span class="ev ${cls}">${fmtEval(l)}</span><span class="mv">${sanHtml(ms, k => `data-l="${li}" data-k="${k}"`)}</span></div>`;
  }).join('');
  cg.setAutoShapes(shapes());
  if (S.retry && S.retry.state === 'wait') { checkRetry(done); if (S.retry && S.retry.state !== 'wait') renderJudge(); }
}
$('lines').onclick = e => {
  const b = e.target.closest('button[data-l]'), j = S.live;
  if (!b || !j) return;
  const l = j.lines.filter(Boolean)[+b.dataset.l];
  if (l) playUcis(l.pv.slice(0, +b.dataset.k + 1));
};

// ---------- review ----------
let reviewToken = 0;
// Reviews are saved on this device (last 12 games), so reopening a game shows its review at once.
const gameKey = () => S.startFen + '|' + S.moves.map(m => m.uci).join(' ');
function saveReviewCache() {
  const all = store.get('reviews', {}), key = gameKey();
  delete all[key]; all[key] = S.review;
  const keys = Object.keys(all); while (keys.length > 12) delete all[keys.shift()];
  store.set('reviews', all);
}
function restoreReview() {
  const r = S.moves.length ? store.get('reviews', {})[gameKey()] : null;
  if (!r || !r.judg || r.judg.length !== S.moves.length) return false;
  S.review = r; update(); renderReview();
  return true;
}
// A piece sacrifice: after the move and the engine's best reply and follow-up (two plies), the mover is down at
// least 2 points of material (a piece for a pawn, the exchange, or more) compared with before the move.
// Checkmate delivered within those plies with less material also counts (e.g. a queen sacrifice before mate).
function isSacrifice(fenBefore, fenAfter, pv, color) {
  const m0 = material(new Chess(fenBefore).board(), color);
  const c = new Chess(fenAfter);
  for (const u of pv.slice(0, 2)) { try { c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch (e) { break; } }
  return material(c.board(), color) <= m0 - 2;
}
const evOf = x => x.mate !== undefined ? { mate: x.mate } : { cp: x.cp };
const EP = (e, c) => c === 'w' ? winPercent(e) / 100 : 1 - winPercent(e) / 100; // expected points, mover's view
// The label of one move, by the same rules for the game and for own lines.
// a, b: results for the positions before { ev, best, alt: second-best move } and after { ev, pv } the move.
function labelOf(m, a, b, prev, prevLabel, book) {
  const c = m.color, before = EP(a.ev, c), after = EP(b.ev, c), mate = /#$/.test(m.san);
  return classifyMove({
    before, after, alt: a.best !== m.uci ? after : a.alt ? EP(a.alt, c) : null,
    isBest: a.best === m.uci || mate, // any checkmate is a best move
    // the opening list also names lines that simply lose (Fool's Mate): those moves get their real label
    book: !!book && !mate && before - after < 0.3, forced: new Chess(m.before).moves().length === 1,
    sacrifice: isSacrifice(m.before, m.after, b.pv || [], c),
    recapture: !!(prev && prev.captured && prev.to === m.to),
    prevBad: ['mistake', 'blunder', 'miss'].includes(prevLabel),
  });
}
// Engines used for a review: one per processor core unless chosen in Settings.
const MAX_REVIEW = Math.min(32, CORES * 2);
const reviewEngines = () => Math.max(1, Math.min(S.set.rworkers || Math.min(CORES, 16), MAX_REVIEW));
// Review engines are kept for a few minutes after a review, so the next one starts at once.
let idlePool = [], idleTimer = 0;
const dropIdle = () => { clearTimeout(idleTimer); idlePool.forEach(e => e.terminate()); idlePool = []; };
const keepIdle = pool => { dropIdle(); idlePool = pool; idleTimer = setTimeout(dropIdle, 180000); };
function takePool(count) {
  clearTimeout(idleTimer);
  const pool = idlePool.splice(0, count); dropIdle();
  while (pool.length < count) {
    const e = new Engine(() => new Worker('engine/stockfish-19-lite-single.js'));
    e.setSticky('Hash', 16); pool.push(e);
  }
  return pool;
}
const warmUp = () => { if (!S.pool && !engineFailed && !mine.study.st.on && idlePool.length !== reviewEngines()) keepIdle(takePool(reviewEngines())); };
document.addEventListener('visibilitychange', () => { if (document.hidden) dropIdle(); });

// My games: the study of many games, the reasons of the mistakes, and the backup.
const mine = setupMine({
  $, esc, S, store, toast: t => toast(t), takePool, givePool: p => { if (p.length) keepIdle(p); }, reviewEngines, bookInfo, loadBook, labelOf, pack, splitGames: t => splitGames(t), tag: (g, k) => tag(g, k), CDC: 'https://api.chess.com/pub/player/', cdcJson: u => cdcJson(u),
  terminalEval, installed: () => installed(), askUser: f => askUser(f), busy: () => S.reviewing || engineFailed, openStored, train,
  opened: () => { if (!S.reviewing) { X.tok++; liveToken++; engine.stop(); } hold(); }, closed: () => update(),
  badge: due => { S.due = due; $('mineDue').textContent = due; $('mineDue').hidden = !due || !$('trainer').hidden; },
  // Settings from a backup: only known ones of the right kind, and only on a device where the app is still new.
  takeSettings(b) {
    const read = k => { try { return JSON.parse(b[k]); } catch (e) { return null; } }, from = read('sfa.set'), t = read('trainer'); let changed = false;
    if (from && !S.set.cdcUser) {
      const kinds = { depth: 'number', lines: 'number', hash: 'number', rdepth: 'number', studyN: 'number', studyKind: 'string', arrow: 'boolean', coords: 'boolean', rfast: 'boolean', nextAll: 'boolean', autoOpen: 'boolean', autoStudy: 'boolean' };
      for (const [k, v] of Object.entries(kinds)) if (typeof from[k] === v) S.set[k] = from[k];
      if (/^[A-Za-z0-9_-]{2,30}$/.test(from.cdcUser)) S.set.cdcUser = from.cdcUser;
      store.set('set', S.set); if (['dark', 'light', 'auto'].includes(b['sfa-look'])) saveLook(b['sfa-look']); changed = true;
    }
    if (t && typeof t === 'object') try { // training results: keep the better one of both
      const here = JSON.parse(localStorage.getItem('trainer') || '{}');
      for (const k of ['lines', 'puz', 'win', 'storm']) { here[k] = here[k] || {}; for (const [n, v] of Object.entries(t[k] || {})) if (typeof v === 'number' && /^[\w-]{1,40}$/.test(n)) here[k][n] = Math.max(here[k][n] || 0, v); }
      localStorage.setItem('trainer', JSON.stringify(here));
    } catch (e) {}
    return changed;
  },
});
$('bMine').onclick = () => mine.open();

const cancelReview = () => {
  reviewToken++; engine.stop();
  if (S.pool) { S.pool.forEach(e => e.terminate()); S.pool = null; } S.reviewing = false;
  if (S.review && S.review.partial) S.review = null; // unfinished
  $('rprog').hidden = true; $('bReview').disabled = false; update(); renderReview(); if (S.view !== 'normal' && !S.review) setView('normal');
  mine.tune();
};
async function runReview() {
  if (!S.moves.length) { toast('Load a game first'); return; }
  if (engineFailed) { toast('The engine is not available'); return; }
  if (S.reviewing) return;
  const bad = [S.startFen, ...S.moves.map(m => m.after)].map(engineProblem).find(Boolean);
  if (bad) { toast('Stockfish cannot review this game: ' + bad); return; }
  const token = ++reviewToken;
  try { await review(token); } catch (e) { if (token === reviewToken) { cancelReview(); toast('The review stopped: ' + e.message); } }
}
async function review(token) {
  const depth = +$('rDepth').value, fast = $('rMode').value === 'fast';
  S.set.rdepth = depth; S.set.rfast = fast; store.set('set', S.set);
  S.reviewing = true; S.review = null; liveToken++; engine.stop(); mine.tune(); // the study of many games waits and hands over its engines
  $('rprog').hidden = false; $('bReview').disabled = true; $('rbar').style.width = '0';
  $('rtxt').textContent = 'Starting the engines';
  S.show = null; S.retry = null; S.var = null; S.ply = 0; renderReview(); setView('summary');
  // Review in parallel: several single-threaded engines, each on a different position of the game.
  // This scales with the number of cores and needs no special browser mode.
  const workers = reviewEngines(), pool = takePool(workers);
  S.pool = pool;
  const fens = [S.startFen, ...S.moves.map(m => m.after)], n = S.moves.length;
  const evals = [], best = [], pvs = [], alts = [], deep = Math.min(depth + 6, 26);
  const { isBook, opening } = bookInfo(await loadBook());
  if (token !== reviewToken) return;
  // Work limit per search, so that one very complicated position cannot hold up the whole review.
  const cap = Math.round(1e6 * Math.max(0.3, 1.6 ** (depth - 14))), deepCap = fast ? Math.round(cap * 0.4) : cap;
  const ev = evOf;
  const uciOf = m => m.from + m.to + (m.promotion || '');
  // One search on engine eng; null if the review was cancelled.
  const search = async (eng, i, d, opt) => {
    for (let bad = 0; bad < 3;) {
      if (token !== reviewToken) return null;
      const j = await eng.analyze({ fen: fens[i], turn: fens[i].split(' ')[1], depth: d, nodes: cap, multipv: 1, ...opt });
      if (token !== reviewToken) return null;
      if (j.cancelled) continue;
      if (j.lines[0]) return j;
      bad++; // no answer: the engine has restarted itself, so ask again
    }
    throw new Error('Stockfish gave no answer for one position. Please try again.');
  };
  const evalPos = async (eng, i, d, opt) => {
    const term = terminalEval(new Chess(fens[i]));
    if (term) { evals[i] = term; best[i] = null; pvs[i] = []; return true; }
    const j = await search(eng, i, d, opt);
    if (!j) return false;
    evals[i] = ev(j.lines[0]); best[i] = j.bestmove || j.lines[0].pv[0]; pvs[i] = j.lines[0].pv;
    return true;
  };
  // Three kinds of work, handed out one by one so that no engine waits for the others:
  //   first:  every position at the chosen depth, in groups of 6 neighbours (known opening moves get a quick look);
  //   deeper: every position around a swing of 10% or more again at a deeper depth, so horizon effects of the
  //           first pass are not reported as mistakes;
  //   second: where the best move was played, how good was the second best? Needed only to recognise Great moves.
  // Search memory is cleared before each piece of work and every decision uses the same data in any order,
  // so the result does not depend on the number of engines.
  const first = [], deeper = [], second = [], quick = [], marked = new Set(), judged = new Set();
  for (let i = 0; i <= n; i += 6) first.push(Array.from({ length: Math.min(6, n + 1 - i) }, (_, q) => i + q));
  let nFirst = 0, nDeep = 0, nSecond = 0, allSecond = 0, running = 0, waiting = [];
  const swing = k => k >= 0 && k < n && quick[k] && quick[k + 1] && Math.abs(winChances(quick[k]) - winChances(quick[k + 1])) >= (isBook[k] ? 0.4 : 0.1);
  const final = k => { // position k will not be searched again
    const m = S.moves[k], prev = S.moves[k - 1];
    if (m && !isBook[k] && best[k] === uciOf(m) && !(prev && prev.captured && prev.to === m.to) && EP(evals[k], m.color) >= 0.15) { second.push(k); allSecond++; }
  };
  const firstDone = i => {
    quick[i] = evals[i]; nFirst++;
    for (const k of [i - 1, i]) if (swing(k)) for (const x of [k, k + 1]) if (!marked.has(x)) { marked.add(x); deeper.push(x); }
    for (const x of [i - 1, i, i + 1]) // both neighbours known and no swing: this position is settled
      if (quick[x] && !judged.has(x) && (x === 0 || quick[x - 1]) && (x === n || quick[x + 1])) { judged.add(x); if (!marked.has(x)) final(x); }
  };
  const secondBest = async (eng, k) => {
    const moves = new Chess(fens[k]).moves({ verbose: true }).map(uciOf).filter(u => u !== best[k]), c = S.moves[k].color;
    if (!moves.length) return true;
    // A quick look first, and a full search only if the gap could be big enough.
    let j = await search(eng, k, 8, { moves, clear: true });
    if (j && EP(evals[k], c) - EP(ev(j.lines[0]), c) >= 0.08) j = await search(eng, k, depth, { moves });
    if (!j) return false;
    alts[k] = ev(j.lines[0]);
    return true;
  };
  const build = partial => {
    const judg = [];
    S.moves.forEach((m, k) => {
      const prev = S.moves[k - 1];
      judg[k] = labelOf(m, { ev: evals[k], best: best[k], alt: alts[k] }, { ev: evals[k + 1], pv: pvs[k + 1] }, prev, judg[k - 1], isBook[k]);
    });
    const wins = evals.map(winPercent);
    const r = { evals: evals.slice(), best: best.slice(), pvs: pvs.map(v => (v || []).slice(0, 10)), judg, wins, depth, deep, fast, workers, opening, rechecked: marked.size, acc: gameAccuracy(wins, S.moves[0].color) };
    if (partial) r.partial = true;
    return r;
  };
  // As soon as every position has had its first look, show the review; then keep correcting it.
  let shown = '', lastShow = 0;
  const show = () => {
    if (nFirst <= n || Date.now() - lastShow < 600) return;
    lastShow = Date.now();
    const r = build(true), key = r.judg.join() + r.acc.w + r.acc.b;
    if (key === shown) return;
    shown = key; S.review = r; update(); renderReview(); renderSummary();
  };
  const progress = () => {
    const f = nFirst <= n, x = f ? .3 * nFirst / (n + 1) : .3 + .7 * (nDeep + .12 * nSecond) / Math.max(1, marked.size + .12 * allSecond);
    $('rbar').style.width = x * 100 + '%';
    $('rtxt').textContent = (f ? `Position ${nFirst} of ${n + 1} · depth ${depth}` : nDeep < marked.size ? `Checking key positions deeper: ${nDeep} of ${marked.size}` : 'Looking for great moves')
      + ` · ${workers} engine${workers > 1 ? 's' : ''}`;
    if ($('svBar')) { $('svBar').style.width = $('rbar').style.width; $('svTxt').textContent = $('rtxt').textContent; }
  };
  const ended = () => !first.length && !deeper.length && !second.length && !running;
  let over; const allDone = new Promise(r => (over = r));
  await Promise.all(pool.map(async eng => {
    // An engine takes work only once it runs, so one that never starts (too little memory, for example) holds nothing up.
    if (!(await Promise.race([eng.started.then(() => true), eng.failed.then(() => false), allDone]))) return;
    while (token === reviewToken) {
      const part = first.shift(), i = part ? null : deeper.shift(), k = part || i !== undefined ? undefined : second.shift();
      if (!part && i === undefined && k === undefined) {
        if (ended()) { over(false); break; }
        await new Promise(r => waiting.push(r)); continue;
      }
      running++;
      if (part) for (let q = 0; q < part.length; q++) {
        if (!(await evalPos(eng, part[q], isBook[part[q]] ? Math.min(depth, 10) : depth, { clear: q === 0 }))) return;
        firstDone(part[q]); progress();
        const w = waiting; waiting = []; w.forEach(r => r());
      } else if (k === undefined) {
        if (!(await evalPos(eng, i, deep, { clear: true, nodes: deepCap }))) return;
        nDeep++; final(i);
      } else {
        if (!(await secondBest(eng, k))) return;
        nSecond++;
      }
      running--;
      const w = waiting; waiting = []; w.forEach(r => r());
      progress(); show();
    }
  }));
  if (token !== reviewToken) return; // cancelled, or another game was loaded: the engines were stopped there
  if (!ended()) throw new Error('the engines could not start. Reload the page, or choose fewer review engines in Settings.');
  S.pool = null; keepIdle(pool.filter(e => !e.dead));
  S.review = build(false);
  saveReviewCache();
  S.reviewing = false; mine.tune();
  mine.saveReview(S.pgn, S.headers, S.startFen, S.moves, S.review, myColor());
  $('rprog').hidden = true; $('bReview').disabled = false;
  update(); renderReview(); renderSummary();
  if (S.view !== 'summary') toast('Review finished');
}
$('bReview').onclick = runReview;
$('bCancel').onclick = cancelReview;

function renderReview() {
  const r = S.review, out = $('rout');
  if (S.reviewing && !r) { out.innerHTML = '<p class="empty">First results appear here in a moment.</p>'; return; }
  if (!r) { out.innerHTML = `<p class="empty">No review yet. Load a game, then tap Review game.</p>`; return; }
  const cnt = c => k => r.judg.filter((j, i) => j === k && S.moves[i].color === c).length;
  const W = cnt('w'), B = cnt('b');
  const moments = r.judg.map((j, i) => ({ j, i })).filter(x => KEY.has(x.j));
  out.innerHTML = `<div class="row" style="margin:12px 0"><button class="btn" id="rOpen">Open the review</button></div>${r.partial ? '<p class="note" style="margin:0 0 10px"><b>First results.</b> The key moments are being checked deeper now, so some labels and numbers can still change.</p>' : ''}
    <div class="sum">
      <div class="card"><b>${r.acc.w != null ? r.acc.w.toFixed(1) + '%' : '–'}</b><span>${esc(nameOf('w'))} accuracy</span></div>
      <div class="card"><b>${r.acc.b != null ? r.acc.b.toFixed(1) + '%' : '–'}</b><span>${esc(nameOf('b'))} accuracy</span></div>
    </div>
    <div class="fig" id="graph" role="img" aria-label="Evaluation graph"><svg></svg></div>
    <p class="note" style="margin-top:2px">White's winning chances move by move. Tap the graph to jump to a move.</p>
    ${r.opening ? `<p class="opening"><b>${esc(r.opening.eco)}</b> ${esc(r.opening.name)}</p>` : ''}
    <table class="cnt"><thead><tr><th></th><th>${esc(nameOf('w'))}</th><th>${esc(nameOf('b'))}</th></tr></thead><tbody>
      ${CLASSES.map(k => `<tr><td>${badge(k)} ${CI[k].label}</td><td>${W(k)}</td><td>${B(k)}</td></tr>`).join('')}
    </tbody></table>
    <h2 style="font-size:19px">Key moments</h2>
    <div class="km">${moments.length ? moments.map(({ j, i }) => {
      const m = S.moves[i], num = +m.before.split(' ')[5], bm = r.best[i] && sanLine(m.before, [r.best[i]], 1)[0];
      return `<button data-ply="${i + 1}">${badge(j)}<span><b style="color:${CI[j].color}">${CI[j].label}</b> ${num}${m.color === 'w' ? '.' : '…'} ${esc(m.san)} (${fmtEval(r.evals[i])} → ${fmtEval(r.evals[i + 1])})${bm && ERR.has(j) ? ` · best was <b>${esc(bm.san)}</b>` : ''}</span></button>`;
    }).join('') : '<p class="empty">No brilliant or great moves, and no inaccuracies, mistakes or blunders.</p>'}</div>
    <p class="note">Depth ${r.depth}; ${r.rechecked || 'the'} key positions re-checked at up to depth ${r.deep}${r.fast ? ' (fast mode)' : ''}. Move labels use chess.com's published thresholds on expected points lost (Excellent under 0.02, Good under 0.05, Inaccuracy under 0.10, Mistake under 0.20, Blunder above), measured with lichess's winning-chance curve, because chess.com does not publish its own rating-based curve; labels usually match chess.com but not always. Accuracy uses lichess's formula.</p>`;
  $('rOpen').onclick = () => setView('summary');
  out.querySelector('.km').onclick = e => { const b = e.target.closest('button[data-ply]'); if (b) { gotoPly(+b.dataset.ply); setView('walk'); } };
  const fig = $('graph'), svg = fig.querySelector('svg');
  const draw = () => {
    const Wd = fig.clientWidth, H = fig.clientHeight, n = r.wins.length - 1;
    if (!Wd || n < 1) return;
    const x = i => i / n * Wd, y = w => H - w / 100 * H;
    const pts = r.wins.map((w, i) => `${x(i).toFixed(1)},${y(w).toFixed(1)}`).join(' ');
    const dots = r.judg.map((j, i) => ['brilliant', 'great', 'mistake', 'miss', 'blunder'].includes(j) ? `<circle cx="${x(i + 1)}" cy="${y(r.wins[i + 1])}" r="4.5" fill="${CI[j].color}" stroke="#fff" stroke-width="1.2"/>` : '').join('');
    const cur = !S.var ? `<line x1="${x(S.ply)}" x2="${x(S.ply)}" y1="0" y2="${H}" stroke="#6fd39a" stroke-width="2"/>` : '';
    svg.innerHTML = `<polygon points="0,${H} ${pts} ${Wd},${H}" fill="#f4f1ea"/><line x1="0" x2="${Wd}" y1="${H / 2}" y2="${H / 2}" stroke="#888" stroke-dasharray="3 4"/>${cur}${dots}`;
  };
  if (window.graphRO) window.graphRO.disconnect();
  window.graphRO = new ResizeObserver(draw); window.graphRO.observe(fig);
  window.drawGraph = draw;
  fig.onclick = e => { const b = fig.getBoundingClientRect(); gotoPly(Math.round((e.clientX - b.left) / b.width * (r.wins.length - 1))); };
}
const _renderMoves = renderMoves;
// keep the graph's cursor in step with navigation
renderMoves = function () { _renderMoves(); if (S.review && window.drawGraph) window.drawGraph(); };

// ---------- loading ----------
function splitGames(text) { return text.replace(/\r/g, '').split(/\n(?=\s*\[Event\s)/).map(s => s.trim()).filter(Boolean); }
const tag = (g, k) => (g.match(new RegExp(`\\[${k}\\s+"([^"]*)"\\]`)) || [])[1];
function isFen(t) { return /^\s*([pnbrqkPNBRQK1-8]+\/){7}[pnbrqkPNBRQK1-8]+\s+[wb](\s|$)/.test(t); }

function resetGame(headers, startFen, moves) {
  reviewToken++; if (S.pool) { S.pool.forEach(e => e.terminate()); S.pool = null; } S.reviewing = false; $('rprog').hidden = true; $('bReview').disabled = false;
  S.headers = headers; S.startFen = startFen; S.moves = moves; S.ply = 0; S.var = null; S.review = null; S.live = null; S.retry = null; S.show = null; S.clocks = [];
  S.fromMine = null; S.pgn = '';
  if (S.view !== 'normal') setView('normal'); else update(); renderReview(); mine.tune();
}
function loadFen(fen) {
  const part = fen.trim().split(/\s+/).slice(0, 6); // the last fields are often left out
  fen = [...part, ...['w', '-', '-', '0', '1'].slice(part.length - 1)].join(' ');
  try {
    new Chess(fen);
    if (new Chess(passFen(fen)).inCheck()) { const w = fen.split(' ')[1] === 'w'; toast(`${w ? 'Black' : 'White'} is in check, so it must be ${w ? "Black's" : "White's"} move.`); return false; }
  } catch (e) { toast('Invalid FEN: ' + e.message); return false; }
  resetGame({}, fen, []);
  store.set('pgn', fen);
  return true;
}
function loadGame(pgn) {
  const c = new Chess();
  try { c.loadPgn(pgn, { strict: false }); } catch (e) { toast('Could not read the PGN: ' + e.message); return false; }
  const hist = c.history({ verbose: true }), headers = c.getHeaders();
  resetGame(headers, hist.length ? hist[0].before : c.fen(), hist.map(pack));
  store.set('pgn', pgn); S.pgn = pgn;
  // Clock times, if the PGN has them ([%clk 0:09:58]): clocks[k] = time left after move k.
  const said = new Map(c.getComments().map(x => [x.fen, x.comment]));
  S.clocks = S.moves.map(m => { const t = /%clk\s+(\d+):(\d+):(\d+)/.exec(said.get(m.after) || ''); return t ? +t[1] * 3600 + +t[2] * 60 + +t[3] : null; });
  renderPlayers();
  restoreReview();
  return true;
}
// A game from My games, with the review saved there. ply: open it at this move. back: the Back button returns to My games.
function openStored(rec, ply, back) {
  if (!loadGame(rec.pgn)) return;
  renderGames([]); showTab('analysis');
  const v = rec.rev;
  if (v.judg.length === S.moves.length && (!S.review || !v.quick)) S.review = { ...v, wins: v.evals.map(winPercent), workers: 0, rechecked: 0 };
  S.orient = rec.me === 'b' ? 'black' : 'white'; store.set('orient', S.orient);
  syncBoard(); renderPlayers(); renderEvalBar(); update(); renderReview();
  if (!S.review) return;
  if (ply) { gotoPly(ply); setView('walk'); } else setView('summary');
  if (back) S.fromMine = S.view;
}
function loadText(text) {
  const t = (text || '').trim();
  if (!t) { toast('Paste a PGN or FEN first'); return; }
  if (isFen(t)) { if (loadFen(t)) { renderGames([]); showTab('analysis'); toast('Position loaded'); } return; }
  const games = splitGames(t);
  renderGames(games.length > 1 ? games : []);
  if (loadGame(games[0])) {
    if (games.length > 1) toast(`${games.length} games found. Game 1 loaded; pick another below.`);
    else { showTab('analysis'); if (S.review) setView('summary'); else toast(`Loaded: ${S.moves.length} moves`); }
  }
}
function renderGames(games) {
  S.games = games;
  $('games').innerHTML = games.map((g, i) => `<button data-g="${i}">${i + 1}. ${esc(tag(g, 'White') || '?')} – ${esc(tag(g, 'Black') || '?')} <b>${esc(tag(g, 'Result') || '')}</b><small>${esc([tag(g, 'Event'), tag(g, 'Date')].filter(x => x && x !== '?').join(' · '))}</small></button>`).join('');
}
$('games').onclick = e => { const b = e.target.closest('button[data-g]'); if (b && loadGame(S.games[+b.dataset.g])) { showTab('analysis'); if (S.review) setView('summary'); else toast('Game loaded'); } };
$('bLoad').onclick = () => loadText($('pgnIn').value);
$('bSample').onclick = () => { $('pgnIn').value = SAMPLE; loadText(SAMPLE); };
$('bNew').onclick = () => { resetGame({}, START, []); store.set('pgn', ''); renderGames([]); showTab('analysis'); };
$('fileIn').onchange = async e => { const f = e.target.files[0]; if (!f) return; const t = await f.text(); $('pgnIn').value = t.length < 200000 ? t : ''; loadText(t); e.target.value = ''; };

// ---------- export ----------
function evalTag(ev) {
  if (!ev || ev.mateIn0 || ev.draw) return '';
  return ev.mate !== undefined ? `[%eval #${ev.mate}]` : `[%eval ${(ev.cp / 100).toFixed(2)}]`;
}
function pgnText(annotate) {
  const h = Object.assign({}, S.headers);
  if (S.startFen !== START) { h.SetUp = '1'; h.FEN = S.startFen; }
  if (!h.Result) h.Result = '*';
  if (annotate && S.review && S.review.opening) { h.ECO = S.review.opening.eco; h.Opening = S.review.opening.name; }
  if (annotate && S.review) h.Annotator = `Stockfish 19 Lite, depth ${S.review.depth}`;
  const head = Object.entries(h).map(([k, v]) => `[${k} "${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`).join('\n');
  const toks = [], r = annotate ? S.review : null;
  let afterComment = false;
  S.moves.forEach((m, i) => {
    const num = +m.before.split(' ')[5];
    if (m.color === 'w') toks.push(num + '.'); else if (i === 0 || afterComment) toks.push(num + '...');
    afterComment = false;
    toks.push(m.san);
    if (r) {
      const j = r.judg[i], nag = j && CI[j].nag;
      if (nag) toks.push(nag);
      let cm = evalTag(r.evals[i + 1]);
      if (j && j !== 'best' && j !== 'book') cm += ` ${CI[j].label}.`;
      if (ERR.has(j) && r.best[i]) { const b = sanLine(m.before, [r.best[i]], 1)[0]; if (b) cm += ` ${b.san} was best.`; }
      if (cm.trim()) { toks.push(`{ ${cm.trim()} }`); afterComment = true; }
    }
  });
  toks.push(h.Result);
  let lines = [], cur = '';
  for (const t of toks) { if ((cur + ' ' + t).length > 79 && cur) { lines.push(cur); cur = t; } else cur = cur ? cur + ' ' + t : t; }
  if (cur) lines.push(cur);
  return head + '\n\n' + lines.join('\n') + '\n';
}
async function copy(text, what) {
  try { await navigator.clipboard.writeText(text); toast(what + ' copied'); }
  catch (e) { $('pgnIn').value = text; $('pgnIn').select(); toast('Copy was blocked. The text is in the box above; copy it from there.'); }
}
$('bCopyFen').onclick = () => copy(curFen(), 'FEN');
$('bCopyPgn').onclick = () => copy(pgnText(false), 'PGN');
$('bCopyAnn').onclick = () => { if (S.reviewing) { toast('Wait until the review is finished'); return; } if (!S.review) { toast('Run a game review first'); return; } copy(pgnText(true), 'Annotated PGN'); };

// ---------- chess.com: fetch the newest finished game and review it ----------
// Uses chess.com's public Published-Data API (no sign-in): the list of monthly archives, then the newest month.
const CDC = 'https://api.chess.com/pub/player/';
async function cdcJson(url) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 40000); // a dead connection must not block the button for ever
  try { return await cdcGet(url, stop.signal); } catch (e) { throw e.name === 'AbortError' ? new TypeError('no answer') : e; } finally { clearTimeout(timer); }
}
async function cdcGet(url, signal) {
  const r = await fetch(url, { mode: 'cors', cache: 'no-store', signal });
  if (r.status === 404) { const e = new Error('notfound'); e.code = 404; throw e; }
  if (r.status === 429) throw new Error('chess.com is busy (too many requests). Try again in a minute.');
  if (!r.ok) throw new Error(`chess.com answered ${r.status}`);
  return r.json();
}
async function cdcLastGame(user) {
  const u = encodeURIComponent(user.trim().toLowerCase());
  const { archives = [] } = await cdcJson(`${CDC}${u}/games/archives`);
  // Newest month first; a new month can still be empty, so look back a few months.
  for (const url of archives.slice(-4).reverse()) {
    const { games = [] } = await cdcJson(url);
    const std = games.filter(g => g.rules === 'chess' && g.pgn);
    if (std.length) return std.reduce((a, b) => ((b.end_time || 0) > (a.end_time || 0) ? b : a));
  }
  return null;
}
let cdcBusy = false;
// The installed copy (GitHub Pages, Termux) runs under its own service worker; the claude.ai viewer does not allow one.
const installed = () => /^(localhost|127\.0\.0\.1)$/.test(location.hostname) || !!self.crossOriginIsolated || !!(navigator.serviceWorker && navigator.serviceWorker.controller);
// What the user is doing. If this changes while the app fetches the newest game by itself, that game must not push it aside.
const doing = () => [gameKey(), S.ply, !!S.var, S.view, S.reviewing, X.on, $('pgnIn').value, busyElsewhere()].join('|');
// auto: called when the app opens (no username prompt; a game already reviewed is shown, not reviewed again)
async function analyseLastCdc(auto) {
  if (cdcBusy) return;
  const user = S.set.cdcUser;
  if (!user) { if (!auto) askUser(); return; }
  cdcBusy = true; $('bCdc').disabled = true; warmUp();
  const btnText = $('bCdc').textContent; $('bCdc').textContent = 'Fetching from chess.com…';
  try {
    const g = await cdcLastGame(user);
    if (!g) { toast(`No finished standard games found for ${user} in the last months`); return; }
    if (auto && doing() !== atStart) { dropIdle(); $('cdcNote').textContent = `Your newest chess.com game is ${g.white.username} – ${g.black.username}. Tap the button above to open it.`; return; }
    if (!loadGame(g.pgn)) return;
    const me = user.trim().toLowerCase(), black = (g.black && g.black.username || '').toLowerCase() === me;
    S.orient = black ? 'black' : 'white'; store.set('orient', S.orient);
    syncBoard(); renderPlayers(); renderEvalBar();
    const when = g.end_time ? new Date(g.end_time * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
    $('cdcNote').textContent = `Loaded ${g.white.username} – ${g.black.username}${when ? ', ' + when : ''}.`;
    $('pgnIn').value = g.pgn;
    showTab('review');
    if (S.review) { setView('summary'); dropIdle(); $('cdcNote').textContent += ' Showing the saved review.'; }
    else runReview();
  } catch (e) {
    if (e.code === 404) { toast(`chess.com has no player named "${user}"`); askUser(); }
    else if (e instanceof TypeError) $('cdcNote').textContent = !installed()
      ? 'This page cannot contact chess.com from inside claude.ai. Use the installed version (GitHub Pages or Termux), or paste the game in the Load tab.'
      : 'Could not reach chess.com. Check the internet connection and try again.';
    else if (!auto) toast(e.message);
    else $('cdcNote').textContent = e.message;
  } finally { cdcBusy = false; $('bCdc').disabled = false; $('bCdc').textContent = btnText; }
}
let afterUser = null; // what to do with the name; normally: analyse the last game
function askUser(then) {
  afterUser = typeof then === 'function' ? then : null; $('userOk').textContent = afterUser ? 'Save' : 'Analyse';
  const d = $('userDlg'); $('userIn').value = S.set.cdcUser || ''; d.hidden = false;
  setTimeout(() => $('userIn').focus(), 50);
}
$('userForm').onsubmit = e => {
  e.preventDefault();
  const v = $('userIn').value.trim();
  if (!/^[A-Za-z0-9_-]{2,30}$/.test(v)) { toast('Enter a valid chess.com username'); return; }
  S.set.cdcUser = v; store.set('set', S.set); $('userDlg').hidden = true; renderCdcButton(); if (afterUser) afterUser(); else analyseLastCdc();
};
$('userCancel').onclick = () => { $('userDlg').hidden = true; };
$('bCdc').onclick = () => analyseLastCdc(false);
$('bCdcUser').onclick = () => askUser();
function renderCdcButton() {
  $('bCdc').textContent = S.set.cdcUser ? `Analyse ${S.set.cdcUser}'s last chess.com game` : 'Analyse my last chess.com game';
  $('bCdcUser').hidden = !S.set.cdcUser;
}
renderCdcButton();

// ---------- tabs, settings, toast ----------
function showTab(name) {
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', b.dataset.tab === name);
  for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== 'tab-' + name;
  const on = name === 'explain';
  if (on !== X.on) { X.on = on; X.tok++; X.arrows = []; update(); }
}
document.querySelector('.tabs').onclick = e => { const b = e.target.closest('button[data-tab]'); if (b) showTab(b.dataset.tab); };
let toastT;
function toast(t) { const el = $('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 2600); }

$('sDepth').value = String(S.set.depth); $('sLines').value = String(S.set.lines); $('sHash').value = String(S.set.hash);
$('sThreads').innerHTML = Array.from({ length: MAX_THREADS }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
$('sThreads').value = String(S.set.threads); $('sThreads').disabled = !MT;
$('threadNote').textContent = MT ? `This device reports ${CORES} processor cores. More threads search faster but drain the battery faster.`
  : 'Multi-core is off here: it works in the installed version (GitHub Pages or Termux), not inside claude.ai or from a file.';
$('sAuto').checked = S.set.autoOpen !== false;
const tellTrainer = () => { const w = $('trainer').contentWindow; if (w && $('trainer').src) { w.postMessage({ look: savedLook(), ...(trainGo || {}) }, '*'); trainGo = null; } };
$('trainer').addEventListener('load', tellTrainer);
$('sLook').value = savedLook();
$('sLook').onchange = e => { saveLook(e.target.value); applyLook(e.target.value); tellTrainer(); };
$('sArrow').checked = S.set.arrow; $('sCoords').checked = S.set.coords; $('rDepth').value = String(S.set.rdepth); $('rMode').value = S.set.rfast ? 'fast' : 'full';
const saveSet = () => store.set('set', S.set);
$('sRev').innerHTML = `<option value="0">Automatic (${Math.min(CORES, 16)})</option>` + Array.from({ length: MAX_REVIEW }, (_, i) => `<option>${i + 1}</option>`).join('');
$('sRev').value = String(Math.min(S.set.rworkers || 0, MAX_REVIEW));
$('revNote').textContent = `Engines that work on a game review at the same time. This device reports ${CORES} processor cores; more engines than cores rarely help.`;
$('sRev').onchange = e => { S.set.rworkers = +e.target.value; saveSet(); };
$('sDepth').onchange = e => { S.set.depth = +e.target.value; saveSet(); analyzeCurrent(); };
$('sLines').onchange = e => { S.set.lines = +e.target.value; saveSet(); analyzeCurrent(); };
$('sHash').onchange = e => { S.set.hash = +e.target.value; engine.setSticky('Hash', S.set.hash); saveSet(); analyzeCurrent(); };
$('sThreads').onchange = e => {
  S.set.threads = +e.target.value; saveSet(); engine.setSticky('Threads', S.set.threads);
  status(`Engine ready · ${S.set.threads} thread${S.set.threads > 1 ? 's' : ''}`, true); analyzeCurrent();
};
$('sNextMode').value = S.set.nextAll ? 'all' : 'key';
$('sNextMode').onchange = e => { S.set.nextAll = e.target.value === 'all'; saveSet(); };
$('sAuto').onchange = e => { S.set.autoOpen = e.target.checked; saveSet(); };
$('sArrow').onchange = e => { S.set.arrow = e.target.checked; saveSet(); cg.setAutoShapes(shapes()); };
$('sCoords').onchange = e => { S.set.coords = e.target.checked; saveSet(); cg.set({ coordinates: S.set.coords }); cg.redrawAll(); };

// ---------- trainer (its own page, shown inside the app) ----------
let trainGo = null, trainFromMine = false; // what the trainer should open first
function showTrainer(on) {
  const f = $('trainer');
  if (on && !f.src) f.src = 'trainer.html';
  f.hidden = !on; placeTrainer();
  if (on) { scrollTo(0, 0); document.querySelector('.top').style.cssText = 'position:relative;z-index:41'; if (!S.reviewing) { X.tok++; liveToken++; engine.stop(); } hold(); }
  document.body.style.overflow = on ? 'hidden' : '';
  const back = trainFromMine; if (!on) trainFromMine = false;
  $('trTxt').textContent = on ? (back ? 'Back to My games' : 'Back to analyzer') : 'Trainer'; $('mineDue').hidden = on || !S.due; $('bMine').hidden = on; $('bTrainer').setAttribute('aria-expanded', on);
  if (!on) { update(); if (back) mine.open(); }
}
// The first time it opens on your own mistakes when some are due today.
$('bTrainer').onclick = () => ($('trainer').hidden && !$('trainer').src && S.due ? train('') : showTrainer($('trainer').hidden));
// Opens the trainer on the mistakes from your games; cause: only this kind of mistake.
function train(cause, fromMine) {
  if (S.view !== 'normal') setView('normal');
  trainFromMine = !!fromMine; trainGo = { mistakes: cause || '' }; const ready = !!$('trainer').src; showTrainer(true); if (ready) tellTrainer();
}
function placeTrainer() { const h = document.querySelector('.top').offsetHeight + 'px', f = $('trainer'); f.style.top = h; f.style.setProperty('--tt', h); }
addEventListener('resize', () => { if (!$('trainer').hidden) placeTrainer(); });
addEventListener('message', e => {
  if (e.source !== $('trainer').contentWindow || !e.data) return;
  if (e.data.trainerCards) return mine.refresh();
  if (typeof e.data.trainerGame === 'string') { trainFromMine = false; showTrainer(false); mine.openGame(e.data.trainerGame, +e.data.ply || 0, false); return; }
  if (typeof e.data.trainerFen !== 'string' || !isFen(e.data.trainerFen)) return;
  trainFromMine = false; showTrainer(false); if (loadFen(e.data.trainerFen)) { renderGames([]); showTab('explain'); }
});

// ---------- start ----------
mine.refresh(); setTimeout(() => { if (!SHARED) mine.auto(); }, 12000);
const saved = store.get('pgn', null);
if (saved === '') resetGame({}, START, []);
else if (saved && isFen(saved)) loadFen(saved);
else if (!(saved && loadGame(saved))) loadGame(SAMPLE);
renderGames([]);
const atStart = doing();
// Open on the latest chess.com game: review it if it is new, or show its saved review.
if (SHARED) setTimeout(openShared, 0);
else if (S.set.cdcUser && S.set.autoOpen !== false && installed()) setTimeout(() => analyseLastCdc(true), 1200);
// Offline install (works when served over https or localhost; ignored where service workers are not allowed).
// Once the service worker controls the page it adds the headers for multi-core; reload once to pick them up.
try {
  if ('serviceWorker' in navigator && /^(https:|http:\/\/(localhost|127\.0\.0\.1))/.test(location.href)) {
    const reloadOnce = () => {
      if (self.crossOriginIsolated) return;
      try { if (sessionStorage.getItem('sfa.coiReload')) return; sessionStorage.setItem('sfa.coiReload', '1'); } catch (e) { return; }
      location.reload();
    };
    navigator.serviceWorker.register('sw.js?v=20').then(() => { if (navigator.serviceWorker.controller) reloadOnce(); }).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', reloadOnce);
  }
} catch (e) {}
window.__app = { mine, track, lineIdle: () => !lineJob, setView, play: u => playUcis([u]), S, engine, loadText, gotoPly, runReview, pgnText };
