// Reviews many games in the background: a quick look at every position, then a deeper search around every swing.
// Several engines share the work across games. The run can be paused at any time; unfinished work is simply done again.
import { winChances } from './core.js';

export const QUICK = { depth: 12, nodes: 150000 }, DEEP = { depth: 18, nodes: 800000 };

// takePool(n), givePool(engines): the app's engines. prepare(pgn) -> { moves, startFen, isBook, ... } or null if it cannot be read.
// terminal(fen): result of a finished position, or null. finish(game, results): called for every finished game.
export function makeStudy({ takePool, givePool, prepare, terminal, finish, changed }) {
  let queue = [], open = [], pool = [], run = 0, waiting = [], since = 0;
  const st = { total: 0, done: 0, skipped: 0, positions: 0, time: 0, on: false, reason: '' };
  const wake = () => { const w = waiting; waiting = []; w.forEach(f => f()); };
  const evOf = x => (x.mate !== undefined ? { mate: x.mate } : { cp: x.cp });

  function openNext() {
    while (queue.length) {
      const q = queue.shift(), g = prepare(q);
      if (!g) { st.skipped++; st.done++; changed(st); continue; }
      const fens = [g.startFen, ...g.moves.map(m => m.after)], G = { q, g, fens, evals: [], best: [], pvs: [], quick: [], first: [], deep: [], marked: new Set(), nFirst: 0, busy: 0 };
      for (let i = 0; i < fens.length; i += 6) G.first.push(fens.slice(i, i + 6).map((_, n) => i + n));
      open.push(G); return true;
    }
    return false;
  }
  // The next piece of work, from the oldest open game first.
  function take() {
    for (const G of open) { if (G.first.length) return { G, part: G.first.shift() }; if (G.deep.length) return { G, i: G.deep.shift() }; }
    return openNext() ? take() : null;
  }
  const swing = (G, k) => k >= 0 && G.quick[k] && G.quick[k + 1] && Math.abs(winChances(G.quick[k]) - winChances(G.quick[k + 1])) >= (G.g.isBook[k] ? 0.4 : 0.1);
  function looked(G, i) {
    G.quick[i] = G.evals[i]; G.nFirst++; st.positions++;
    for (const k of [i - 1, i]) if (swing(G, k)) for (const x of [k, k + 1]) if (!G.marked.has(x)) { G.marked.add(x); if (G.best[x] !== null) G.deep.push(x); }
  }
  async function search(eng, G, i, how, clear) {
    const fen = G.fens[i], end = terminal(fen);
    if (end) { G.evals[i] = end; G.best[i] = null; G.pvs[i] = []; return 'ok'; }
    for (let bad = 0; bad < 3; bad++) {
      const j = await eng.analyze({ fen, turn: fen.split(' ')[1], depth: how.depth, nodes: how.nodes, multipv: 1, clear });
      if (j.cancelled) return 'stop';
      if (j.lines[0]) { G.evals[i] = evOf(j.lines[0]); G.best[i] = j.bestmove || j.lines[0].pv[0]; G.pvs[i] = j.lines[0].pv.slice(0, 12); return 'ok'; }
    }
    return 'fail';
  }
  async function work(eng, my) {
    if (!(await Promise.race([eng.started.then(() => true), eng.failed.then(() => false)]))) return;
    while (my === run) {
      const t = take();
      if (!t) { if (!open.length) { stop(''); return; } await new Promise(r => waiting.push(r)); continue; }
      const { G } = t; G.busy++;
      let r = 'ok';
      if (t.part) {
        let q = 0;
        for (; q < t.part.length && r === 'ok'; q++) { const i = t.part[q]; r = await search(eng, G, i, G.g.isBook[i] ? { depth: 10, nodes: 100000 } : QUICK, q === 0); if (r === 'ok') { looked(G, i); wake(); } }
        if (r !== 'ok') G.first.unshift(t.part.slice(q - 1));
      } else { r = await search(eng, G, t.i, DEEP, true); if (r !== 'ok') G.deep.unshift(t.i); }
      G.busy--;
      if (r === 'fail' && !G.bad) { G.bad = true; open = open.filter(x => x !== G); st.skipped++; st.done++; }
      else if (!G.bad && !G.busy && !G.first.length && !G.deep.length && G.nFirst === G.fens.length) {
        G.bad = true; // complete: no other engine may finish it a second time
        let why = ''; try { await finish(G.q, G.g, G); } catch (e) { why = e.message || String(e); }
        open = open.filter(x => x !== G); st.done++;
        if (why) { stop(why); wake(); return; }
        if (!st.on && !queue.length && !open.length) { st.finished = true; changed(st); }
      }
      wake(); if (my === run) changed(st);
    }
  }
  function begin(n) {
    if (st.on || (!queue.length && !open.length)) return;
    st.on = true; st.reason = ''; since = Date.now(); const my = ++run; pool = takePool(n); const mine = pool;
    Promise.all(mine.map(e => work(e, my))).then(() => { if (my === run && st.on) stop('The engines could not start. Reload the page, or choose fewer review engines in Settings.'); });
    changed(st);
  }
  // Stops the engines and hands them back. What was not finished stays in the list.
  function stop(reason) {
    if (!st.on) return;
    run++; st.on = false; st.time += Date.now() - since; st.reason = reason || ''; const p = pool; pool = [];
    p.forEach(e => e.stop()); givePool(p.filter(e => !e.dead)); wake();
    if (!queue.length && !open.length) { st.finished = true; }
    changed(st);
  }
  return {
    st, begin, stop,
    add(items) { if (!queue.length && !open.length) Object.assign(st, { total: 0, done: 0, skipped: 0, positions: 0, time: 0, finished: false }); queue.push(...items); st.total += items.length; changed(st); },
    clear() { stop(''); queue = []; open = []; st.total = st.done; st.finished = true; changed(st); },
    // share of the work done, with the games in progress; and about how many more seconds it takes (0: not known yet)
    progress() { return st.total ? Math.min(1, (st.done + open.reduce((a, G) => a + .5 * G.nFirst / G.fens.length + (G.nFirst === G.fens.length ? .5 * (G.marked.size ? 1 - G.deep.length / G.marked.size : 1) : 0), 0)) / st.total) : 0; },
    left() { const t = st.time + (st.on ? Date.now() - since : 0), p = this.progress(); return t < 8000 || p < .02 ? 0 : t / 1000 / p * (1 - p); },
    pending: () => queue.length + open.length,
  };
}
