// The app's memory of your games: every reviewed game, the reason of every mistake, and the training cards made from them.
// Stored in the browser (IndexedDB), so it stays on the device. The trainer page uses the same store.
import { Chess } from '../lib/chess.js';
import { winPercent, CLASSES } from './core.js';
import { explainMove, CAUSE } from './explain.js';

// ---------- storage ----------
const STORES = ['games', 'cards'];
let opening = null;
const memory = { games: new Map(), cards: new Map() }; // used when the browser allows no storage
export const db = { temporary: false };
function open() {
  return opening || (opening = new Promise(done => {
    const fail = () => { db.temporary = true; done(null); };
    try {
      const q = indexedDB.open('sfa', 1);
      q.onupgradeneeded = () => { for (const s of STORES) q.result.createObjectStore(s, { keyPath: 'id' }); };
      q.onsuccess = () => { const d = q.result; d.onversionchange = () => { d.close(); opening = null; }; done(d); };
      q.onerror = q.onblocked = fail;
    } catch (e) { fail(); }
  }));
}
// One transaction: work(store) makes the requests; resolves when everything is written.
async function run(store, mode, work) {
  const d = await open();
  return new Promise((done, no) => {
    const t = d.transaction(store, mode), q = work(t.objectStore(store));
    t.oncomplete = () => done(q && q.result); t.onerror = t.onabort = () => no(t.error || new Error('The browser could not save the data.'));
  });
}
export async function all(store) { return await open() ? run(store, 'readonly', s => s.getAll()) : [...memory[store].values()]; }
export async function get(store, id) { return await open() ? run(store, 'readonly', s => s.get(id)) : memory[store].get(id); }
// The cards of one game: their ids start with the id of the game.
async function cardsFor(game) {
  if (!(await open())) return [...memory.cards.values()].filter(c => c.g === game);
  return run('cards', 'readonly', s => s.getAll(IDBKeyRange.bound(game + ':', game + ':\uffff')));
}
export async function put(store, items) {
  if (!items.length) return;
  if (!(await open())) { for (const x of items) memory[store].set(x.id, x); return; }
  await run(store, 'readwrite', s => { for (const x of items) s.put(x); });
}
export async function remove(store, ids) {
  if (!ids.length) return;
  if (!(await open())) { for (const i of ids) memory[store].delete(i); return; }
  await run(store, 'readwrite', s => { for (const i of ids) s.delete(i); });
}

export async function clear() {
  if (!(await open())) { for (const s of STORES) memory[s].clear(); return; }
  for (const s of STORES) await run(s, 'readwrite', x => { x.clear(); });
}

