// Engine wrapper + evaluation maths. No DOM here, so it runs in the browser and in Node tests.
// Scores from Stockfish are relative to the side to move; everything stored here is WHITE's point of view.

export function parseInfo(line) {
  if (!line.startsWith('info ') || line.indexOf(' pv ') < 0) return null;
  const t = line.split(/\s+/);
  const r = { multipv: 1, bound: false };
  for (let i = 1; i < t.length; i++) {
    const k = t[i];
    if (k === 'depth') r.depth = +t[++i];
    else if (k === 'seldepth') r.seldepth = +t[++i];
    else if (k === 'multipv') r.multipv = +t[++i];
    else if (k === 'nodes') r.nodes = +t[++i];
    else if (k === 'nps') r.nps = +t[++i];
    else if (k === 'time') r.time = +t[++i];
    else if (k === 'score') {
      const kind = t[++i], v = +t[++i];
      if (kind === 'cp') r.cp = v; else if (kind === 'mate') r.mate = v;
      if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') { r.bound = true; i++; }
    } else if (k === 'pv') { r.pv = t.slice(i + 1); break; }
  }
  if (r.depth === undefined || (r.cp === undefined && r.mate === undefined) || !r.pv || !r.pv.length) return null;
  return r;
}

// Convert a side-to-move score to White's point of view.
export function toWhite(info, turn) {
  const s = turn === 'w' ? 1 : -1;
  return info.mate !== undefined ? { mate: s * info.mate } : { cp: s * info.cp };
}

// lichess ceval winningChances.ts: mate -> cp equivalent, cp clamped to +-1000, logistic curve.
const MULT = -0.00368208;
export function evalToCp(ev) {
  if (ev.mate !== undefined) {
    if (ev.mate === 0) return 0;
    return Math.sign(ev.mate) * (21 - Math.min(10, Math.abs(ev.mate))) * 100;
  }
  return ev.cp;
}
export function winChances(ev) { // White POV, range [-1, 1]
  // Checkmate on the board counts as the +-1000 cp ceiling, as lichess does for accuracy.
  const cp = ev.mateIn0 ? ev.mateIn0 * 1000 : null;
  const x = Math.max(-1000, Math.min(1000, cp !== null ? cp : evalToCp(ev)));
  return 2 / (1 + Math.exp(MULT * x)) - 1;
}
export const winPercent = ev => 50 + 50 * winChances(ev); // White POV, 0..100

// lichess AccuracyPercent.fromWinPercents
export function moveAccuracy(before, after) { // mover-POV win% before / after
  if (after >= before) return 100;
  const a = 103.1668100711649 * Math.exp(-0.04354415386753951 * (before - after)) - 3.166924740191411;
  return Math.max(0, Math.min(100, a + 1)); // lila adds +1 "uncertainty bonus"
}

const stdDev = xs => { const m = xs.reduce((a, b) => a + b, 0) / xs.length; return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length); };

// lila AccuracyPercent.gameAccuracy: volatility-weighted mean averaged with harmonic mean, per colour.
// wins: White-POV win% for every position (index 0 = start), startColor: 'w' | 'b'
export function gameAccuracy(wins, startColor) {
  const n = wins.length - 1;
  if (n < 1) return null;
  const ws = Math.max(2, Math.min(8, Math.floor(n / 10)));
  const windows = [];
  for (let i = 0; i < Math.min(ws, wins.length) - 2; i++) windows.push(wins.slice(0, ws));
  for (let i = 0; i + ws <= wins.length; i++) windows.push(wins.slice(i, i + ws));
  if (wins.length < ws) windows.push(wins.slice());
  const weights = windows.map(xs => Math.max(0.5, Math.min(12, stdDev(xs))));
  const acc = { w: [], b: [] };
  for (let i = 0; i < n; i++) {
    const color = (i % 2 === 0) === (startColor === 'w') ? 'w' : 'b';
    const prev = wins[i], next = wins[i + 1];
    const a = color === 'w' ? moveAccuracy(prev, next) : moveAccuracy(100 - prev, 100 - next);
    acc[color].push([a, weights[Math.min(i, weights.length - 1)]]);
  }
  const res = {};
  for (const c of ['w', 'b']) {
    const xs = acc[c];
    if (!xs.length) { res[c] = null; continue; }
    const wsum = xs.reduce((s, [, w]) => s + w, 0);
    const weighted = xs.reduce((s, [a, w]) => s + a * w, 0) / wsum;
    const harmonic = xs.length / xs.reduce((s, [a]) => s + 1 / Math.max(a, 1e-9), 0);
    res[c] = (weighted + harmonic) / 2;
  }
  return res;
}

