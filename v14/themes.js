// Board themes: colours of the squares, of the coordinates on them, of the marks and of the hint arrows.
// l, d: light and dark squares; last, sel: last move and chosen piece; dot: possible moves; hint: arrow of the best move; live: arrow of the running analysis (blue if not given).
export const BOARDS = [
  { id: 'green', name: 'Green', l: '#eeeed2', d: '#769656', last: 'rgba(255,235,30,.5)', sel: 'rgba(255,215,0,.65)', hint: '#1660b8' },
  { id: 'brown', name: 'Brown', l: '#f0d9b5', d: '#b58863', last: 'rgba(155,199,0,.41)', sel: 'rgba(20,85,30,.5)', hint: '#15781b' },
  { id: 'wood', name: 'Wood', l: '#e3c193', d: '#a06a3c', last: 'rgba(255,225,60,.42)', sel: 'rgba(40,120,50,.5)', hint: '#15781b', grain: true },
  { id: 'blue', name: 'Blue', l: '#dee3e6', d: '#8ca2ad', last: 'rgba(155,199,0,.41)', sel: 'rgba(20,85,30,.5)', hint: '#15781b' },
  { id: 'ocean', name: 'Ocean', l: '#e4edf5', d: '#4d7ba3', last: 'rgba(255,225,40,.45)', sel: 'rgba(255,205,0,.6)', hint: '#15781b', live: '#15781b' },
  { id: 'purple', name: 'Purple', l: '#ece6f5', d: '#8d74b8', last: 'rgba(255,225,40,.45)', sel: 'rgba(255,205,0,.6)', hint: '#15781b' },
  { id: 'rose', name: 'Rose', l: '#fbeae4', d: '#cf7f74', last: 'rgba(255,220,40,.5)', sel: 'rgba(40,120,50,.5)', hint: '#15781b' },
  { id: 'grey', name: 'Grey', l: '#e2e2e2', d: '#8f8f8f', last: 'rgba(155,199,0,.41)', sel: 'rgba(20,85,30,.5)', hint: '#15781b' },
  { id: 'night', name: 'Night', l: '#aab4c2', d: '#56647a', last: 'rgba(255,215,40,.4)', sel: 'rgba(255,205,0,.55)', hint: '#f0a500', live: '#f0a500' },
];
export const boardById = id => BOARDS.find(b => b.id === id) || BOARDS[0];
// The whole board as one picture, so the squares keep sharp, even edges at every size.
export function boardImage(b, n = 8) {
  const u = 20, dark = [];
  for (let r = 0; r < n; r++) for (let f = 0; f < n; f++) if ((r + f) % 2) dark.push(`M${f * u} ${r * u}h${u}v${u}h-${u}z`);
  let grain = '';
  if (b.grain) for (let f = 0; f < n; f++) { // a few long wavy lines down each file
    for (let k = 0; k < 4; k++) { const x = f * u + 2.5 + k * 5 + ((f * 7 + k * 3) % 4) * .5; grain += `M${x} 0q${k % 2 ? 1.6 : -1.6} ${n * u / 4} 0 ${n * u / 2}t0 ${n * u / 2}`; }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n * u} ${n * u}"><rect width="100%" height="100%" fill="${b.l}"/><path shape-rendering="crispEdges" fill="${b.d}" d="${dark.join('')}"/>${grain ? `<path d="${grain}" fill="none" stroke="#5a3210" stroke-opacity=".16" stroke-width=".7"/>` : ''}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
const mix = (a, b, t) => '#' + [1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('');
export function applyBoard(id) {
  const b = boardById(id), st = document.documentElement.style;
  for (const [k, v] of Object.entries({ '--sq-l': b.l, '--sq-d': b.d, '--sq-img': boardImage(b), '--sq-last': b.last, '--sq-sel': b.sel,
    '--co-l': mix(b.d, '#000000', .5), '--co-d': mix(b.l, '#ffffff', .5) })) st.setProperty(k, v);
  return b;
}
// Remembered under one key that both pages (analyzer and trainer) read.
export const savedBoard = () => { try { return localStorage.getItem('sfa-board') || BOARDS[0].id; } catch (e) { return BOARDS[0].id; } };
export const saveBoard = id => { try { localStorage.setItem('sfa-board', id); } catch (e) {} };
// Look of the app around the board: dark (default), light, or whatever the device uses.
export const savedLook = () => { try { return localStorage.getItem('sfa-look') || 'dark'; } catch (e) { return 'dark'; } };
export const saveLook = v => { try { localStorage.setItem('sfa-look', v); } catch (e) {} };
export const applyLook = v => { document.documentElement.style.colorScheme = v === 'light' ? 'light' : v === 'auto' ? 'light dark' : 'dark'; };
