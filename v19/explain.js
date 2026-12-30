// Turns engine lines plus board facts into plain-language explanations. No DOM and no network.
// Every claim comes from a check on the board (attacks, legal exchanges, pins) or from Stockfish's own lines.
import { Chess } from '../lib/chess.js';
import { winPercent, classifyMove, material } from './core.js';

const V = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const N = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const SIDE = { w: 'White', b: 'Black' };
const opp = c => (c === 'w' ? 'b' : 'w');
const uciMove = u => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
const sqOf = (f, r) => String.fromCharCode(97 + f) + (r + 1);
const F = s => s.charCodeAt(0) - 97, R = s => +s[1] - 1;
export const andList = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + (a.some(x => / and |, /.test(x)) ? ', and ' : ' and ') + a[a.length - 1];
const pieces = (c, color) => c.board().flat().filter(p => p && (!color || p.color === color));
const at = p => `${N[p.type]} on ${p.square}`;

// The same position with the other side to move ("what if you could pass?").
export function passFen(fen) {
  const t = fen.split(' ');
  t[1] = opp(t[1]); t[3] = '-';
  return t.join(' ');
}
const turned = (fen, color) => fen.split(' ')[1] === color ? fen : passFen(fen);

// Material the side to move wins by capturing on sq, both sides always using their cheapest legal capture.
const memo = new Map(); // positions repeat a lot inside one explanation
function cached(key, f) {
  let v = memo.get(key);
  if (v === undefined) { if (memo.size > 5000) memo.clear(); v = f(); memo.set(key, v); }
  return v;
}
// Legal captures on sq by the side to move, cheapest piece first. Only pieces that attack sq are tried.
function capturesOn(fen, sq, all) {
  const c = new Chess(fen), t = c.turn(), p = c.get(sq), out = [];
  if (!p || p.color === t) return out;
  for (const from of c.attackers(sq, t).sort((a, b) => V[c.get(a).type] - V[c.get(b).type])) {
    const type = c.get(from).type, d = new Chess(fen);
    try { out.push(d.move({ from, to: sq, promotion: type === 'p' && /[18]/.test(sq) ? 'q' : undefined })); } catch (e) { continue; }
    if (!all) break;
  }
  return out;
}
export function exchange(fen, sq) {
  return cached('x' + sq + fen, () => {
    const m = capturesOn(fen, sq)[0];
    return m ? Math.max(0, V[m.captured] + (m.promotion ? V[m.promotion] - 1 : 0) - exchange(m.after, sq)) : 0;
  });
}
// Pieces of `color` that the other side could win right now.
function loose(fen, color) {
  const f = turned(fen, opp(color));
  return cached('l' + color + f, () => {
    const c = new Chess(f), out = [];
    for (const p of pieces(c, color)) if (p.type !== 'k' && c.attackers(p.square, opp(color)).length) {
      const g = exchange(f, p.square);
      if (g > 0) out.push({ ...p, gain: g });
    }
    return out.sort((a, b) => b.gain - a.gain);
  });
}
const takers = (fen, sq, color) => capturesOn(turned(fen, color), sq, true);

function ray(c, from, df, dr) {
  const out = []; let f = F(from) + df, r = R(from) + dr;
  while (f >= 0 && f < 8 && r >= 0 && r < 8) { const p = c.get(sqOf(f, r)); if (p) out.push({ ...p, square: sqOf(f, r) }); f += df; r += dr; }
  return out;
}
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]], ORTH = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const dirs = t => t === 'b' ? DIAG : t === 'r' ? ORTH : t === 'q' ? [...DIAG, ...ORTH] : [];
function lineTactic(c, sq, type, color) {
  for (const [df, dr] of dirs(type)) {
    const [a, b] = ray(c, sq, df, dr);
    if (!a || !b || a.color === color || b.color === color) continue;
    if (a.type !== 'k' && b.type === 'k') return { k: 'pin', a, b };
    if ((a.type === 'k' || a.type === 'q') && V[b.type] >= 3 && V[b.type] < V[a.type]) return { k: 'skewer', a, b };
    if (V[b.type] > V[a.type] && V[b.type] > V[type] && a.type !== 'p') return { k: 'pin', a, b };
  }
  return null;
}
const fileOf = (c, f, color) => { let n = 0; for (let r = 0; r < 8; r++) { const p = c.get(sqOf(f, r)); if (p && p.type === 'p' && (!color || p.color === color)) n++; } return n; };
function isPassed(c, sq, color) {
  const d = color === 'w' ? 1 : -1;
  for (let f = Math.max(0, F(sq) - 1); f <= Math.min(7, F(sq) + 1); f++)
    for (let r = R(sq) + d; r >= 0 && r < 8; r += d) { const p = c.get(sqOf(f, r)); if (p && p.type === 'p' && p.color !== color) return false; }
  return true;
}
const endgame = c => pieces(c).filter(p => 'nbrq'.includes(p.type)).reduce((s, p) => s + V[p.type], 0) <= 26;
const HOME = { w: { n: ['b1', 'g1'], b: ['c1', 'f1'] }, b: { n: ['b8', 'g8'], b: ['c8', 'f8'] } };