export function fmtEval(ev) {
  if (!ev) return '…';
  if (ev.mateIn0) return ev.mateIn0 > 0 ? '1-0' : '0-1';
  if (ev.draw) return '½-½';
  if (ev.mate !== undefined) return (ev.mate > 0 ? '+M' : '−M') + Math.abs(ev.mate);
  const v = ev.cp / 100;
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
}

// Positions Stockfish refuses (it quits when it gets one). Returns the reason in plain words, or ''.
export function engineProblem(fen) {
  const [board, turn] = fen.split(' ');
  for (const [name, p] of [['White', 'PNBRQK'], ['Black', 'pnbrqk']]) {
    const n = [...p].map(x => board.split(x).length - 1);
    if (n[5] !== 1) return `${name} must have exactly one king.`;
    if (n[0] > 8) return `${name} has ${n[0]} pawns, but a side can never have more than 8.`;
    const extra = Math.max(0, n[1] - 2) + Math.max(0, n[2] - 2) + Math.max(0, n[3] - 2) + Math.max(0, n[4] - 1);
    if (n[0] + extra > 8) return `${name} has too many pieces: ${n[0]} pawns and ${extra} extra piece${extra > 1 ? 's' : ''} that could only come from promoted pawns.`;
  }
  const rows = board.split('/');
  if (/p/i.test(rows[0] + rows[7])) return 'A pawn cannot stand on the first or last rank.';
  return '';
}
// UCI engine driver. A worker needs postMessage(string) and an assignable onmessage.
export class Engine {
  // make(): returns a fresh worker. Used again if the engine ignores 'stop' (then it is restarted).
  // onFail(reason): the engine could not start at all.
  constructor(make, onFail) {
    this.make = make;
    this.onFail = onFail;
    this.dead = '';        // why this engine will never answer
    this.failed = new Promise(r => (this._failed = r));
    this.restarts = 0;
    this.next = null;      // queued search (latest wins)
    this.sticky = {};      // options re-applied after a restart (e.g. Hash)
    this.started = new Promise(r => (this._started = r)); // resolves once any worker is ready, even after a restart
    this._boot();
  }
  _boot() {
    const worker = this.make();
    this.w = worker;
    this.job = null;       // running search
    this.stopping = false;
    this.waiters = [];
    this.opts = {};
    this.name = 'Stockfish';
    let up = false;
    this.w.onerror = e => {
      if (this.w !== worker || this.dead) return;
      if (up) this._crash('The engine stopped unexpectedly.');
      else this._fail((e && e.message) || 'the engine file could not be loaded');
    };
    this.w.onmessage = e => { if (this.w === worker) this._line(String(typeof e === 'string' ? e : e.data)); };
    this.ready = this._init();
    this.ready.then(() => { if (this.w === worker) { up = true; this._started(); } });
  }
  send(c) { this.w.postMessage(c); }
  _wait(pred) { return new Promise(res => this.waiters.push({ pred, res })); }
  async _init() {
    // Resend 'uci' until answered: some builds drop commands sent before the WASM finished loading.
    let got = false;
    const ok = this._wait(l => l === 'uciok').then(() => (got = true));
    // No limit on the number of tries: on a slow connection the first download can take minutes.
    const w = this.w;
    while (!got && this.w === w && !this.dead) { this.send('uci'); await Promise.race([ok, new Promise(r => setTimeout(r, 1500))]); }
    await ok;
    for (const [k, v] of Object.entries(this.sticky)) this.setOption(k, v);
    this.send('isready');
    await this._wait(l => l === 'readyok');
  }
  setOption(name, value) {
    if (this.opts[name] === value) return;
    this.opts[name] = value;
    this.send(`setoption name ${name} value ${value}`);
  }
  setSticky(name, value) { this.sticky[name] = value; } // applied before the next search
  _line(line) {
    for (const l of line.split('\n')) {
      if (!l) continue;
      if (l.startsWith('id name ')) this.name = l.slice(8);
      this.waiters = this.waiters.filter(w => (w.pred(l) ? (w.res(l), false) : true));
      const j = this.job;
      if (!j) continue;
      if (l.includes('CRITICAL ERROR')) { this._crash((/Reason: (?:Unsupported position\. )?(.*)/.exec(l) || [])[1] || l); return; }
      if (l.startsWith('info ')) {
        const info = parseInfo(l);
        if (!info || info.bound) continue;
        const ev = toWhite(info, j.turn);
        const line = { ...info, ...ev, multipv: info.multipv };
        if (info.multipv === 1 && info.depth > j.depth) { j.depth = info.depth; j.lines = j.lines.filter(x => x.depth >= info.depth || x.multipv === 1); }
        j.lines[info.multipv - 1] = line;
        j.nodes = info.nodes; j.nps = info.nps;
        if (!this.stopping && j.onInfo) j.onInfo(j);
      } else if (l.startsWith('bestmove')) {
        const bm = l.split(/\s+/)[1];
        j.bestmove = bm === '(none)' ? null : bm;
        j.cancelled = this.stopping && j.wasStopped;
        this.job = null; this.stopping = false;
        j.resolve(j);
        this._start();
      }
    }
  }
  _fail(reason) {
    if (this.dead) return;
    this.dead = reason;
    for (const j of [this.job, this.next]) if (j) { j.error = reason; j.cancelled = false; j.resolve(j); }
    this.job = this.next = null;
    this._failed(reason); if (this.onFail) this.onFail(reason);
  }
  // The engine gave up: answer the search with an error (so nobody waits for ever) and start a fresh engine.
  _crash(reason) {
    const j = this.job, w = this.w;
    this.restarts++; this.job = null; this.stopping = false; this.waiters = [];
    try { w.terminate && w.terminate(); } catch (e) {}
    this._boot();
    if (j) { j.error = reason; j.cancelled = !!j.wasStopped; j.lines = []; j.bestmove = null; j.resolve(j); }
    this._start();
  }
  // Search a position. Returns a promise of the finished job (job.cancelled when superseded).
  analyze({ fen, turn, depth = 18, multipv = 1, movetime, limit, nodes, moves, clear, onInfo }) { // limit: stop at this many ms even if the depth is not reached; nodes: work limit; moves: search only these; clear: forget earlier searches first
    if (this.next) { this.next.cancelled = true; this.next.resolve(this.next); this.next = null; }
    const bad = engineProblem(fen) || this.dead;
    if (bad) { if (this.job) this._stopJob(); return Promise.resolve({ fen, turn, lines: [], depth: 0, bestmove: null, error: bad }); }
    let resolve; const p = new Promise(r => (resolve = r));
    this.next = { fen, turn, maxDepth: depth, multipv, movetime, limit, nodes, moves, clear, onInfo, resolve, lines: [], depth: 0 };
    if (this.job) this._stopJob();
    else this._start();
    return p;
  }
  stop() {
    if (this.next) { this.next.cancelled = true; this.next.resolve(this.next); this.next = null; }
    if (this.job) this._stopJob();
  }
  _stopJob() {
    if (this.stopping) return;
    const j = this.job;
    this.stopping = true; j.wasStopped = true;
    if (!j.sent) return; // _start() drops it
    this.send('stop');
    // Watchdog: if no 'bestmove' arrives soon, the worker is busy and cannot read 'stop'. Restart it.
    setTimeout(() => {
      if (this.job !== j) return;
      this.restarts++;
      try { this.w.terminate && this.w.terminate(); } catch (e) {}
      this.job = null; this.stopping = false; this.waiters = [];
      j.cancelled = true; j.resolve(j);
      this._boot();
      this._start();
    }, this.stopGrace || 1500);
  }
  async _start() {
    if (this.job || !this.next) return;
    const j = this.next; this.next = null; this.job = j;
    await this.ready;
    if (this.job !== j) return;
    if (j.wasStopped) { // cancelled before the search began: nothing to stop in the engine
      this.job = null; this.stopping = false; j.cancelled = true; j.resolve(j); this._start(); return;
    }
    j.sent = true;
    for (const [k, v] of Object.entries(this.sticky)) this.setOption(k, v);
    this.setOption('MultiPV', j.multipv);
    if (j.clear) this.send('ucinewgame');
    this.send(`position fen ${j.fen}`);
    this.send(j.movetime ? `go movetime ${j.movetime}` : `go depth ${j.maxDepth}${j.limit ? ` movetime ${j.limit}` : ''}${j.nodes ? ` nodes ${j.nodes}` : ''}${j.moves ? ` searchmoves ${j.moves.join(' ')}` : ''}`);
  }
  terminate() {
    this.dead = this.dead || 'stopped';
    for (const j of [this.job, this.next]) if (j) { j.cancelled = true; j.resolve(j); }
    this.next = null; this.job = null; try { this.w.terminate && this.w.terminate(); } catch (e) {}
  }
}