// ---------- games ----------
const hash = s => { let a = 5381, b = 52711; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = (a * 33 ^ c) >>> 0; b = (b * 31 + c) >>> 0; } return a.toString(36) + b.toString(36); };
// The same game always gets the same id, whether it came from chess.com, a file or a paste.
export function gameId(headers, moves) {
  const link = /game\/(?:live|daily)\/([\w-]+)/.exec(headers.Link || '');
  return link ? 'c' + link[1] : 'g' + hash([headers.White, headers.Black, headers.UTCDate || headers.Date, headers.UTCTime || '', moves.map(m => m.uci).join('')].join('|'));
}
function timeOf(h) {
  const d = /^(\d{4})\.(\d\d)\.(\d\d)$/.exec(h.UTCDate || h.Date || ''), t = /^(\d\d):(\d\d):(\d\d)$/.exec(h.UTCTime || '');
  return d ? Date.UTC(+d[1], d[2] - 1, +d[3], t ? +t[1] : 12, t ? +t[2] : 0, t ? +t[3] : 0) : 0;
}
const chance = (ev, c) => { const w = winPercent(ev); return c === 'w' ? w : 100 - w; };
// Mistakes of one side with their reasons. Moves from a lost position do not count: there was little left to lose.
export function mistakesOf(rev, moves, startFen, me) {
  const out = [], info = i => ({ fen: i ? moves[i - 1].after : startFen, ev: rev.evals[i], lines: rev.pvs[i] && rev.pvs[i].length ? [{ pv: rev.pvs[i], ...rev.evals[i] }] : [] });
  moves.forEach((m, k) => {
    if (m.color !== me || !['mistake', 'blunder', 'miss'].includes(rev.judg[k]) || rev.best[k] === m.uci || !rev.pvs[k] || !rev.pvs[k].length) return;
    const w0 = chance(rev.evals[k], me), w1 = chance(rev.evals[k + 1], me);
    if (w0 < 20 || w0 - w1 < 10) return;
    const x = explainMove(info(k), m.uci, info(k + 1), null, null, { prev: moves[k - 1], cls: rev.judg[k] });
    out.push({ k, cause: x.cause, far: x.far ? 1 : 0, w0: Math.round(w0), w1: Math.round(w1), lab: rev.judg[k] });
  });
  return out;
}
export function makeRecord({ pgn, headers, startFen, moves, review, me }) {
  const res = headers.Result, won = res === (me === 'w' ? '1-0' : '0-1'), lost = res === (me === 'w' ? '0-1' : '1-0');
  const { evals, best, judg, acc, opening: op, depth, deep, quick } = review;
  const chances = evals.map(e => chance(e, me));
  return {
    id: gameId(headers, moves), t: timeOf(headers), pgn, me, w: headers.White || '?', b: headers.Black || '?', res: won ? 1 : lost ? 0 : res === '1/2-1/2' ? .5 : null,
    mine: moves.map((m, k) => m.color === me ? k : -1).filter(k => k >= 0).length, n: moves.length, start: startFen.split(' ')[1],
    top: Math.round(Math.max(...chances)), // best winning chance reached in the game
    end: Math.round(chances[chances.length - 1]), time: lost && /on time/i.test(headers.Termination || '') ? 1 : 0, // lost on the clock, and how good the position was then
    acc: acc[me], op: op ? op.name : '', mist: mistakesOf(review, moves, startFen, me),
    rev: { evals, best, pvs: review.pvs.map(p => (p || []).slice(0, 10)), judg, acc, opening: op || null, depth, deep, ...(quick ? { quick: true } : {}) },
  };
}