// What a move does, as verb phrases ("develops the knight"), most important first.
// threat: the opponent's threat in this position (from a pass search), or null.
// prev: the move before, used to recognise a recapture.
export function ideas(fen, uci, threat, prev) {
  const c0 = new Chess(fen), m = new Chess(fen).move(uciMove(uci)), c1 = new Chess(m.after), me = m.color, he = opp(me);
  const out = [], add = (w, k, t) => out.push({ w, k, t });
  if (c1.isCheckmate()) return [{ w: 100, k: 'mate', t: 'is checkmate' }];
  const type = m.promotion || m.piece, risk = exchange(m.after, m.to), safe = risk <= 0;
  if (m.promotion) add(95, 'promo', `promotes the pawn to a ${N[m.promotion]}`);
  const before = loose(fen, me), own = loose(m.after, me);
  if (m.captured) {
    const net = V[m.captured] - risk, back = takers(m.after, m.to, he);
    const cap = `${N[m.captured]} on ${m.to}`;
    if (prev && prev.captured && prev.to === m.to && net >= 0) add(64, 'back', `takes back on ${m.to}`);
    else if (!back.length) add(m.captured === 'p' ? 62 : 92, 'win', `takes the ${cap} for free`);
    else if (net > 0 && risk > 0) add(m.captured === 'p' ? 60 : 88, 'win', net === 2 && m.captured === 'r' ? `wins a rook for a ${N[m.piece]}` : `takes the ${cap} and wins material even after the recapture`);
    else if (net > 0) add(m.captured === 'p' ? 60 : 90, 'win', `takes the ${cap} (taking back would cost ${SIDE[he]} more)`);
    else if (net === 0) add(66, 'trade', V[m.captured] === V[m.piece] ? m.piece === m.captured ? `trades ${N[m.piece]}s on ${m.to}` : `trades the ${N[m.piece]} for the ${cap}` : `trades pieces on ${m.to}`);
    else add(80, 'sac', `gives up the ${N[m.piece]} for the ${cap}`);
  } else if (!safe && risk >= 2 && !c0.inCheck()) add(80, 'sac', `offers the ${N[type]} on ${m.to}`);

  const flip = turned(m.after, me);
  const theirs = loose(m.after, he), theirs0 = loose(fen, he).map(p => p.square + p.type);
  const cAfter = new Chess(flip);
  const hit = pieces(c1, he).filter(p => c1.attackers(p.square, me).includes(m.to) &&
    (p.type === 'k' || V[p.type] > V[type] || theirs.some(x => x.square === p.square)));
  const big = hit.filter(p => p.type !== 'p');
  if (safe && big.length > 1) add(87, 'fork', `attacks the ${andList(big.slice(0, 3).map(at))} at the same time`);
  else {
    if (c1.inCheck()) add(56, 'check', 'gives check');
    const fresh = big.filter(p => p.type !== 'k' && !theirs0.includes(p.square + p.type));
    if (safe && fresh.length) add(70, 'attack', `attacks the ${at(fresh[0])}`);
    else if (safe && hit.some(p => p.type === 'p' && !theirs0.includes(p.square + 'p')) && !m.captured) add(38, 'attack', `attacks the ${at(hit.find(p => p.type === 'p'))}`);
  }
  // a line opened for another piece
  for (const t of theirs) if (V[t.type] >= 3 && !theirs0.includes(t.square + t.type) && !hit.some(h => h.square === t.square)) {
    const src = cAfter.attackers(t.square, me).find(s => s !== m.to && !c0.attackers(t.square, me).includes(s));
    if (src) { add(82, 'discover', `opens the line from the ${at({ ...c1.get(src), square: src })} to the ${at(t)}`); break; }
  }
  const lt = safe && lineTactic(c1, m.to, type, me);
  if (lt && !(lt.k === 'skewer' && big.length > 1)) { const same = out.findIndex(x => x.k === 'attack' && x.t.endsWith(lt.a.square)); if (same >= 0) out.splice(same, 1); }
  if (lt && !(lt.k === 'skewer' && big.length > 1)) add(lt.k === 'pin' ? 68 : 84, lt.k, lt.k === 'pin' ? `pins the ${at(lt.a)} to the ${N[lt.b.type]}` : `attacks the ${at(lt.a)} with the ${at(lt.b)} behind it`);

  // rescue and defence
  const wasLoose = before.find(p => p.square === m.from);
  if (wasLoose && safe && V[m.piece] >= 3 && !m.captured) add(74, 'rescue', `moves the ${N[m.piece]} out of danger`);
  const saved = before.filter(p => p.square !== m.from && V[p.type] >= 1 && !own.some(o => o.square === p.square));
  const s0 = saved[0], g0 = s0 && c1.attackers(s0.square, me).includes(m.to) && !c0.attackers(s0.square, me).includes(m.from);
  if (s0 && !m.captured && (g0 || !c1.inCheck())) {
    const s = s0, guards = c1.attackers(s.square, me).includes(m.to) && !c0.attackers(s.square, me).includes(m.from);
    add(V[s.type] > 1 ? 72 : 46, 'protect', guards ? `protects the ${at(s)}, which was under attack` : `takes the pressure off the ${at(s)}`);
  }
  // a valuable piece leaves a line where only one of its own pieces shielded it
  if (V[m.piece] >= 5 && V[m.piece] < 100 && !c0.inCheck()) for (const p of pieces(c0, he)) {
    const behind = sq => c => dirs(p.type).some(([a, b]) => { const [x, y] = ray(c, p.square, a, b); return x && y && x.color === me && y.square === sq; });
    if (V[p.type] <= V[m.piece] && behind(m.from)(c0) && !behind(m.to)(c1)) { add(57, 'offline', `takes the ${N[m.piece]} off the line of the ${at(p)}, so the piece between them is free to move`); break; }
  }
  if (c0.inCheck()) add(m.captured ? 50 : 63, 'escape', m.piece === 'k' ? 'gets the king out of check' : m.captured ? 'removes the piece that gave check' : 'blocks the check');
  if (threat && threat.mate && !c0.inCheck()) {
    let still = false;
    try { const t = new Chess(turned(m.after, he)); const x = t.move(uciMove(threat.uci)); still = x && t.isCheckmate(); } catch (e) {}
    if (!still) add(86, 'stop', `deals with the threat of ${threat.san}`);
  }
  // development and structure
  if (m.flags.includes('k') || m.flags.includes('q')) add(65, 'castle', 'castles, which puts the king in safety and brings the rook into play');
  const early = pieces(c0).length >= 24, eg = endgame(c0);
  if ('nb'.includes(m.piece) && HOME[me][m.piece].includes(m.from) && early && safe) add(44, 'develop', `develops the ${N[m.piece]}`);
  if (m.piece === 'p' && ['d4', 'e4', 'd5', 'e5'].includes(m.to) && early) add(43, 'centre', 'takes space in the centre');
  else if ('nb'.includes(m.piece) && early && safe) {
    const mid = ['d4', 'e4', 'd5', 'e5'].filter(s => c1.attackers(s, me).includes(m.to));
    if (mid.length > 1 || (mid.length && m.piece === 'n')) add(30, 'centre', `controls ${andList(mid)} in the centre`);
  }
  if (m.piece === 'p') {
    for (const p of pieces(c1, me)) if ('bqr'.includes(p.type)) {
      const free = c => dirs(p.type).filter(([a, b]) => { const f = F(p.square) + a, r = R(p.square) + b; return f >= 0 && f < 8 && r >= 0 && r < 8 && !c.get(sqOf(f, r)); }).length;
      if (free(c0) === 0 && free(c1) > 0) { add(36, 'open', `opens the way for the ${at(p)}`); break; }
    }
    if (isPassed(c1, m.to, me)) add(eg ? 58 : 40, 'passed', isPassed(c0, m.from, me) ? 'pushes the passed pawn' : 'creates a passed pawn');
  }
  if (m.piece === 'r' && F(m.from) !== F(m.to) && fileOf(c1, F(m.to), me) === 0) add(40, 'file', `puts the rook on the ${fileOf(c1, F(m.to)) === 0 ? '' : 'half-'}open ${m.to[0]}-file`);
  if (m.piece === 'r' && R(m.to) === (me === 'w' ? 6 : 1)) add(45, 'seventh', `puts the rook on the ${me === 'w' ? 'seventh' : 'second'} rank, close to the enemy pawns`);
  if (m.piece === 'n' && safe && (me === 'w' ? R(m.to) >= 3 : R(m.to) <= 4)) {
    const d = me === 'w' ? 1 : -1, chase = [-1, 1].some(x => { const f = F(m.to) + x; if (f < 0 || f > 7) return false; for (let r = R(m.to) + d; r >= 0 && r < 8; r += d) { const p = c1.get(sqOf(f, r)); if (p && p.type === 'p' && p.color === he) return true; } return false; });
    const held = [-1, 1].some(x => { const f = F(m.to) + x, r = R(m.to) - d; const p = f >= 0 && f < 8 && r >= 0 && r < 8 && c1.get(sqOf(f, r)); return p && p.type === 'p' && p.color === me; });
    if (!chase && held) add(48, 'outpost', `puts the knight on ${m.to}, where no pawn can chase it away`);
  }
  if (m.piece === 'k' && eg && !c0.inCheck()) { const cd = s => Math.max(Math.abs(F(s) - 3.5), Math.abs(R(s) - 3.5)); if (cd(m.to) < cd(m.from)) add(42, 'king', 'brings the king towards the centre, where it is a strong piece in the endgame'); }
  if (m.captured && V[m.captured] > 1 && V[m.captured] === V[m.piece] && material(c0.board(), me) >= 2) add(41, 'simplify', `makes the position simpler while ${SIDE[me]} is ahead in material`);
  return out.sort((a, b) => b.w - a.w);
}
export const phrase = (list, n = 3) => andList(list.slice(0, n).map(x => x.t));

