// Reads a chess position from a picture of a 2D board. Runs on the device; the picture is never uploaded.
// 1) findBoard: looks for the 8x8 chequered grid. 2) readBoard: a small neural network names each square.
// Images here are { w, h, d } with d = grey values (Float32Array), plus rgb for highlight detection.
const NAMES = ['', 'wP', 'wN', 'wB', 'wR', 'wQ', 'wK', 'bP', 'bN', 'bB', 'bR', 'bQ', 'bK'];

export function toGrey(px, w, h) { // px: RGBA bytes
  const d = new Float32Array(w * h);
  for (let i = 0, j = 0; i < d.length; i++, j += 4) d[i] = px[j] * 0.299 + px[j + 1] * 0.587 + px[j + 2] * 0.114;
  return { w, h, d, px };
}
// Summed-area table, for the mean of any rectangle in constant time.
function integral(g) {
  const W = g.w + 1, s = new Float64Array(W * (g.h + 1));
  for (let y = 0; y < g.h; y++) { let r = 0; for (let x = 0; x < g.w; x++) { r += g.d[y * g.w + x]; s[(y + 1) * W + x + 1] = s[y * W + x + 1] + r; } }
  return (x0, y0, x1, y1) => {
    x0 = Math.max(0, Math.min(g.w - 1, Math.round(x0))); y0 = Math.max(0, Math.min(g.h - 1, Math.round(y0)));
    x1 = Math.max(x0 + 1, Math.min(g.w, Math.round(x1))); y1 = Math.max(y0 + 1, Math.min(g.h, Math.round(y1)));
    return (s[y1 * W + x1] - s[y0 * W + x1] - s[y1 * W + x0] + s[y0 * W + x0]) / ((x1 - x0) * (y1 - y0));
  };
}
// How chequered is the square area (x, y, size)? Uses the four corners of every field, where pieces rarely reach.
function chequer(mean, x, y, size) {
  const q = size / 8, a = [[], []], c = [0.05, 0.8];
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const v = [];
    for (const i of c) for (const j of c) v.push(mean(x + (f + i) * q, y + (r + j) * q, x + (f + i + 0.15) * q, y + (r + j + 0.15) * q));
    v.sort((p, s) => p - s); a[(r + f) % 2].push((v[1] + v[2]) / 2);
  }
  const med = z => [...z].sort((p, s) => p - s)[z.length >> 1], m0 = med(a[0]), m1 = med(a[1]), gap = m0 - m1; // light first (a8 is light)
  if (gap < 6) return 0;
  let ok = 0; const cut = (m0 + m1) / 2;
  for (const v of a[0]) if (v > cut && v < m0 + gap) ok++;
  for (const v of a[1]) if (v < cut && v > m1 - gap) ok++;
  return ok / 64;
}
// Lines where the picture flips light/dark along their whole length, as between two columns of a board.
function flips(g, vertical, lo, hi) {
  const n = vertical ? g.w : g.h, out = new Float32Array(n);
  for (let i = 1; i < n - 1; i++) {
    let p = 0, m = 0;
    for (let j = lo; j < hi; j++) { const e = vertical ? g.d[j * g.w + i + 1] - g.d[j * g.w + i - 1] : g.d[(i + 1) * g.w + j] - g.d[(i - 1) * g.w + j]; if (e > 4) p += Math.min(e, 60); else if (e < -4) m += Math.min(-e, 60); }
    out[i] = Math.min(p, m) / (hi - lo);
  }
  return out;
}
// Best places for 7 equally spaced inner lines at distance q.
function comb(v, q, keep) {
  const best = [], at = x => { const i = Math.round(x); return Math.max(v[i - 1] || 0, v[i] || 0, v[i + 1] || 0); };
  for (let s = -1; s <= v.length - 8 * q + 1; s++) {
    let sum = 0, min = 1e9; for (let k = 1; k < 8; k++) { const a = at(s + k * q); sum += a; if (a < min) min = a; }
    best.push([sum / 7 * 0.5 + min * 0.5, s]);
  }
  best.sort((a, b) => b[0] - a[0]);
  const out = []; for (const b of best) { if (out.every(o => Math.abs(o[1] - b[1]) > 2)) out.push(b); if (out.length >= keep) break; }
  return out;
}
// Returns { x, y, size, score } in the pixels of g, or null. g should be at most ~700 px on its long side.
export function findBoard(g) {
  const mean = integral(g), short = Math.min(g.w, g.h); let best = null;
  const consider = (x, y, size) => { const s = chequer(mean, x, y, size); if (s > 0.6 && (!best || s + size / short * 0.08 > best.rank)) best = { x, y, size, score: s, rank: s + size / short * 0.08 }; };
  // Look at the whole picture and at overlapping bands, since a board may fill only part of it.
  const bands = n => { const o = [[0, n]]; if (n > short * 1.15) for (let s = short * 0.6, a = 0; a < n - s * 0.5; a += s * 0.5) o.push([Math.round(a), Math.round(Math.min(n, a + s))]); return o; };
  const V = bands(g.h).map(([a, b]) => flips(g, true, a, b)), H = bands(g.w).map(([a, b]) => flips(g, false, a, b));
  const cand = [];
  for (let q = Math.max(9, short / 28); q <= short / 8 + 0.3; q += q < 25 ? 0.125 : 0.25) {
    let bx = [], by = [];
    for (const v of V) bx.push(...comb(v, q, 2)); for (const h of H) by.push(...comb(h, q, 2));
    bx.sort((a, b) => b[0] - a[0]); by.sort((a, b) => b[0] - a[0]);
    for (const x of bx.slice(0, 3)) for (const y of by.slice(0, 3)) cand.push([Math.min(x[0], y[0]) * Math.sqrt(q), x[1], y[1], q * 8]);
  }
  cand.sort((a, b) => b[0] - a[0]);
  for (const [, x, y, s] of cand.slice(0, 400)) consider(x, y, s);
  if (!best) return null;
  return refine(g, best, 3, mean);
}
// Small shifts around a rough answer: keep the grid whose lines sit exactly on the edges between fields.
export function refine(g, b0, R, mean = integral(g)) {
  const edge = (x, y, s) => {
    const q = s / 8, e = Math.max(1, Math.round(q * 0.03)); let t = 0;
    for (let k = 1; k < 8; k++) for (let j = 0; j < 8; j++) {
      const a = (j + 0.08) * q, c = (j + 0.92) * q, X = Math.round(x + k * q), Y = Math.round(y + k * q);
      t += Math.min(60, Math.abs(mean(X - e, y + a, X, y + c) - mean(X, y + a, X + e, y + c))) + Math.min(60, Math.abs(mean(x + a, Y - e, x + c, Y) - mean(x + a, Y, x + c, Y + e)));
    }
    return t;
  };
  let best = b0, e0 = -1; const st = R > 4 ? 2 : 1;
  const scan = (c, r, d) => { for (let ds = -r; ds <= r; ds += d) for (let dx = -r; dx <= r; dx += d) for (let dy = -r; dy <= r; dy += d) { const n = { ...c, x: c.x + dx, y: c.y + dy, size: c.size + ds }, e = edge(n.x, n.y, n.size); if (e > e0) { e0 = e; best = n; } } };
  scan(b0, R, st); if (st > 1) scan(best, 1, 1);
  return best;
}
// Whole job: g = full picture, s = the same picture made small (long side about 700).
export function locate(g, s) {
  const b = findBoard(s); if (!b) return null;
  const k = g.w / s.w; const full = { x: b.x * k, y: b.y * k, size: b.size * k, score: b.score };
  return k > 1.05 ? refine(g, full, Math.min(8, Math.ceil(k * 1.5) + 1)) : full;
}