// ---------- chess.com-style move classification ----------
// chess.com publishes its thresholds on "expected points" lost (1.00 = sure win, 0.00 = sure loss), but not its
// rating-based expected-points curve. Here expected points = lichess win% / 100 (rating-independent).
export const CLASSES = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'inaccuracy', 'mistake', 'miss', 'blunder'];
// Thumbs up, drawn as a filled shape
const THUMB = '<svg class="thumb" viewBox="0 0 24 24" aria-hidden="true"><path d="M2.500 10.300h4v10.400h-4z"/><path d="M8.300 10.100 12 2.600c1.900 0 3 1.400 2.700 3.200L14.200 9h5.300c1.500 0 2.500 1.300 2.200 2.700l-1.700 7.100c-.3 1.200-1.300 1.900-2.400 1.900H8.300z"/></svg>';
export const CLASS_INFO = {
  brilliant: { label: 'Brilliant', glyph: '!!', nag: '$3', color: '#1baca6' },
  great: { label: 'Great', glyph: '!', nag: '$1', color: '#5c8bb0' },
  best: { label: 'Best', glyph: '★', nag: '', color: '#81b64c' },
  excellent: { label: 'Excellent', glyph: THUMB, nag: '', color: '#81b64c' },
  good: { label: 'Good', glyph: '✓', nag: '', color: '#95b776' },
  book: { label: 'Book', glyph: '≡', nag: '', color: '#a88865' },
  inaccuracy: { label: 'Inaccuracy', glyph: '?!', nag: '$6', color: '#f7c631' },
  mistake: { label: 'Mistake', glyph: '?', nag: '$2', color: '#ffa459' },
  miss: { label: 'Miss', glyph: '✗', nag: '$2', color: '#ff7769' },
  blunder: { label: 'Blunder', glyph: '??', nag: '$4', color: '#fa412d' },
};
export const EP_THRESHOLDS = { excellent: 0.02, good: 0.05, inaccuracy: 0.10, mistake: 0.20 };