// Material in words, for example "White has an extra knight".
export function materialText(fen) {
  const c = new Chess(fen), cnt = { w: {}, b: {} };
  for (const p of pieces(c)) cnt[p.color][p.type] = (cnt[p.color][p.type] || 0) + 1;
  const x = { w: [], b: [] };
  for (const t of ['q', 'r', 'b', 'n', 'p']) { const d = (cnt.w[t] || 0) - (cnt.b[t] || 0); if (d) x[d > 0 ? 'w' : 'b'].push(Math.abs(d) === 1 ? `a ${N[t]}` : `${['', '', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'][Math.abs(d)] || Math.abs(d)} ${N[t]}s`); }
  if (!x.w.length && !x.b.length) return 'Material is equal.';
  if (!x.b.length || !x.w.length) { const s = x.w.length ? 'w' : 'b'; return `${SIDE[s]} is ahead by ${andList(x[s])}.`; }
  const s = material(c.board(), 'w') >= 0 ? 'w' : 'b';
  return `${SIDE[s]} has ${andList(x[s])} against ${andList(x[opp(s)])}.`;
}

export const evFor = (info, color) => { // winning chance 0..100 for color
  const w = winPercent(info.ev); return color === 'w' ? w : 100 - w;
};
export function standing(info) {
  const e = info.ev;
  if (e.draw) return 'The game is a draw.';
  if (e.mateIn0) return `${e.mateIn0 > 0 ? 'White' : 'Black'} has won.`;
  if (e.mate !== undefined) return `${e.mate > 0 ? 'White' : 'Black'} can force checkmate in ${Math.abs(e.mate)}.`;
  const a = Math.abs(e.cp), s = e.cp > 0 ? 'White' : 'Black';
  return a < 40 ? 'The position is about equal.' : a < 110 ? `${s} is slightly better.` : a < 250 ? `${s} is clearly better.` : a < 600 ? `${s} is winning.` : `${s} is completely winning.`;
}