// ---- network ----
export function loadModel(buf) { // int8 weights: header JSON length (uint32), header, data
  const n = new Uint32Array(buf.slice(0, 4))[0], head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), m = {};
  let o = 4 + n;
  for (const t of head) { const a = new Int8Array(buf, o, t.n), f = new Float32Array(t.n); for (let i = 0; i < t.n; i++) f[i] = a[i] * t.s; m[t.name] = f; o += t.n; }
  return m;
}
function conv(x, S, ci, co, w, b) { // 3x3, same padding, channels last, relu
  const y = new Float32Array(S * S * co);
  for (let r = 0; r < S; r++) for (let c = 0; c < S; c++) {
    const o = (r * S + c) * co;
    for (let k = 0; k < co; k++) y[o + k] = b[k];
    for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) {
      const rr = r + i, cc = c + j; if (rr < 0 || cc < 0 || rr >= S || cc >= S) continue;
      const p = (rr * S + cc) * ci, q = ((i + 1) * 3 + j + 1) * ci * co;
      for (let a = 0; a < ci; a++) { const v = x[p + a]; if (v === 0) continue; const z = q + a * co; for (let k = 0; k < co; k++) y[o + k] += v * w[z + k]; }
    }
    for (let k = 0; k < co; k++) if (y[o + k] < 0) y[o + k] = 0;
  }
  return y;
}
function pool(x, S, c) {
  const H = S / 2, y = new Float32Array(H * H * c);
  for (let r = 0; r < H; r++) for (let q = 0; q < H; q++) for (let k = 0; k < c; k++) { const a = (2 * r * S + 2 * q) * c + k, b = a + S * c; y[(r * H + q) * c + k] = Math.max(x[a], x[a + c], x[b], x[b + c]); }
  return y;
}
export function classify(m, img) { // img: 32x32 greys 0..255
  let x = new Float32Array(1024); for (let i = 0; i < 1024; i++) x[i] = img[i] / 255 - 0.5;
  x = pool(conv(x, 32, 1, 16, m.w0, m.b0), 32, 16);
  x = pool(conv(x, 16, 16, 32, m.w1, m.b1), 16, 32);
  x = pool(conv(x, 8, 32, 64, m.w2, m.b2), 8, 64);
  x = conv(x, 4, 64, 64, m.w3, m.b3);
  const z = new Float32Array(13); for (let k = 0; k < 13; k++) { let s = m.bd[k]; for (let i = 0; i < 1024; i++) s += x[i] * m.wd[i * 13 + k]; z[k] = s; }
  const t = Math.max(...z); let sum = 0; for (let k = 0; k < 13; k++) { z[k] = Math.exp(z[k] - t); sum += z[k]; } for (let k = 0; k < 13; k++) z[k] /= sum;
  return z;
}
// g: full-size grey picture, b: board square in its pixels. Returns squares from the top left as seen.
export function readBoard(m, g, b) {
  const mean = integral(g), q = b.size / 8, all = [];
  for (let i = 0; i < 4096; i++) all.push(mean(b.x + (i % 64) * q / 8, b.y + (i >> 6) * q / 8, b.x + (i % 64 + 1) * q / 8, b.y + ((i >> 6) + 1) * q / 8));
  // black and white points of the board itself
  const st = [], step = Math.max(1, Math.floor(b.size / 220));
  for (let y = Math.max(0, Math.ceil(b.y)); y < Math.min(g.h, b.y + b.size); y += step) for (let x = Math.max(0, Math.ceil(b.x)); x < Math.min(g.w, b.x + b.size); x += step) st.push(g.d[y * g.w + x]);
  st.sort((p, s) => p - s); const lo = st[Math.floor(st.length * 0.01)], hi = Math.max(lo + 40, st[Math.floor(st.length * 0.99)]);
  const out = [];
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const im = new Float32Array(1024), x0 = b.x + f * q, y0 = b.y + r * q, e = q / 32;
    for (let i = 0; i < 32; i++) for (let j = 0; j < 32; j++) {
      let v;
      if (e >= 1) v = mean(x0 + j * e, y0 + i * e, x0 + (j + 1) * e, y0 + (i + 1) * e);
      else { const X = Math.max(0, Math.min(g.w - 1.001, x0 + (j + 0.5) * e - 0.5)), Y = Math.max(0, Math.min(g.h - 1.001, y0 + (i + 0.5) * e - 0.5)), a = X | 0, c = Y | 0, u = X - a, t = Y - c, w = g.w; v = (g.d[c * w + a] * (1 - u) + g.d[c * w + a + 1] * u) * (1 - t) + (g.d[(c + 1) * w + a] * (1 - u) + g.d[(c + 1) * w + a + 1] * u) * t; }
      im[i * 32 + j] = Math.max(0, Math.min(255, (v - lo) / (hi - lo) * 255));
    }
    const p = classify(m, im); let k = 0; for (let i = 1; i < 13; i++) if (p[i] > p[k]) k = i;
    out.push({ piece: NAMES[k], p: p[k], all: p });
  }
  // exactly one king each: with two, keep the surer one and use the second guess for the other
  for (const kk of [6, 12]) {
    const ks = out.filter(s => s.piece === NAMES[kk]).sort((a, c) => c.p - a.p);
    for (const s of ks.slice(1)) { let k = -1; for (let i = 0; i < 13; i++) if (i !== kk && (k < 0 || s.all[i] > s.all[k])) k = i; s.piece = NAMES[k]; s.p = 0.3; }
  }
  out.forEach((s, i) => { if (/P$/.test(s.piece) && (i < 8 || i > 55)) s.p = Math.min(s.p, 0.3); });
  return out;
}
// Squares whose colour differs from the other squares of their shade: the last move on most sites.
function highlighted(g, b) {
  const q = b.size / 8, col = [];
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const s = [];
    for (const [i, j] of [[0.08, 0.5], [0.5, 0.06], [0.92, 0.5], [0.1, 0.9], [0.9, 0.12], [0.06, 0.35], [0.94, 0.35]]) {
      const x = Math.max(0, Math.min(g.w - 1, Math.round(b.x + (f + i) * q))), y = Math.max(0, Math.min(g.h - 1, Math.round(b.y + (r + j) * q))), o = (y * g.w + x) * 4;
      s.push([g.px[o], g.px[o + 1], g.px[o + 2]]);
    }
    col.push([0, 1, 2].map(k => s.map(v => v[k]).sort((a, c) => a - c)[3]));
  }
  const out = [];
  for (const t of [0, 1]) {
    const id = col.map((_, i) => i).filter(i => ((i >> 3) + i) % 2 === t), med = [0, 1, 2].map(k => id.map(i => col[i][k]).sort((a, c) => a - c)[16]);
    for (const i of id) if (Math.hypot(col[i][0] - med[0], col[i][1] - med[1], col[i][2] - med[2]) > 32) out.push(i);
  }
  return out;
}
// Which side is at the bottom, from the rank numbers printed on the board: the 8 is clearly wider than the 1.
// Returns true (Black at the bottom), false (White) or null when the numbers cannot be read.
export function flippedByLabels(g, b) {
  const q = b.size / 8;
  if (q < 24) return null;
  for (const right of [false, true]) {
    const found = [];
    for (let r = 0; r < 8; r++) {
      const w = Math.round(q * 0.27), h = Math.round(q * 0.34), x0 = Math.round(right ? b.x + b.size - w - q * 0.015 : b.x + q * 0.015), y0 = Math.round(b.y + r * q + q * 0.015), v = new Float32Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) v[y * w + x] = g.d[Math.max(0, Math.min(g.h - 1, y0 + y)) * g.w + Math.max(0, Math.min(g.w - 1, x0 + x))];
      const bg = [...v].sort((p, s) => p - s)[v.length >> 1], seen = new Uint8Array(w * h); let best = null;
      for (const cut of [40, 24, 13]) { // strong marks first, faint numbers last
        seen.fill(0);
        for (let i = 0; i < v.length; i++) {
          if (seen[i] || Math.abs(v[i] - bg) < cut) continue;
          const st = [i]; seen[i] = 1; let a = w, c = 0, t = h, e = 0, n = 0;
          while (st.length) {
            const k = st.pop(), x = k % w, y = (k / w) | 0; n++; a = Math.min(a, x); c = Math.max(c, x); t = Math.min(t, y); e = Math.max(e, y);
            for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const z = Y * w + X; if (!seen[z] && Math.abs(v[z] - bg) >= cut) { seen[z] = 1; st.push(z); } }
          }
          const W = c - a + 1, H = e - t + 1; // a digit: whole inside the corner, taller than wide, of a sensible size
          if (a > 0 && t > 0 && c < w - 1 && e < h - 1 && H >= q * 0.09 && H <= q * 0.27 && W >= q * 0.02 && W <= H * 0.95 && n > H && (!best || H > best.H)) best = { W, H, y: t, x: a };
        }
        if (best) break;
      }
      found.push(best);
    }
    const ok = found.filter(Boolean), top = found[0], bot = found[7];
    if (ok.length < 5 || !top || !bot) continue;
    const H = ok.map(o => o.H).sort((p, s) => p - s)[ok.length >> 1], Y = ok.map(o => o.y).sort((p, s) => p - s)[ok.length >> 1];
    const like = o => Math.abs(o.H - H) <= Math.max(1.5, H * 0.2) && Math.abs(o.y - Y) <= Math.max(2, H * 0.3);
    if (ok.filter(like).length < 5 || !like(top) || !like(bot)) continue;
    const k = top.W / bot.W;
    if (k > 1.25) return false;
    if (k < 0.8) return true;
  }
  return null;
}
// Seen squares -> { map: {e4:'wP'}, unsure: ['e4'], turn: 'w'|'b'|null, flipped }
export function interpret(g, b, sq) {
  let s = 0, n = 0; // pieces normally stand nearer their own side
  sq.forEach((x, i) => { if (!x.piece) return; const w = /K$/.test(x.piece) ? 2 : 1, r = 3.5 - (i >> 3); s += (x.piece[0] === 'w' ? -r : r) * w; n += w; });
  const labels = flippedByLabels(g, b), flipped = labels !== null ? labels : n > 0 && s < 0; // the printed numbers decide; otherwise white pieces at the top
  const name = i => { const f = i % 8, r = i >> 3; return flipped ? 'hgfedcba'[f] + (r + 1) : 'abcdefgh'[f] + (8 - r); };
  const map = {}, unsure = []; sq.forEach((x, i) => { if (x.piece) map[name(i)] = x.piece; if (x.p < 0.85) unsure.push(name(i)); });
  const h = highlighted(g, b), full = h.filter(i => sq[i].piece), turn = h.length === 2 && full.length === 1 ? (sq[full[0]].piece[0] === 'w' ? 'b' : 'w') : null;
  return { map, unsure, turn, flipped, labels: labels !== null };
}
export function flipMap(map) { const o = {}; for (const k in map) o['hgfedcba'['abcdefgh'.indexOf(k[0])] + (9 - k[1])] = map[k]; return o; }