// ---------- cards: every mistake becomes a position to solve ----------
export const STEPS = [1, 3, 7, 21]; // days until a solved card comes back; after the last step it is learned
const DAY = 864e5;
export const today = (now = Date.now()) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); };
export const learned = c => c.box > STEPS.length;
export const isNew = c => !c.box && !c.due;
export const isDue = (c, now) => !learned(c) && c.due > 0 && c.due <= (now || Date.now());
// Quiet mistakes make good cards only when they cost a lot: otherwise several moves are about equally good.
const worthIt = m => !['quiet', 'king'].includes(m.cause) || m.w0 - m.w1 >= 20;
export function cardsOf(rec, moves, startFen) {
  const r = rec.rev;
  return rec.mist.filter(worthIt).map(x => {
    const m = moves[x.k], p = moves[x.k - 1];
    return { id: rec.id + ':' + x.k, g: rec.id, k: x.k, t: rec.t, vs: rec.me === 'w' ? rec.b : rec.w, fen: x.k ? moves[x.k - 1].after : startFen, uci: m.uci, san: m.san, lab: x.lab,
      cause: x.cause, far: x.far, w0: x.w0, w1: x.w1, b: { ev: r.evals[x.k], pv: r.pvs[x.k] }, a: { ev: r.evals[x.k + 1], pv: r.pvs[x.k + 1] || [] },
      p: p ? { to: p.to, captured: p.captured, san: p.san, color: p.color, from: p.from } : null, box: 0, due: 0, tries: 0, last: 0 };
  });
}
// Saves a reviewed game and brings its cards up to date. What you have already learned is kept.
export async function saveGame(rec, moves, startFen) {
  await put('games', [rec]);
  const old = await cardsFor(rec.id), known = new Map(old.map(c => [c.id, c])), fresh = cardsOf(rec, moves, startFen), ids = new Set(fresh.map(c => c.id));
  await put('cards', fresh.map(c => { const o = known.get(c.id); return o ? { ...c, box: o.box, due: o.due, tries: o.tries, last: o.last } : c; }));
  await remove('cards', old.filter(c => !ids.has(c.id) && !c.last).map(c => c.id)); // the deeper review found that it was no mistake
}
// right: solved at the first try of this round.
export function schedule(card, right, now = Date.now()) {
  const c = { ...card, tries: card.tries + 1, last: now };
  c.box = right ? card.box + 1 : 1;
  c.due = learned(c) ? 0 : today(now) + STEPS[c.box - 1] * DAY;
  return c;
}
export const NEW_PER_DAY = 10;
// Is a pawn storm running at the king of the side to move? At least two enemy pawns have crossed to rank 4 near the king,
// one of them is in contact (rank 5), the king is still at home, and there are enough pieces for an attack.
export function stormOn(fen) {
  const [board, turn] = fen.split(' '), me = turn === 'w', king = me ? 'K' : 'k', pawn = me ? 'p' : 'P', at = []; let n = 0, kf = -1, kr = -1;
  board.split('/').forEach((row, i) => { let f = 0; for (const ch of row) { if (ch >= '1' && ch <= '8') { f += +ch; continue; } if (ch === king) { kf = f; kr = i; } else if (ch === pawn) at.push([f, me ? i + 1 : 8 - i]); else if (!/[pk]/i.test(ch)) n++; f++; } });
  if (n < 6 || (me ? kr < 6 : kr > 1) || (kf > 2 && kf < 5)) return false;
  const near = at.filter(([f, r]) => (kf <= 2 ? f <= 3 : f >= 5) && Math.abs(f - kf) <= 2 && r >= 4);
  return near.length >= 2 && near.some(([, r]) => r >= 5);
}
// cause: '' for all cards, '~storm' for positions with a pawn storm, or the reason of the mistake
export const fits = (c, cause) => !cause || (cause === '~storm' ? stormOn(c.fen) : c.cause === cause);
// Today's cards: first the ones to repeat, then new ones, the most expensive mistakes first.
export function session(cards, cause, now = Date.now()) {
  const pick = cards.filter(c => fits(c, cause)), t0 = today(now);
  const startedToday = cards.filter(c => c.tries === 1 && c.last >= t0).length;
  const due = pick.filter(c => isDue(c, now)).sort((a, b) => a.due - b.due), fresh = pick.filter(isNew).sort((a, b) => (b.w0 - b.w1) - (a.w0 - a.w1) || b.t - a.t);
  return { due, fresh: fresh.slice(0, cause ? NEW_PER_DAY : Math.max(0, NEW_PER_DAY - startedToday)), waiting: fresh.length, learned: pick.filter(learned).length, later: pick.filter(c => c.due > now && !learned(c)).length, total: pick.length };
}