// Static features used for "what matters here" and for quiet differences between two lines.
function features(fen, color) {
  const c = new Chess(fen), me = pieces(c, color), he = opp(color);
  const undeveloped = me.filter(p => (p.type === 'n' || p.type === 'b') && HOME[color][p.type].includes(p.square));
  const pawns = me.filter(p => p.type === 'p'), files = pawns.map(p => F(p.square));
  const isolated = pawns.filter(p => !files.includes(F(p.square) - 1) && !files.includes(F(p.square) + 1));
  const doubled = [...new Set(files.filter((f, i) => files.indexOf(f) !== i))].map(f => String.fromCharCode(97 + f));
  const passed = pawns.filter(p => isPassed(c, p.square, color));
  const k = me.find(p => p.type === 'k').square, d = color === 'w' ? 1 : -1;
  let shield = 0, holes = [];
  for (let f = Math.max(0, F(k) - 1); f <= Math.min(7, F(k) + 1); f++) {
    if ([1, 2].some(x => { const r = R(k) + d * x; const p = r >= 0 && r < 8 && c.get(sqOf(f, r)); return p && p.type === 'p' && p.color === color; })) shield++;
    if (fileOf(c, f, color) === 0) holes.push(String.fromCharCode(97 + f));
  }
  const ring = []; for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) { const f = F(k) + a, r = R(k) + b; if (f >= 0 && f < 8 && r >= 0 && r < 8) ring.push(sqOf(f, r)); }
  const attackersNear = new Set(ring.flatMap(s => c.attackers(s, he))).size;
  let mob = 0; try { mob = new Chess(turned(fen, color)).moves().length; } catch (e) {}
  return { c, k, undeveloped, isolated, doubled, passed, shield, holes, attackersNear, mob, eg: endgame(c), heavy: pieces(c, he).some(p => p.type === 'q') };
}

// What matters in a position, for the side to move. threat: { san, uci, drop, mate, ideas } or null.
export function overview(info, threat) {
  const fen = info.fen, c = new Chess(fen), me = c.turn(), he = opp(me), pts = [];
  const mine = features(fen, me), his = features(fen, he), decided = info.ev.mate !== undefined || Math.abs(info.ev.cp) >= 600;
  if (c.inCheck()) pts.push({ k: 'warn', t: `${SIDE[me]} is in check and must answer it first.` });
  if (threat) pts.push({ k: 'warn', t: `${SIDE[he]} threatens <b>${threat.san}</b>${threat.san.endsWith('#') ? ', which is checkmate.' : (threat.mate ? ', with a forced checkmate.' : '.') + (threat.ideas.length ? ` That move ${phrase(threat.ideas, 2)}.` : '')}` });
  const lm = loose(fen, me).filter(p => V[p.type] >= 3 && (!threat || threat.uci.slice(2, 4) !== p.square)), lh = loose(fen, he).filter(p => V[p.type] >= 3);
  if (lm.length && !c.inCheck()) pts.push({ k: 'warn', t: `${SIDE[me]}'s ${andList(lm.slice(0, 2).map(at))} ${lm.length > 1 ? 'are' : 'is'} under attack and can be won.` });
  if (lh.length) pts.push({ k: 'good', t: `${SIDE[he]}'s ${andList(lh.slice(0, 2).map(at))} ${lh.length > 1 ? 'are' : 'is'} not safe. Look at the captures there.` });
  if (decided) return pts;
  for (const [f, s] of [[his, he], [mine, me]]) {
    if (!f.eg && f.heavy && f.attackersNear >= 3) pts.push({ k: 'plan', t: `${SIDE[s]}'s king on ${f.k} is under pressure: ${f.attackersNear} enemy pieces reach the squares around it.` });
    else if (!f.eg && f.heavy && f.shield <= 1 && f.holes.length) pts.push({ k: 'plan', t: `${SIDE[s]}'s king on ${f.k} has few pawns in front of it, and the ${f.holes.join('-, ').replace(/, (?=[a-h]$)/, ' and ')}-file${f.holes.length > 1 ? 's are' : ' is'} open towards it.` });
  }
  if (!mine.eg && pieces(c).length >= 22) {
    const a = mine.undeveloped.length, b = his.undeveloped.length;
    if (a > b && a > 0) pts.push({ k: 'plan', t: `${SIDE[me]} still has to develop the ${andList(mine.undeveloped.map(at))}.` });
    else if (b > a) pts.push({ k: 'plan', t: `${SIDE[me]} is ahead in development. Opening the position usually helps the side with more pieces out.` });
  }
  for (const [f, s] of [[mine, me], [his, he]]) {
    const far = f.passed.filter(p => (s === 'w' ? R(p.square) >= 4 : R(p.square) <= 3));
    if (far.length) pts.push({ k: 'plan', t: `${SIDE[s]} has a passed pawn on ${andList(far.map(p => p.square))}. ${s === me ? 'Pushing and supporting it is a plan.' : 'It must be blocked or watched.'}` });
  }
  if (pts.length < 4) {
    if (his.isolated.length) pts.push({ k: 'plan', t: `${SIDE[he]}'s pawn on ${his.isolated[0].square} has no neighbour pawn to protect it, so it is a target.` });
    if (mine.mob - his.mob >= 10) pts.push({ k: 'plan', t: `${SIDE[me]}'s pieces are more active (${mine.mob} possible moves against ${his.mob}).` });
    else if (his.mob - mine.mob >= 10) pts.push({ k: 'plan', t: `${SIDE[me]}'s pieces are cramped (${mine.mob} possible moves against ${his.mob}). Improve the least active piece.` });
  }
  return pts.slice(0, 6);
}

