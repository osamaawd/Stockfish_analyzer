// "My games": studies many games in the background, shows what costs you the most, and keeps the backup.
import { Chess } from '../lib/chess.js';
import { gameAccuracy, winPercent, CLASS_INFO } from './core.js';
import { CAUSE } from './explain.js';
import { makeStudy, QUICK, DEEP } from './study.js';
import * as H from './history.js';

const KINDS = { rapid: ['Rapid', c => c === 'rapid'], blitz: ['Blitz', c => c === 'blitz'], both: ['Rapid and blitz', c => c === 'rapid' || c === 'blitz'], daily: ['Daily', c => c === 'daily'], all: ['All except bullet', c => c !== 'bullet'] };
const COUNTS = [20, 50, 100];
const pct = x => Math.round(x) + '%', many = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const date = t => (t ? new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : '');

// app: what this page needs from the analyzer (see setupMine(...) in app.js).
export function setupMine(app) {
  const { $, esc, S, store, toast } = app, page = $('mine'), body = $('mineBody');
  let games = [], cards = [], more = 20, openCause = null, who = '', fetching = '', book = null, lock = null, note = '', loaded = false, scroll = 0, upTo = 0; // upTo: end of the newest game in the running study
  const nameIn = g => (g.me === 'w' ? g.w : g.b), isOpen = () => !page.hidden, set = (k, v) => { S.set[k] = v; store.set('set', S.set); };

  // ---------- the study ----------
  function prepare(q) {
    const c = new Chess(); try { c.loadPgn(q.pgn, { strict: false }); } catch (e) { return null; }
    const hist = c.history({ verbose: true }), headers = c.getHeaders(); if (hist.length < 10) return null; // given up at once
    const moves = hist.map(app.pack), startFen = hist[0].before, me = colourOf(headers, q.who); if (!me) return null;
    return { headers, moves, startFen, me, ...app.bookInfo(book, moves, startFen) };
  }
  const colourOf = (h, name) => { const n = name.toLowerCase(); return (h.White || '').toLowerCase() === n ? 'w' : (h.Black || '').toLowerCase() === n ? 'b' : null; };
  async function finish(q, g, r) {
    const judg = [], wins = r.evals.map(winPercent);
    g.moves.forEach((m, k) => { judg[k] = app.labelOf(m, { ev: r.evals[k], best: r.best[k] }, { ev: r.evals[k + 1], pv: r.pvs[k + 1] }, g.moves[k - 1], judg[k - 1], g.isBook[k]); });
    const review = { evals: r.evals, best: r.best, pvs: r.pvs, judg, acc: gameAccuracy(wins, g.moves[0].color), opening: g.opening, depth: QUICK.depth, deep: DEEP.depth, quick: true };
    const rec = H.makeRecord({ pgn: q.pgn, headers: g.headers, startFen: g.startFen, moves: g.moves, review, me: g.me });
    const old = await H.get('games', rec.id); if (old && !old.rev.quick) return; // a full review is already here
    await H.saveGame(rec, g.moves, g.startFen); later();
  }
  const study = makeStudy({ takePool: app.takePool, givePool: app.givePool, prepare, terminal: fen => app.terminalEval(new Chess(fen)), finish, changed: st => { if (st.finished) { store.set('study', null); if (upTo) store.set('studyTo', upTo); upTo = 0; refresh(); } keepAwake(); drawStudy(); } });
  // How many engines the study may use now: none during a game review, all on this page, half of them while you do something else.
  let share = 0, paused = false;
  function tune() {
    const all = app.reviewEngines(), want = paused || app.busy() || !study.pending() ? 0 : isOpen() ? all : Math.max(1, all >> 1);
    if (!want) { study.stop(paused ? 'paused' : 'review'); share = 0; }
    else if (!study.st.on || want !== share) { study.stop(''); share = want; study.begin(want); }
    keepAwake();
  }
  // The screen stays on while the study runs and this page is open.
  async function keepAwake() {
    const want = study.st.on && isOpen() && !document.hidden;
    try {
      if (want && !lock && navigator.wakeLock) { lock = 'asked'; lock = await navigator.wakeLock.request('screen'); lock.onrelease = () => { lock = null; }; if (!study.st.on) lock.release(); }
      else if (!want && lock && lock.release) { const l = lock; lock = null; l.release(); }
    } catch (e) { lock = null; }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) keepAwake(); });

  async function begin(list, name) {
    book = book || await app.loadBook();
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
    study.add(list.map(pgn => ({ pgn, who: name }))); paused = false; tune();
  }
  // The newest n games of the chosen kind, without those that are already here. since: only games that ended later (ms).
  async function fetchGames(n, kind, since = 0) {
    const base = `${app.CDC}${encodeURIComponent(S.set.cdcUser.trim().toLowerCase())}/games/archives`, { archives = [] } = await app.cdcJson(base), found = [];
    for (const url of archives.slice(-36).reverse()) {
      const { games: g = [] } = await app.cdcJson(url), month = g.filter(x => x.rules === 'chess' && x.pgn && KINDS[kind][1](x.time_class) && (x.end_time || 0) * 1000 > since);
      found.push(...month.sort((a, b) => (b.end_time || 0) - (a.end_time || 0)));
      fetching = `Reading your games from chess.com: ${Math.min(found.length, n)} of ${n}`; drawStudy();
      if (found.length >= n || (since && month.length < g.length)) break;
    }
    upTo = found.reduce((a, x) => Math.max(a, (x.end_time || 0) * 1000), 0);
    const list = found.slice(0, n), have = new Set((await H.all('games')).map(g => g.id));
    return { found: list.length, fresh: list.filter(x => !have.has(H.gameId({ Link: x.url || '' }, []))).map(x => x.pgn) };
  }
  async function start(n, kind) {
    if (fetching || study.pending()) return;
    if (!S.set.cdcUser) { app.askUser(() => start(n, kind)); return; }
    fetching = 'Reading your games from chess.com'; note = ''; drawStudy();
    try {
      const { found, fresh } = await fetchGames(n, kind);
      fetching = '';
      if (!found) note = `No finished ${KINDS[kind][0].toLowerCase()} games found for ${S.set.cdcUser}.`;
      else if (!fresh.length) note = `Your last ${many(found, 'game')} ${found === 1 ? 'is' : 'are'} already studied.`;
      else { if (fresh.length < found) note = `${many(found - fresh.length, 'game')} of these ${found - fresh.length === 1 ? 'was' : 'were'} already here.`; store.set('study', { n, kind }); if (S.set.autoStudy === undefined) set('autoStudy', true); await begin(fresh, S.set.cdcUser.trim()); }
    } catch (e) {
      note = e.code === 404 ? `chess.com has no player named "${S.set.cdcUser}".` : e instanceof TypeError ? (app.installed() ? 'Could not reach chess.com. Check the internet connection and try again.' : 'This page cannot contact chess.com from inside claude.ai. Use the installed version, or choose a PGN file.') : e.message;
    }
    fetching = ''; drawStudy();
  }
  // After the app has opened: go on with a study that was cut off, and study the games played since then.
  async function auto() {
    if (!S.set.autoStudy || !S.set.cdcUser || fetching || study.pending()) return;
    const cut = store.get('study', null), last = +store.get('studyTo', 0) || games.reduce((a, g) => Math.max(a, g.t), 0);
    if (!cut && !last) return;
    try {
      const kind = cut && KINDS[cut.kind] ? cut.kind : KINDS[S.set.studyKind] ? S.set.studyKind : 'rapid', { fresh } = cut ? await fetchGames(COUNTS.includes(cut.n) ? cut.n : 50, kind) : await fetchGames(10, kind, last);
      fetching = ''; if (fresh.length) await begin(fresh, S.set.cdcUser.trim()); else if (cut) store.set('study', null);
    } catch (e) {}
    fetching = ''; drawStudy();
  }
  // Games from a file: the player is the chess.com name if it is in the file, or else the name that is in most of the games.
  async function fromFile(file) {
    const list = app.splitGames(await file.text()).filter(g => /\d\.\s*\S/.test(g)), names = new Map();
    for (const g of list) for (const k of ['White', 'Black']) { const n = (app.tag(g, k) || '').trim(); if (n && n !== '?') names.set(n, (names.get(n) || 0) + 1); }
    const user = (S.set.cdcUser || '').trim().toLowerCase(), [top] = [...names].sort((a, b) => b[1] - a[1]), known = [...names.keys()].find(n => n.toLowerCase() === user), name = known || (top && (top[1] > 1 || list.length === 1) ? top[0] : null);
    if (!list.length) note = 'No games found in this file.';
    else if (!name) note = 'No player is in more than one of these games, so the app cannot tell which one is you.';
    else {
      const have = new Set((await H.all('games')).map(g => g.id)), fresh = list.slice(0, 200).filter(g => { const id = H.gameId({ Link: app.tag(g, 'Link') || '' }, []); return !(id[0] === 'c' && have.has(id)); });
      note = `${many(list.length, 'game')} in the file, studied for ${name}.${list.length > 200 ? ' Only the first 200 are used.' : ''}`; await begin(fresh, name);
    }
    drawStudy();
  }

  // ---------- drawing ----------
  let timer = 0; // many games can finish quickly: draw at most every second and a half
  function later() { if (!timer) timer = setTimeout(() => { timer = 0; refresh(); }, 1500); }
  async function refresh() {
    try { [games, cards] = await Promise.all([H.all('games'), H.all('cards')]); } catch (e) { return; }
    games.sort((a, b) => b.t - a.t); loaded = true;
    const s = H.session(cards), n = s.due.length + s.fresh.length; app.badge(H.db.temporary ? 0 : n); if (isOpen()) draw();
  }
  const select = (id, label, list, val) => `<select id="${id}" aria-label="${label}">${list.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(val) ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  function drawStudy() {
    const box = $('mStudy'); if (!box || !isOpen()) return;
    const st = study.st, work = study.pending() > 0;
    if (work || fetching) {
      if (!$('mBar')) { box.innerHTML = `<h2>Studying your games</h2><div class="prog"><i id="mBar"></i></div><p class="note" id="mTxt" aria-live="off"></p><div class="row" id="mBtns" style="margin-top:10px"><button class="btn ghost" id="mPause"></button><button class="btn ghost" id="mStop">Stop</button></div><p class="note">You can use the rest of the app meanwhile. Every finished game is saved, so nothing is lost if you close it.</p>`;
        $('mPause').onclick = () => { paused = !paused; tune(); drawStudy(); };
        $('mStop').onclick = () => { study.clear(); store.set('study', null); note = `Stopped. ${many(games.length, 'game')} saved.`; draw(); }; }
      const sec = study.left(), t = sec > 90 ? `about ${Math.round(sec / 60)} minutes left` : sec > 0 ? 'about a minute left' : '';
      $('mBar').style.width = study.progress() * 100 + '%'; $('mBtns').hidden = !!fetching;
      $('mTxt').textContent = fetching ? fetching + '…' : `${st.done} of ${st.total} games` + (st.on ? (t ? ', ' + t : '') : paused ? ', paused' : st.reason === 'review' || app.busy() ? ', waiting for the game review' : '. ' + st.reason);
      $('mPause').textContent = paused ? 'Continue' : 'Pause';
      return;
    }
    const n = COUNTS.includes(S.set.studyN) ? S.set.studyN : 50, kind = KINDS[S.set.studyKind] ? S.set.studyKind : 'rapid';
    box.innerHTML = `<h2>${games.length ? 'Study more games' : 'Find out why you lose'}</h2>
      ${games.length ? '' : '<p>Stockfish goes through your last games by itself, finds every big mistake, and sorts the mistakes by their reason. Each one also becomes a training position.</p>'}
      <div class="row"><span>My last</span>${select('mN', 'Number of games', COUNTS.map(x => [x, x + ' games']), n)}${select('mKind', 'Kind of games', Object.entries(KINDS).map(([k, v]) => [k, v[0]]), kind)}<button class="btn${games.length ? ' ghost' : ''}" id="mGo">Study</button></div>
      ${note ? `<p class="note" role="status" style="font-size:14px">${esc(note)}</p>` : ''}${st.skipped && st.finished ? `<p class="note">${many(st.skipped, 'game')} left out, because ${st.skipped === 1 ? 'it was' : 'they were'} too short or could not be read.</p>` : ''}
      <p class="note">${S.set.cdcUser ? `chess.com player: <b>${esc(S.set.cdcUser)}</b>. ` : ''}<button class="lnk" id="mUser">${S.set.cdcUser ? 'Change' : 'Enter your chess.com name'}</button> · <span class="lnk file">Use a PGN file<input type="file" id="mFile" accept=".pgn,.txt,application/x-chess-pgn,text/plain" aria-label="Choose a PGN file with your games"></span></p>`;
    $('mN').onchange = e => set('studyN', +e.target.value); $('mKind').onchange = e => set('studyKind', e.target.value);
    $('mGo').onclick = () => start(+$('mN').value, $('mKind').value); $('mUser').onclick = () => app.askUser(() => { drawStudy(); });
    $('mFile').onchange = e => { const f = e.target.files[0]; if (f) fromFile(f).catch(() => { note = 'This file could not be read.'; drawStudy(); }); };
  }
  function draw() {
    if (!isOpen() || !loaded) return;
    const keep = body.scrollTop, names = [...new Set(games.map(nameIn))]; if (!names.includes(who)) who = '';
    const mine = who ? games.filter(g => nameIn(g) === who) : games, f = H.findings(mine), s = H.session(cards), today = s.due.length + s.fresh.length;
    body.innerHTML = `<div class="mc">
      ${H.db.temporary ? '<p class="mbox">This browser does not let the app save data (a private window, for example). Your games will be gone when you close it.</p>' : ''}
      <section class="mbox" id="mStudy"></section>
      ${cards.length && !H.db.temporary ? `<section class="mbox"><h2>Train your own mistakes</h2><p>${today ? `<b>${many(today, 'position')}</b> for today: ${s.due.length} to repeat, ${s.fresh.length} new.` : 'Done for today.'} ${s.learned} of ${s.total} learned.</p><div class="row"><button class="btn" id="mTrain">${today ? 'Train now' : 'Open the trainer'}</button></div></section>` : ''}
      ${mine.length ? findingsHtml(f, names) : ''}
      ${mine.length ? `<section class="mbox"><h2>Studied games</h2><div class="games mg">${mine.slice(0, more).map(g => `<button data-game="${esc(g.id)}"><b class="r${g.res === 1 ? 'w' : g.res === 0 ? 'l' : 'd'}">${g.res === 1 ? 'Won' : g.res === 0 ? 'Lost' : g.res === .5 ? 'Draw' : '–'}</b><span>${g.me === 'w' ? 'White' : 'Black'} against ${esc(g.me === 'w' ? g.b : g.w)}<small>${[date(g.t), g.op].filter(Boolean).map(esc).join(' · ')}</small></span><span class="q">${g.acc == null ? '' : g.acc.toFixed(0) + '%'}<small>${g.mist.length ? many(g.mist.length, 'mistake') : 'no mistakes'}</small></span></button>`).join('')}</div>${mine.length > more ? '<button class="btn ghost" id="mMore" style="margin-top:10px">Show more</button>' : ''}</section>` : ''}
      <section class="mbox"><h2>Backup</h2><p>Your games, training cards and settings are saved only in this browser. Keep a backup file, so that you can bring everything back or move it to another device.</p>
        <div class="row">${games.length || cards.length ? '<button class="btn ghost" id="mSave">Save backup file</button>' : ''}<span class="btn ghost file">Restore from file<input type="file" id="mLoad" accept=".json,application/json" aria-label="Choose a backup file"></span>${games.length ? '<button class="btn ghost" id="mWipe">Delete all</button>' : ''}</div>
        <p class="note" id="mSaved">${S.set.savedAt ? `Last backup: ${date(S.set.savedAt)}.` : games.length ? 'No backup saved yet.' : ''}</p>
        ${games.length ? `<label class="chk"><input type="checkbox" id="mAuto"${S.set.autoStudy ? ' checked' : ''}> Study my new chess.com games by itself while the app is open</label>` : ''}</section></div>`;
    body.scrollTop = keep; drawStudy(); wire();
  }
  function findingsHtml(f, names) {
    const top = f.causes[0], max = top ? top.cost : 1, worst = f.phases.filter(p => p.moves >= 40).sort((a, b) => b.rate - a.rate)[0], peak = Math.max(...f.phases.map(p => p.rate), 1);
    const row = c => `<div class="cs${openCause === c.key ? ' on' : ''}"><button data-c="${c.key}" aria-expanded="${openCause === c.key}"><span>${esc(CAUSE[c.key].name)}</span><b>${c.n}</b><i><u style="width:${(c.cost / max * 100).toFixed(1)}%"></u></i></button>${openCause === c.key ? causeHtml(c) : ''}</div>`;
    return `<section class="mbox"><h2>What costs you the most</h2>
      ${names.length > 1 ? `<div class="row" style="margin-bottom:8px">${select('mWho', 'Player', [['', 'All players'], ...names.map(n => [n, n])], who)}</div>` : ''}
      <p>${many(f.games, 'game')}, ${many(f.mistakes, 'big mistake')}${f.mistakes ? `: ${(f.mistakes / f.games).toFixed(1)} in every game` : ''}. ${f.won} won, ${f.drawn} drawn, ${f.lost} lost.${f.acc != null ? ` Average accuracy ${f.acc.toFixed(0)}%.` : ''}</p>
      ${f.slipped ? `<p><b>${many(f.slipped, 'game')}</b> slipped away: you had a winning position and did not win.</p>` : ''}
      ${f.clock ? `<p><b>${many(f.clock, 'game')}</b> lost on time${f.clockGood ? `, and in ${f.clockGood} of them your position was equal or better` : ''}.</p>` : ''}
      ${top ? `<div class="css">${f.causes.map(row).join('')}</div><p class="note">The bar shows how much winning chance each reason cost you in total; the number is how often it happened. Tap a reason to see examples.${f.far > 2 ? ` In ${f.far} of the mistakes, the piece that hit you came from far away.` : ''}</p>` : '<p>No big mistakes in these games. Well played.</p>'}</section>
      ${f.mistakes ? `<section class="mbox"><h2>When it happens</h2>${f.phases.filter(p => p.moves).map(p => `<div class="ph"><span>${p.name}</span><i><u style="width:${(p.rate / peak * 100).toFixed(1)}%"></u></i><b>${p.rate.toFixed(1)}</b></div>`).join('')}<p class="note">Big mistakes per 100 of your moves.${worst ? ` The hardest part for you: <b>${worst.name.toLowerCase()}</b>.` : ''}</p></section>` : ''}`;
  }
  function causeHtml(c) {
    const n = H.db.temporary ? 0 : cards.filter(x => x.cause === c.key).length;
    return `<div class="ex"><p>${esc(CAUSE[c.key].tip)}</p>${c.far ? `<p class="note">${c.far} of ${c.n} came from a piece far away.</p>` : ''}<div class="games">${c.items.slice(0, 6).map(x => `<button data-game="${esc(x.g.id)}" data-ply="${x.k + 1}"><b style="color:${CLASS_INFO[x.lab].color}">Move ${Math.floor((x.k + (x.g.start === 'b' ? 1 : 0)) / 2) + 1}</b> against ${esc(x.g.me === 'w' ? x.g.b : x.g.w)}<small>Winning chance ${pct(x.w0)} → ${pct(x.w1)}${x.g.t ? ' · ' + date(x.g.t) : ''}</small></button>`).join('')}</div>${n ? `<button class="btn" data-train="${c.key}">Train these (${n})</button>` : ''}</div>`;
  }
  function wire() {
    const on = (id, f, ev = 'onclick') => { if ($(id)) $(id)[ev] = f; };
    on('mTrain', () => train('')); on('mMore', () => { more += 40; draw(); });
    on('mWho', e => { who = e.target.value; draw(); }, 'onchange'); on('mAuto', e => set('autoStudy', e.target.checked), 'onchange');
    on('mSave', save); on('mLoad', e => { const f = e.target.files[0]; e.target.value = ''; if (f) restore(f); }, 'onchange');
    let sure = false; on('mWipe', async e => {
      if (!sure) { sure = true; e.target.textContent = 'Tap again to delete all games and cards'; setTimeout(() => { sure = false; if (e.target.isConnected) e.target.textContent = 'Delete all'; }, 4000); return; }
      study.clear(); store.set('study', null); await H.clear(); note = ''; refresh(); toast('Everything deleted');
    });
  }
  body.onclick = async e => {
    const c = e.target.closest('[data-c]'), g = e.target.closest('[data-game]'), t = e.target.closest('[data-train]');
    if (c) { openCause = openCause === c.dataset.c ? null : c.dataset.c; draw(); const b = body.querySelector(`[data-c="${c.dataset.c}"]`); if (b) b.focus({ preventScroll: true }); }
    else if (t) train(t.dataset.train);
    else if (g) openGame(g.dataset.game, +g.dataset.ply || 0, true);
  };
  async function openGame(id, ply, back) {
    const rec = await H.get('games', id).catch(() => null);
    if (!rec) { toast('This game is not saved any more'); return; }
    close(); app.openStored(rec, ply, back);
  }
  const train = cause => { close(); app.train(cause, true); };

  // ---------- backup ----------
  async function save() {
    const text = await H.makeBackup(), url = URL.createObjectURL(new Blob([text], { type: 'application/json' })), a = document.createElement('a');
    a.href = url; a.download = `chess-backup-${new Date().toLocaleDateString('sv')}.json`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    set('savedAt', Date.now()); $('mSaved').textContent = `Backup file saved to your downloads (${(text.length / 1048576).toFixed(1)} MB).${app.installed() ? '' : ' If no file appears, use the installed version: claude.ai can block downloads.'}`;
  }
  async function restore(file) {
    try {
      const b = H.readBackup(await file.text()), n = await H.mergeBackup(b), again = app.takeSettings(b.settings);
      note = ''; await refresh();
      toast(`Restored: ${many(n.games, 'new game')}, ${many(n.cards, 'card')}${b.skipped ? `. ${b.skipped} damaged entries left out` : ''}`);
      if (again) setTimeout(() => location.reload(), 2200); // the settings of the backup are used after a fresh start
    } catch (e) { toast(e.message || 'This file could not be read'); }
  }

  // ---------- open and close ----------
  function open() { if (isOpen()) return; page.hidden = false; document.body.style.overflow = 'hidden'; app.opened(); if (loaded) draw(); body.scrollTop = scroll; refresh(); tune(); }
  function close() { if (!isOpen()) return; scroll = body.scrollTop; page.hidden = true; document.body.style.overflow = ''; tune(); app.closed(); }
  $('mineBack').onclick = close;
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && isOpen() && $('userDlg').hidden) close(); });
  return {
    open, close, isOpen, tune, refresh, auto, openGame, study,
    // A normal review goes into the history too, when the app knows which player is you.
    async saveReview(pgn, headers, startFen, moves, review, me) {
      if (!me || moves.length < 10) return;
      try { await H.saveGame(H.makeRecord({ pgn, headers, startFen, moves, review, me }), moves, startFen); later(); } catch (e) {}
    },
  };
}