// ---------- what the games say together ----------
export const PHASES = [['Moves 1–10', 0, 10], ['Moves 11–20', 10, 20], ['Moves 21–30', 20, 30], ['Moves 31 and later', 30, 999]];
export function findings(games) {
  const m = games.flatMap(g => g.mist.map(x => ({ ...x, g }))), causes = {};
  for (const x of m) { const c = causes[x.cause] || (causes[x.cause] = { key: x.cause, n: 0, cost: 0, far: 0, items: [] }); c.n++; c.cost += x.w0 - x.w1; c.far += x.far; c.items.push(x); }
  const list = Object.values(causes).filter(c => CAUSE[c.key]).sort((a, b) => b.cost - a.cost);
  for (const c of list) c.items.sort((a, b) => b.g.t - a.g.t || a.k - b.k);
  // move numbers: k is a half-move index, counted from the first move of the game
  const full = (g, k) => Math.floor((k + (g.start === 'b' ? 1 : 0)) / 2);
  const phases = PHASES.map(([name, a, z]) => {
    let moves = 0, bad = 0;
    for (const g of games) { for (let k = 0; k < g.n; k++) if ((((g.start === 'b' ? 1 : 0) + k) % 2 ? 'b' : 'w') === g.me && full(g, k) >= a && full(g, k) < z) moves++; bad += g.mist.filter(x => full(g, x.k) >= a && full(g, x.k) < z).length; }
    return { name, moves, bad, rate: moves ? bad / moves * 100 : 0 };
  });
  const played = games.filter(g => g.res != null), accs = games.map(g => g.acc).filter(a => a != null);
  return {
    games: games.length, mistakes: m.length, cost: list.reduce((s, c) => s + c.cost, 0), causes: list, phases, far: m.filter(x => x.far).length,
    won: played.filter(g => g.res === 1).length, drawn: played.filter(g => g.res === .5).length, lost: played.filter(g => g.res === 0).length,
    slipped: played.filter(g => g.res < 1 && g.top >= 85).length, clock: played.filter(g => g.time).length, clockGood: played.filter(g => g.time && g.end >= 45).length, acc: accs.length ? accs.reduce((s, a) => s + a, 0) / accs.length : null,
  };
}