// Position after a line, stopping where the exchanges have settled.
function settle(fen, pv, max = 10) {
  const c = new Chess(fen); let good = fen, n = 0;
  for (const u of pv.slice(0, max)) {
    let m; try { m = c.move(uciMove(u)); } catch (e) { break; }
    n++;
    if (!m.captured && !m.promotion && !c.inCheck()) good = c.fen();
    if (c.isGameOver()) { good = c.fen(); break; }
  }
  return good;
}
const lostWords = d => d >= 8 ? 'a queen or the equivalent' : d >= 5 ? 'about a rook' : d >= 3 ? 'a piece' : d === 2 ? 'about two pawns' : 'a pawn';

// The first moves of a line, each with a short comment.
export function walk(fen, pv, n = 4, prev = null) {
  const c = new Chess(fen), out = []; let last = prev;
  for (const u of pv.slice(0, n)) {
    const f = c.fen(); let m; try { m = c.move(uciMove(u)); } catch (e) { break; }
    const id = ideas(f, u, null, last).filter(x => x.w >= 36); last = m;
    out.push({ uci: u, san: m.san, num: +f.split(' ')[5], color: m.color, t: phrase(id, 1) });
  }
  return out;
}

const LESSON = {
  mate: 'Before every move, look at all the checks the opponent will have.',
  enprise: 'Before you put a piece on a square, check what attacks that square, including bishops and rooks from far away.',
  guard: 'Before you move a piece, ask what it is protecting now.',
  line: 'Before you move a piece, look at what stands behind it. It may be blocking a line.',
  ignored: "After each opponent move, ask what it attacks before you follow your own plan.",
  fork: 'Look for squares where one enemy piece can attack two of yours, especially with check.',
  missed: 'Check every capture and every check before you choose a quiet move.',
  missedMate: 'When the enemy king is weak, follow every check to its end before anything else.',
  exchange: 'Count the captures on a square to the end before you start an exchange.',
  slow: 'When no tactic works, compare plans: king safety, active pieces, then pawns.',
  good: 'A strong move often does two jobs at once. Look for that kind of move first.',
  develop: 'In the opening, bring out a new piece with every move unless something concrete stops you.',
  castle: 'Castle early. A safe king lets you play freely everywhere else.',
  quiet: 'When nothing is under attack, improve your least active piece.',
  take: 'Always check what can be taken for free before you think about plans.',
  only: 'When one move is far better than the rest, there is a concrete reason. Find it before you move.'
};

// Why a move was a mistake, as one of these reasons. They are counted over many games, so each has its own habit to train.
export const CAUSE = {
  square:   { name: 'Put a piece where it can be taken', tip: 'Before you let go of a piece, check what attacks its new square. Look along the long lines too.', hint: 'Not every square is safe here. Check what the other side attacks before you choose.' },
  attacked: { name: 'Left an attacked piece standing', tip: 'After every move of the other side, ask first: what does it attack now?', hint: 'One of your pieces is in danger. Find it first.' },
  uncover:  { name: 'Moved away a protector or a blocker', tip: 'Before a piece leaves, ask what it protects and which line it closes.', hint: 'One of your pieces has a job here: it protects something or closes a line.' },
  trade:    { name: 'Lost in a capture or trade', tip: 'Count all captures on the square to the end before you take.', hint: 'Count the captures to the end before you take something.' },
  fork:     { name: 'Walked into a fork or pin', tip: 'Look for squares where one enemy piece can hit two of yours, most of all with check.', hint: 'The other side wants to attack two things at once. Do not allow it.' },
  mate:     { name: 'Allowed a checkmate', tip: 'Before every move, look at all the checks the other side will have.', hint: 'Your king is in danger. Look at the checks of the other side.' },
  missed:   { name: 'Missed a win of material', tip: 'Look at every capture and every check before you choose a quiet move.', hint: 'You can win something here. Look at captures and checks first.' },
  noMate:   { name: 'Missed a checkmate', tip: 'When the enemy king is weak, follow every check to its end.', hint: 'The enemy king is weak. Follow every check to its end.' },
  deep:     { name: 'Overlooked a longer combination', tip: 'When pieces touch each other, look two moves further: check, capture, threat.', hint: 'There is a combination in the position, a few moves long.' },
  king:     { name: 'Left the king unsafe', tip: 'Castle early, and keep the pawns in front of your king at home.', hint: 'Think about your king first. Is it safe where it stands?' },
  quiet:    { name: 'Weak plan, nothing lost at once', tip: 'When nothing is attacked, find your worst piece and give it a better square.', hint: 'No quick tactic here. Which of your pieces does nothing yet?' },
};
const far = r => 'bqr'.includes(r.piece) && Math.max(Math.abs(F(r.from) - F(r.to)), Math.abs(R(r.from) - R(r.to))) >= 4;