// Inputs are expected points from the MOVER's point of view (0..1):
//   before: best play from the position; after: after the move played; alt: the engine's second-best move (or null)
// flags: isBest (played = engine's first choice), book, sacrifice (a good piece sacrifice), recapture,
//        prevBad (opponent's previous move was a mistake/blunder/miss), forced (only one legal move)
export function classifyMove({ before, after, alt, isBest, book, sacrifice, recapture, prevBad, forced }) {
  if (book) return 'book';
  const loss = Math.max(0, before - after);
  if (forced) return 'best';
  // Brilliant: a good piece sacrifice; best or nearly best; not bad afterwards; not already completely winning anyway.
  if (sacrifice && loss < EP_THRESHOLDS.excellent && after >= 0.5 && (alt == null || alt < 0.9)) return 'brilliant';
  // Great: the only good move. Alternatives lose a lot, and the move matters (not a plain recapture, not already won).
  if (isBest && alt != null && before - alt >= 0.15 && alt < 0.85 && !recapture) return 'great';
  if (isBest) return 'best';
  let c = loss < EP_THRESHOLDS.excellent ? 'excellent' : loss < EP_THRESHOLDS.good ? 'good'
    : loss < EP_THRESHOLDS.inaccuracy ? 'inaccuracy' : loss < EP_THRESHOLDS.mistake ? 'mistake' : 'blunder';
  // Miss: the opponent had just erred, there was an advantage to take, and this move threw a real part of it away.
  if (prevBad && before >= 0.6 && (c === 'mistake' || c === 'blunder' || c === 'inaccuracy') && after < before - 0.1) c = 'miss';
  return c;
}

const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export function material(board, color) { // board: chess.js board() rows
  let s = 0;
  for (const row of board) for (const sq of row) if (sq) s += (sq.color === color ? 1 : -1) * VAL[sq.type];
  return s;
}