// ---------- backup ----------
const KEEP = ['sfa.set', 'sfa.orient', 'sfa-look', 'trainer'];
export async function makeBackup() {
  const settings = {};
  for (const k of KEEP) try { const v = localStorage.getItem(k); if (v != null) settings[k] = v; } catch (e) {}
  return JSON.stringify({ app: 'stockfish-game-analyzer', version: 1, made: new Date().toISOString(), games: await all('games'), cards: await all('cards'), settings });
}
const num = x => typeof x === 'number' && isFinite(x), str = (x, n = 200) => typeof x === 'string' && x.length <= n, int = (x, a, z) => Number.isInteger(x) && x >= a && x <= z;
const need = ok => { if (!ok) throw new Error('damaged'); };
const uciOk = u => typeof u === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(u), sqOk = q => typeof q === 'string' && /^[a-h][1-8]$/.test(q);
const cleanEv = e => { need(e && typeof e === 'object'); for (const k of ['mateIn0', 'mate', 'cp']) if (num(e[k])) return e.draw === true && k === 'cp' ? { cp: 0, draw: true } : { [k]: e[k] }; need(false); };
const cleanPv = p => { need(Array.isArray(p) && p.length < 60 && p.every(uciOk)); return p.slice(); };
const idOk = x => typeof x === 'string' && /^[cg][\w-]{1,60}$/.test(x);
const cleanAcc = a => (num(a) ? a : null);
// A backup file can be damaged or changed by somebody. So every game and every card is built again from checked parts only.
function cleanGame(g) {
  const r = g.rev, n = g.n;
  need(idOk(g.id) && str(g.pgn, 60000) && ['w', 'b'].includes(g.me) && ['w', 'b'].includes(g.start) && str(g.w) && str(g.b) && str(g.op) && num(g.t) && num(g.top) && num(g.end) && int(n, 1, 1200) && int(g.mine, 0, n) && [null, 0, .5, 1].includes(g.res));
  need(r && Array.isArray(r.evals) && r.evals.length === n + 1 && Array.isArray(r.best) && r.best.length <= n + 1 && Array.isArray(r.pvs) && r.pvs.length === n + 1 && Array.isArray(r.judg) && r.judg.length === n && r.judg.every(j => CLASSES.includes(j)) && r.acc && num(r.depth) && num(r.deep) && Array.isArray(g.mist));
  const op = r.opening && str(r.opening.name) && str(r.opening.eco, 8) ? { name: r.opening.name, eco: r.opening.eco } : null;
  return { id: g.id, t: g.t, pgn: g.pgn, me: g.me, w: g.w, b: g.b, res: g.res, mine: g.mine, n, start: g.start, top: g.top, end: g.end, time: g.time ? 1 : 0, acc: cleanAcc(g.acc), op: g.op,
    mist: g.mist.map(x => { need(x && int(x.k, 0, n - 1) && Object.hasOwn(CAUSE, x.cause) && num(x.w0) && num(x.w1) && CLASSES.includes(x.lab)); return { k: x.k, cause: x.cause, far: x.far ? 1 : 0, w0: x.w0, w1: x.w1, lab: x.lab }; }),
    rev: { evals: r.evals.map(cleanEv), best: r.best.map(u => (uciOk(u) ? u : null)), pvs: r.pvs.map(cleanPv), judg: r.judg.slice(), acc: { w: cleanAcc(r.acc.w), b: cleanAcc(r.acc.b) }, opening: op, depth: r.depth, deep: r.deep, ...(r.quick ? { quick: true } : {}) } };
}
function cleanCard(c) {
  need(idOk(c.g) && c.id === c.g + ':' + c.k && int(c.k, 0, 1200) && str(c.fen, 100) && uciOk(c.uci) && str(c.vs) && Object.hasOwn(CAUSE, c.cause) && CLASSES.includes(c.lab) && num(c.w0) && num(c.w1) && num(c.t) && int(c.box, 0, 9) && num(c.due) && int(c.tries, 0, 1e6) && num(c.last) && c.b && c.a);
  const m = new Chess(c.fen).move({ from: c.uci.slice(0, 2), to: c.uci.slice(2, 4), promotion: c.uci[4] }), pv = cleanPv(c.b.pv); need(pv.length); new Chess(c.fen).move({ from: pv[0].slice(0, 2), to: pv[0].slice(2, 4), promotion: pv[0][4] });
  const p = c.p && sqOk(c.p.to) && sqOk(c.p.from) && /^[\w+#=-]{2,10}$/.test(c.p.san) ? { to: c.p.to, from: c.p.from, san: c.p.san, color: c.p.color === 'w' ? 'w' : 'b', ...(/^[pnbrq]$/.test(c.p.captured) ? { captured: c.p.captured } : {}) } : null;
  return { id: c.id, g: c.g, k: c.k, t: c.t, vs: c.vs, fen: c.fen, uci: c.uci, san: m.san, lab: c.lab, cause: c.cause, far: c.far ? 1 : 0, w0: c.w0, w1: c.w1, b: { ev: cleanEv(c.b.ev), pv }, a: { ev: cleanEv(c.a.ev), pv: cleanPv(c.a.pv) }, p, box: c.box, due: c.due, tries: c.tries, last: c.last };
}
export function readBackup(text) {
  let d; try { d = JSON.parse(text); } catch (e) { throw new Error('This file is not a backup, or it is damaged.'); }
  if (!d || d.app !== 'stockfish-game-analyzer' || !Array.isArray(d.games) || !Array.isArray(d.cards)) throw new Error('This file is not a backup of this app.');
  if (d.version !== 1) throw new Error('This backup comes from a newer version of the app. Update the app first.');
  let skipped = 0; const sound = (list, clean) => list.flatMap(x => { try { return [clean(x)]; } catch (e) { skipped++; return []; } });
  const games = sound(d.games, cleanGame), cards = sound(d.cards, cleanCard), settings = {};
  for (const k of KEEP) if (d.settings && str(d.settings[k], 50000)) settings[k] = d.settings[k];
  return { made: str(d.made, 40) ? d.made : '', games, cards, settings, skipped };
}
// Adds a backup to what is here; nothing is thrown away. The deeper review and the later training result win.
export async function mergeBackup(b) {
  const here = new Map((await all('games')).map(g => [g.id, g])), cards = new Map((await all('cards')).map(c => [c.id, c]));
  const games = b.games.filter(g => { const h = here.get(g.id); return !h || (h.rev.quick && !g.rev.quick); }), more = b.cards.filter(c => { const h = cards.get(c.id); return !h || c.last > h.last; });
  await put('games', games); await put('cards', more);
  return { games: games.filter(g => !here.has(g.id)).length, cards: more.length };
}