// Full explanation of a move. b, a: engine info before and after; tb: the opponent's threat before the move;
// ta: what the mover threatens afterwards. ctx: { book, prevBad }.
export function explainMove(b, uci, a, tb, ta, ctx = {}) {
  const legal = new Chess(b.fen).moves().length, m = new Chess(b.fen).move(uciMove(uci)), me = m.color, he = opp(me);
  const best = b.lines[0], bestUci = best && best.pv[0], isBest = bestUci === uci;
  const wb = evFor(b, me), wa0 = evFor(a, me), wa = isBest ? Math.max(wa0, wb - 1.9) : wa0, loss = Math.max(0, wb - wa);
  const alt = b.lines[1], altW = alt ? evFor({ ev: alt }, me) : null;
  const prev = ctx.prev, reply = a.lines[0] && a.lines[0].pv[0];
  const settled = settle(a.fen, a.lines[0] ? a.lines[0].pv : []), m0 = material(new Chess(b.fen).board(), me), mEnd = material(new Chess(settled).board(), me);
  const sac = (() => { const x = new Chess(a.fen); for (const u of (a.lines[0] ? a.lines[0].pv : []).slice(0, 2)) { try { x.move(uciMove(u)); } catch (e) { break; } } return material(x.board(), me) <= m0 - 2; })();
  const cls = m.san.endsWith('#') ? 'best' : ctx.cls || classifyMove({
    before: wb / 100, after: wa / 100, alt: altW == null ? null : altW / 100, isBest, book: !!ctx.book && loss < 30, forced: legal === 1,
    sacrifice: sac, recapture: !!(prev && prev.captured && prev.to === m.to), prevBad: !!ctx.prevBad });
  const bad = ['inaccuracy', 'mistake', 'miss', 'blunder'].includes(cls);
  const id = ideas(b.fen, uci, tb, ctx.prev), why = [], out = { cls, san: m.san, color: me, num: +b.fen.split(' ')[5], wb, wa, bad, isBest, why, arrows: [] };
  let lesson = 'good';
  const most = ctx.cls ? 2 : 3; // the review has less room than the Explain tab
  const does = phrase(id.filter(x => x.w >= 30), most);
  const mated = e => e.mate !== undefined && (me === 'w' ? e.mate < 0 : e.mate > 0), mating = e => e.mate !== undefined && !mated(e) && e.mate !== 0;

  if (bad) {
    const nice = id.filter(x => x.w >= 36 && !['sac', 'discover'].includes(x.k));
    if (nice.length) why.push(`${m.san} has a point: it ${phrase(nice, 2)}. But it has a problem.`);
    const ae = a.ev, be = b.ev;
    const r = reply && new Chess(a.fen).move(uciMove(reply)), rid = reply ? ideas(a.fen, reply, null, m).filter(x => x.w >= 50) : [];
    const bid = bestUci ? ideas(b.fen, bestUci, tb, ctx.prev) : [], big = bid.find(x => ['win', 'promo'].includes(x.k) && x.w >= 86);
    const own = r && r.to === m.to && m.captured ? V[m.captured] : 0; // what the move itself captured there: an even trade is no loss
    let found = false;
    if (mated(ae) && !mated(be)) {
      why.push(ae.mate === 1 || ae.mate === -1 ? `It allows checkmate on the next move: <b>${r.san}</b>.` : `It allows a forced checkmate in ${Math.abs(ae.mate)}, starting with <b>${r.san}</b>.`);
      if (tb && tb.uci === reply) { why.push(`${SIDE[he]} was already threatening this, and ${m.san} does nothing against it.`); lesson = 'ignored'; } else lesson = 'mate';
      found = true;
    } else if (r && r.captured && exchange(a.fen, r.to) > own) {
      const v = `${N[r.captured]} on ${r.to}`, x = `${N[r.piece]} on ${r.from}`;
      if (r.to === m.to) {
        const back = takers(r.after, r.to, me).length;
        why.push(`The ${v} can be taken by the ${x}. ${back ? `${SIDE[me]} can take back, but loses more than the capture gives.` : 'Nothing can take back.'}`); lesson = m.captured ? 'exchange' : 'enprise';
      } else {
        const pre = c0b(b.fen), wasDef = pre.attackers(r.to, me).includes(m.from), couldBefore = pre.attackers(r.to, he).includes(r.from), was = loose(b.fen, me).some(p => p.square === r.to);
        if (was && couldBefore) { why.push(`The ${v} was already under attack, and ${m.san} leaves it there. ${SIDE[he]} plays <b>${r.san}</b> and wins it.`); lesson = 'ignored'; }
        else if (!couldBefore && between(m.from, r.from, r.to)) { why.push(`The ${N[m.piece]} on ${m.from} was blocking the line between the ${x} and the ${v}. Once it moves, <b>${r.san}</b> wins material.`); lesson = 'line'; }
        else if (wasDef) { why.push(`The ${N[m.piece]} was protecting the ${v}. After it leaves, <b>${r.san}</b> wins material.`); lesson = 'guard'; }
        else { why.push(`It allows <b>${r.san}</b>, which ${phrase(rid, 2) || 'wins material'}.`); lesson = 'ignored'; }
      }
      const extra = rid.filter(x => ['fork', 'skewer', 'discover', 'check'].includes(x.k));
      if (extra.length && !/<b>.*which/.test(why[why.length - 1])) why.push(`On top of that, ${r.san} ${phrase(extra, 1)}.`);
      found = true;
    } else if (r && rid.length && rid[0].w >= 68) {
      why.push(`It allows <b>${r.san}</b>, which ${phrase(rid, 2)}.`); lesson = rid[0].k === 'fork' ? 'fork' : 'ignored'; found = true;
    }
    if (big && !mating(be) && !id.some(x => x.k === big.k && x.w >= 86)) {
      const t = `It misses <b>${new Chess(b.fen).move(uciMove(bestUci)).san}</b>, which ${big.t}.`;
      if (r && r.captured && found) why.push(t); else { why.unshift(t); lesson = 'missed'; }
      found = true;
    }
    if (mating(be) && !mating(ae)) { why.unshift(`${SIDE[me]} had ${Math.abs(be.mate) === 1 ? 'checkmate in one move' : `a forced checkmate in ${Math.abs(be.mate)}`} with <b>${new Chess(b.fen).move(uciMove(bestUci)).san}</b> and misses it.`); lesson = 'missedMate'; found = true; }
    const lost = m0 - mEnd, bestEnd = best ? material(new Chess(settle(b.fen, best.pv)).board(), me) : m0;
    if (!mated(ae)) {
      if (lost >= 1 && bestEnd - mEnd >= 1) { why.push(`If both sides play the best moves from here, ${SIDE[me]} ends up losing ${lostWords(lost)}.`); found = true; }
      else if (bestEnd - mEnd >= 1 && bestEnd > m0) { why.push(`It misses a chance: the best move wins ${lostWords(bestEnd - m0)}.`); if (!found) lesson = 'missed'; found = true; }
    }
    if (!found) {
      const d = best ? quietDiff(settled, settle(b.fen, best.pv, 8), me) : [];
      why.push(d.length ? `No material is lost, but the position gets worse: ${andList(d)}.` : `No material is lost at once. Stockfish simply finds more for ${SIDE[me]} in ${new Chess(b.fen).move(uciMove(bestUci)).san}${ctx.cls ? '' : ', and the lines below show the difference'}.`);
      if (r && !why.join().includes(r.san)) why.push(`${SIDE[he]}'s best answer is <b>${r.san}</b>${rid.length && rid[0].w >= 36 ? `, which ${phrase(rid, 2)}` : ''}.`);
      lesson = 'slow';
    }
    // The one reason that counts most, by the material that is really won or lost in Stockfish's lines.
    // base: a piece that was just captured and can be taken back still counts as owned.
    const base = prev && prev.captured ? Math.min(Math.max(bestEnd, m0), m0 + V[prev.captured]) : m0, L = base - mEnd, W = bestEnd - base;
    const gain = r && r.captured ? Math.max(0, exchange(a.fen, r.to) - own) : 0, kinds = rid.map(x => x.k);
    const double = kinds.some(k => ['fork', 'skewer', 'discover'].includes(k)) || (kinds.includes('pin') && kinds.includes('attack'));
    const sharp = bid.some(x => ['win', 'promo', 'fork', 'skewer', 'discover', 'attack', 'back'].includes(x.k) && x.w >= 60);
    const how = () => {
      if (r.to === m.to) return m.captured ? 'trade' : 'square';
      const pre = c0b(b.fen), could = pre.attackers(r.to, he).includes(r.from);
      if (could && loose(b.fen, me).some(p => p.square === r.to)) return 'attacked';
      if ((!could && between(m.from, r.from, r.to)) || pre.attackers(r.to, me).includes(m.from)) return 'uncover';
      return double ? 'fork' : 'deep';
    };
    // the king: the best move was to castle, or the text above names the weaker king as the first thing that got worse
    const kingIssue = () => (bestUci && new Chess(b.fen).move(uciMove(bestUci)).san.startsWith('O-O')) || /gets worse: [^,]*king/.test(why.join(' '));
    const pinned = kinds.includes('pin') && !r.captured;
    out.cause = mated(ae) && !mated(be) ? (Math.abs(ae.mate) > 3 && gain >= 3 ? how() : 'mate') // losing a piece comes first when the checkmate is still far away
      : mating(be) && !mating(ae) && (Math.abs(be.mate) <= 3 || L < 2) ? 'noMate'
      : W >= 2 && W >= L ? 'missed'
      : gain && (L >= 1 || gain >= 2) ? how()
      : double && loss >= 12 ? 'fork'
      : L >= 2 ? (pinned ? 'fork' : 'deep')
      : W >= 1 && sharp ? 'missed'
      : L >= 1 && loss >= 20 ? 'deep'
      : kingIssue() ? 'king' : 'quiet';
    if (gain && far(r) && !['missed', 'noMate', 'quiet', 'king'].includes(out.cause)) out.far = true;
    out.lost = Math.max(0, L); out.won = Math.max(0, W);
  } else {
    if (m.san.endsWith('#')) why.push('It is checkmate. The king is attacked, cannot move away, and nothing can block or capture.');
    else {
      if (legal === 1) why.push('It is the only legal move.');
      why.push(does ? `${m.san} ${does}.` : loss < 2 || isBest ? `${m.san} improves the position quietly and gives nothing away.` : `${m.san} is a quiet move without a concrete point.`);
      if (mating(a.ev)) why.push(Math.abs(a.ev.mate) === 1 ? 'Checkmate follows on the next move.' : `It forces checkmate in ${Math.abs(a.ev.mate)} more moves.`);
      if (tb && !tb.mate && tb.drop >= 12) why.push(`${SIDE[he]} was threatening ${tb.san}. After ${m.san} that idea no longer works well.`);
      if (cls === 'brilliant') why.push(`It gives up material on purpose, and it works because ${a.ev.mate !== undefined ? 'checkmate follows' : 'the attack or the threats are worth more than the material'}.`);
      const gain = mEnd - m0;
      if (gain >= 1 && !mating(a.ev) && !['win', 'promo'].includes(id[0] && id[0].k)) why.push(`With best play it wins ${lostWords(gain)} in the next few moves.`);
      if (isBest && alt && legal > 1) {
        const as = new Chess(b.fen).move(uciMove(alt.pv[0])).san, gap = wb - altW;
        if (gap >= 15) { why.push(`It is also the only strong move here. The next best, ${as}, drops the winning chance from ${Math.round(wb)}% to ${Math.round(altW)}%.`); lesson = 'only'; }
        else if (gap < 3) why.push(`${as} is about equally good, so this is partly a matter of taste.`);
        else why.push(`It is a little better than ${as}.`);
      } else if (!isBest && bestUci && cls !== 'book') why.push(loss < 2 ? 'Stockfish likes another move just as much, so nothing is lost.' : `It costs very little: about ${Math.max(1, Math.round(loss))} points of winning chance.`);
      const top = id[0] && id[0].k; if (lesson === 'good') lesson = { develop: 'develop', castle: 'castle', win: 'take' }[top] || (does ? 'good' : 'quiet');
      if (cls === 'book') why.push('It is a known opening move that has been played in many games.');
    }
    if (mated(a.ev)) why.push(`${SIDE[me]} cannot stop checkmate any more.`);
    else if (wa < 25 && !m.san.endsWith('#')) why.push(`${SIDE[me]} is still worse. This is the most stubborn way to play on.`.replace('This is the most stubborn way', isBest ? 'This is the most stubborn way' : 'It is a reasonable way'));
  }
  if (!isBest && bestUci && cls !== 'book') {
    const bi = ideas(b.fen, bestUci, tb, ctx.prev), s = new Chess(b.fen).move(uciMove(bestUci));
    out.better = { uci: bestUci, san: s.san, t: phrase(bi.filter(x => x.w >= 30), most) || (loss < 2 ? 'is about as good' : bad ? (wb >= 60 ? 'keeps the advantage without giving anything away' : wb >= 40 ? 'keeps the game balanced' : 'puts up more resistance') : 'is slightly more accurate'), line: walk(b.fen, best.pv, 5, ctx.prev), w: wb };
    out.arrows.push({ orig: s.from, dest: s.to, brush: 'green' });
  }
  if (a.lines[0]) { out.next = walk(a.fen, a.lines[0].pv, 5, m); if (bad && reply) out.arrows.push({ orig: reply.slice(0, 2), dest: reply.slice(2, 4), brush: 'red' }); }
  out.lesson = LESSON[lesson];
  return out;
}
const c0b = f => new Chess(f);
function between(x, a, b) { // is square x on the straight line between a and b?
  const df = Math.sign(F(b) - F(a)), dr = Math.sign(R(b) - R(a)), lf = Math.abs(F(b) - F(a)), lr = Math.abs(R(b) - R(a));
  if (lf && lr && lf !== lr) return false;
  for (let f = F(a) + df, r = R(a) + dr; f !== F(b) || r !== R(b); f += df, r += dr) if (sqOf(f, r) === x) return true;
  return false;
}
function quietDiff(played, best, color) {
  const p = features(played, color), q = features(best, color), hp = features(played, opp(color)), hq = features(best, opp(color)), d = [];
  const S = SIDE[color], H = SIDE[opp(color)];
  if (!p.eg && p.heavy && p.attackersNear - q.attackersNear >= 2) d.push(`more enemy pieces get close to ${S}'s king`);
  if (!p.eg && p.heavy && p.shield < q.shield) d.push(`${S}'s king has fewer pawns in front of it`);
  if (p.undeveloped.length > q.undeveloped.length) d.push(`${S} falls behind in development`);
  if (p.isolated.length + p.doubled.length > q.isolated.length + q.doubled.length) d.push(`${S}'s pawns become weaker`);
  if (hp.passed.length > hq.passed.length) d.push(`${H} gets a passed pawn`);
  if ((p.mob - hp.mob) - (q.mob - hq.mob) <= -8) d.push(`${S}'s pieces become less active compared with ${H}'s`);
  return d.slice(0, 2);
}
// A pass search result turned into a threat, if it really hurts the side that would pass.
export function toThreat(info, pass) {
  if (!pass || !pass.lines[0]) return null;
  const c = new Chess(info.fen), me = c.turn(), drop = evFor(info, me) - evFor(pass, me), uci = pass.lines[0].pv[0];
  const e = pass.ev, mate = e.mate !== undefined && (me === 'w' ? e.mate < 0 : e.mate > 0);
  if (drop < 10 && !(mate && info.ev.mate === undefined)) return null;
  const id = ideas(pass.fen, uci, null).filter(x => ['mate', 'win', 'promo', 'fork', 'skewer', 'discover', 'trade', 'attack', 'check', 'pin', 'sac', 'passed'].includes(x.k));
  if (!id.length && !mate) return null; // nothing concrete to warn about
  return { uci, san: new Chess(pass.fen).move(uciMove(uci)).san, drop, mate, ideas: id };
}
