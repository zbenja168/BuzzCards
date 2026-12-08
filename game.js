// Brick Buzz — game logic.
// Card data shape: { id, title, brick_id, brick_title, week, type, buzzwords:[8] }
// One brick contributes 1..N cards. Selection happens at the brick level.

const TYPES = ['disease', 'physiology', 'anatomy', 'drug', 'lab', 'imaging'];
const TYPE_LABEL = {
  disease:    'Diseases',
  physiology: 'Physiology',
  anatomy:    'Anatomy',
  drug:       'Drugs',
  lab:        'Labs',
  imaging:    'Imaging',
};
// Per-type "suit" symbol that appears in card corners + as a faded center watermark.
const TYPE_SYMBOL = {
  disease:    '♥',
  drug:       '♣',
  anatomy:    '♠',
  physiology: '♦',
  lab:        '★',
  imaging:    '◐',
};
// --- Money ---
// You buy in for $100. Each round an ante goes on the bet circle; raise it any
// time before you play a card. A right pick pays bet x odds, where the odds
// fall with every clue you've seen; each unneeded draw (target was already in
// your hand) shaves the odds at payout. A wrong pick or running out of clues
// loses the bet. $0 = busted.
const BUY_IN    = 100;
const ANTE      = 10;
const ODDS      = [1.5, 1.2, 0.9, 0.6, 0.4, 0.25, 0.15, 0.1];   // by clues seen (1st, 2nd, ...)
const DRAW_CUT  = 0.1;    // odds lost per unneeded draw
const MIN_ODDS  = 0.05;
const DENOMS    = [25000000, 5000000, 1000000, 500000, 100000, 25000, 5000, 1000, 500, 100, 25, 5, 1];
const LB_API    = 'https://activetransport.app/api/study-tools/buzz-leaderboard';
const LB_MIN_CARDS = 15;
const WALLET_API = 'https://activetransport.app/api/study-tools/buzz-wallet';

const state = {
  courses: [],               // [{id, name, cards}] from data/courses.json
  courseOrder: [],           // course ids in manifest order
  allCards: [],              // flat list of all cards (tagged with .course/.courseName)
  bricks: [],                // [{key, id, course, title, type, week, cards:[...]}], one per brick
  selectedBrickIds: new Set(),// holds composite brick keys ("course:brick_id")
  typeFilter: new Set(TYPES),
  handMode: 'decoys',        // 'decoys' | 'siblings' | 'random'
  expandedCourses: new Set(),// course ids opened in the select screen
  expandedWeeks: new Set(),  // "course:week" keys opened in the select screen
  history: [],               // past round outcomes for review; persists across games this page-session
  game: null,
};

// ---------- bootstrap ----------

// ?c=<course id> gives each course its own Brick Buzz (BOOM Brick Buzz, ...).
// Without it the page offers a course picker, plus a mixed game across all.
const COURSE_PARAM = new URLSearchParams(location.search).get('c');
// "Play with chips" switch: off = no betting, just name the cards.
const CHIPS_KEY = 'brickbuzz-chips';
function chipsPref() { try { return localStorage.getItem(CHIPS_KEY) !== '0'; } catch (e) { return true; } }
function setChipsPref(on) {
  try { localStorage.setItem(CHIPS_KEY, on ? '1' : '0'); } catch (e) { /* ignore */ }
  renderChipsToggles();
}
function renderChipsToggles() {
  const on = chipsPref();
  document.querySelectorAll('.chips-toggle input').forEach(i => { i.checked = on; });
  document.body.classList.toggle('pref-no-chips', !on);
}
if (new URLSearchParams(location.search).has('bbdebug')) window.__bb = state;   // play-test hook

document.addEventListener('DOMContentLoaded', async () => {
  const manifest = await loadCourses();
  const only = manifest.find(c => c.id === COURSE_PARAM);
  state.courses = only ? [only] : manifest;
  if (only) state.expandedCourses.add(only.id);
  renderTitle(only, manifest);
  state.allCards = await loadAllCourseCards(state.courses);
  state.bricks = groupByBrick(state.allCards);
  state.selectedBrickIds = new Set(state.bricks.map(b => b.key));
  state.courseOrder = state.courses.map(c => c.id);
  if (!only) renderCoursePicker(manifest);
  renderSelectScreen();
  wireButtons();
  renderContinue();
  syncWalletOnLoad();
});

function renderTitle(only) {
  const name = only ? (only.short || only.name) : '';
  byId('title-eyebrow').textContent = only ? `a ${name} buzzword card game` : 'a buzzword card game';
  if (only) document.title = `${name} Brick Buzz · Active Transport`;
  byId('btn-start').textContent = only ? 'Pick your bricks →' : 'Mix courses →';
  byId('other-courses').classList.toggle('hidden', !only);
}

// One link per course whose deck loaded; the mixed game stays on the button above.
function renderCoursePicker(manifest) {
  const loaded = new Set(state.allCards.map(c => c.course));
  const list = byId('course-list');
  list.innerHTML = '';
  for (const co of manifest) {
    if (!loaded.has(co.id)) continue;
    const n = state.allCards.filter(c => c.course === co.id).length;
    const a = el('a', { class: 'course-link', href: `?c=${encodeURIComponent(co.id)}` });
    a.append(el('span', { class: 'course-link-name' }, co.short || co.name),
             el('span', { class: 'course-link-meta' }, `${n} cards`));
    list.append(a);
  }
  const pick = byId('course-pick');
  pick.classList.remove('hidden', 'mt-10');
  pick.classList.add('mb-8');
  byId('btn-start').before(pick);   // courses first; mixing them is the secondary choice
}

// A brick is uniquely keyed by course + brick_id (brick numbers repeat across courses).
function groupByBrick(cards) {
  const byKey = new Map();
  for (const c of cards) {
    const key = `${c.course}:${c.brick_id}`;
    if (!byKey.has(key)) {
      byKey.set(key, {
        key,
        id: c.brick_id,
        course: c.course,
        courseName: c.courseName,
        title: c.brick_title,
        type: c.type,
        week: c.week,        // may be undefined for courses without weeks
        cards: [],
      });
    }
    byKey.get(key).cards.push(c);
  }
  return [...byKey.values()];
}

// Load the course manifest. Falls back to a single legacy course if absent.
async function loadCourses() {
  try {
    const res = await fetch('data/courses.json');
    if (!res.ok) throw new Error('courses.json fetch failed');
    const courses = await res.json();
    if (Array.isArray(courses) && courses.length) return courses;
    throw new Error('empty courses.json');
  } catch (e) {
    console.warn('No courses.json — falling back to single legacy course', e);
    return [{ id: 'renal', name: 'Renal & Urinary System', cards: 'data/cards.json' }];
  }
}

// Load every course's cards.json, tagging each card with its course id + name.
// A course whose cards file is missing (e.g. still being built) is skipped.
async function loadAllCourseCards(courses) {
  const all = [];
  for (const co of courses) {
    try {
      const res = await fetch(co.cards);
      if (!res.ok) throw new Error('fetch failed: ' + co.cards);
      const cards = await res.json();
      for (const c of cards) { c.course = co.id; c.courseName = co.name; }
      all.push(...cards);
    } catch (e) {
      console.warn('Could not load course cards:', co.id, e);
    }
  }
  return all.length ? all : STUB_CARDS;
}

function wireButtons() {
  byId('btn-start').onclick     = () => show('select');
  byId('btn-deal').onclick      = startGame;
  byId('btn-select-all').onclick  = () => { state.bricks.forEach(b => state.selectedBrickIds.add(b.key)); renderSelectScreen(); };
  byId('btn-select-none').onclick = () => { state.selectedBrickIds.clear(); renderSelectScreen(); };
  byId('btn-quit').onclick      = quitToMenu;
  byId('btn-cashout').onclick   = cashOut;
  byId('btn-replay').onclick    = () => show('select');
  byId('btn-continue').onclick  = continueGame;
  document.querySelectorAll('.chips-toggle input').forEach(i => i.addEventListener('change', () => setChipsPref(i.checked)));
  renderChipsToggles();
  byId('btn-revive').onclick    = reviveGame;
  byId('chip-rack').addEventListener('click', e => {
    const col = e.target.closest('.rack-col');
    if (col) raiseBet(parseInt(col.dataset.d, 10), col);
  });
  byId('bet-spot').onclick      = pullBackBet;
  byId('btn-allin').onclick     = allIn;
  byId('btn-leaderboard').onclick      = () => openLeaderboard('wallet');
  byId('btn-leaderboard-over').onclick = () => openLeaderboard('wallet');
  document.querySelectorAll('.lb-tab').forEach(t => { t.onclick = () => openLeaderboard(t.dataset.tab); });
  byId('btn-close-lb').onclick  = closeLeaderboard;
  byId('lb-backdrop').onclick   = closeLeaderboard;
  byId('hand-size').addEventListener('input', renderSelectScreen);
  byId('hand-mode').addEventListener('change', e => { state.handMode = e.target.value; });
  byId('clue-deck').onclick     = () => onClueDeckClick();
  byId('extras-deck').onclick   = () => onExtrasDeckClick();
  byId('btn-history').onclick      = openHistory;
  byId('btn-history-over').onclick = openHistory;
  byId('btn-close-history').onclick = closeHistory;
  byId('history-backdrop').onclick  = closeHistory;
  byId('btn-sound').onclick     = () => { sfx.toggleMute(); sfx.click(); };

  // Click-to-enlarge for image clue cards (anywhere they appear: clue pile,
  // history modal thumbnails). Also tap-to-fan the clue pile (mainly for touch
  // devices where :hover doesn't fire). All delegated so it works for
  // dynamically-added cards.
  document.addEventListener('click', e => {
    const clueCard = e.target.closest('.clue-card.has-image');
    if (clueCard) {
      const img = clueCard.querySelector('.clue-image');
      if (img && img.src) openImageLightbox(img.src);
      return;
    }
    const historyChip = e.target.closest('.history-buzzword.is-image');
    if (historyChip) {
      const img = historyChip.querySelector('img');
      if (img && img.src) openImageLightbox(img.src);
      return;
    }
    // Tap inside the clue pile toggles the fan; tap anywhere else collapses it.
    const pile = byId('clue-pile');
    if (!pile) return;
    if (e.target.closest('#clue-pile')) {
      pile.classList.toggle('fanned');
    } else if (pile.classList.contains('fanned')) {
      pile.classList.remove('fanned');
    }
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (byId('image-lightbox')) closeImageLightbox();
    else if (!byId('history-modal').classList.contains('hidden')) closeHistory();
    else if (!byId('lb-modal').classList.contains('hidden')) closeLeaderboard();
  });
  // Leaving mid-game (closing the tab, navigating away) keeps the game.
  window.addEventListener('pagehide', () => {
    const g = state.game;
    if (g && !g.endReason && g.target) saveGame(g.bank + g.bet);
    pushWallet(true);
  });
  // Initial sound button glyph
  byId('btn-sound').textContent = sfx.muted ? '🔇' : '🔊';
}

// ============= SOUND EFFECTS ====================================================
// Synthesized via Web Audio API. AudioContext is created lazily on first user gesture.

const sfx = {
  ctx: null,
  muted: localStorage.getItem('sfxMuted') === '1',
  master: null,
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.4;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return true;
  },
  toggleMute() {
    this.muted = !this.muted;
    localStorage.setItem('sfxMuted', this.muted ? '1' : '0');
    const btn = byId('btn-sound');
    if (btn) btn.textContent = this.muted ? '🔇' : '🔊';
  },
  _osc(freq, type, attack, hold, release, gain = 0.18, freqEnd = null) {
    if (this.muted || !this.ensure()) return;
    const t0 = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    if (freqEnd != null) o.frequency.exponentialRampToValueAtTime(Math.max(0.01, freqEnd), t0 + attack + hold + release);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + attack);
    g.gain.setValueAtTime(gain, t0 + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + attack + hold + release);
    o.connect(g).connect(this.master);
    o.start(t0);
    o.stop(t0 + attack + hold + release + 0.02);
  },
  // Soft noise burst with a smooth quadratic decay + optional filter sweep, used by
  // card-flip/click/shuffle. Lower-pitched and quieter than a raw highpass hiss.
  _swoosh({ dur = 0.12, filter = 'lowpass', f0 = 2200, f1 = 500, q = 0.7, gain = 0.09, fadeIn = 0.01 }) {
    if (this.muted || !this.ensure()) return;
    const t0 = this.ctx.currentTime;
    const sr = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, Math.max(1, sr * dur), sr);
    const d = buf.getChannelData(0);
    const fadeInSamples = Math.max(1, fadeIn * sr);
    for (let i = 0; i < d.length; i++) {
      const t = i / d.length;
      const attack = Math.min(1, i / fadeInSamples);     // smooth attack
      const decay = Math.pow(1 - t, 1.8);                 // quadratic-ish decay
      d[i] = (Math.random() * 2 - 1) * attack * decay;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = filter; filt.Q.value = q;
    filt.frequency.setValueAtTime(f0, t0);
    filt.frequency.exponentialRampToValueAtTime(Math.max(50, f1), t0 + dur);
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(filt).connect(g).connect(this.master);
    src.start(t0);
  },
  click()    { this._swoosh({ dur: 0.06, filter: 'bandpass', f0: 1800, f1: 1800, q: 4,   gain: 0.18 }); },
  flip()     { this._swoosh({ dur: 0.14, filter: 'lowpass',  f0: 2800, f1: 700,  q: 0.7, gain: 0.12 }); },
  wrong()    { this._osc(200, 'triangle', 0.006, 0.05, 0.22, 0.16, 105); },
  coin()     { this._osc(1320, 'sine', 0.002, 0.02, 0.18, 0.16); setTimeout(() => this._osc(1760, 'sine', 0.002, 0.02, 0.18, 0.12), 50); },
  // Clay chip clack: two very short bright noise ticks.
  chip()     {
    this._swoosh({ dur: 0.035, filter: 'bandpass', f0: 3600, f1: 2600, q: 2.5, gain: 0.32, fadeIn: 0.001 });
    setTimeout(() => this._swoosh({ dur: 0.03, filter: 'bandpass', f0: 4200, f1: 3000, q: 3, gain: 0.2, fadeIn: 0.001 }), 28);
  },
  chips(n = 5) { for (let i = 0; i < n; i++) setTimeout(() => this.chip(), i * 55 + Math.random() * 25); },
  lose()     { this._osc(330, 'triangle', 0.005, 0.06, 0.35, 0.14, 165); },
  shuffle()  { for (let i = 0; i < 3; i++) setTimeout(() => this._swoosh({ dur: 0.11, filter: 'lowpass', f0: 2200, f1: 550, q: 0.7, gain: 0.09 }), i * 75); },
  celebrate() {
    // Quick C major arpeggio with a sparkle on top
    const notes = [523.25, 659.25, 784.0, 1046.5];
    notes.forEach((f, i) => setTimeout(() => this._osc(f, 'triangle', 0.005, 0.04, 0.55, 0.22), i * 75));
    setTimeout(() => this._osc(1568.0, 'sine', 0.002, 0.05, 0.7, 0.16), 320);
  },
};

function openHistory() {
  renderHistory();
  byId('history-modal').classList.remove('hidden');
}
function closeHistory() {
  byId('history-modal').classList.add('hidden');
}
function renderHistory() {
  const listEl = byId('history-list');
  listEl.innerHTML = '';
  if (state.history.length === 0) {
    listEl.append(el('div', { class: 'history-empty' }, 'No rounds played yet.'));
    return;
  }
  // Most recent first.
  for (let i = state.history.length - 1; i >= 0; i--) {
    const entry = state.history[i];
    const card = el('div', { class: 'history-entry ' + entry.result });
    // Header row
    const head = el('div', { class: 'history-entry-head' });
    head.append(
      el('div', { class: 'history-entry-title' }, entry.target.title),
      el('div', { class: 'history-entry-meta' },
        entry.result === 'correct' ? '✓ solved' : '✕ exhausted',
        ` · ${entry.cluesUsed}/${entry.totalClues} clue${entry.cluesUsed === 1 ? '' : 's'} used`,
        typeof entry.net === 'number'
          ? el('span', { class: 'history-net ' + (entry.net >= 0 ? 'up' : 'down') },
              ` · ${entry.net >= 0 ? '+' : '−'}${money(Math.abs(entry.net))}`)
          : null),
    );
    card.append(head);
    // Brick lineage (if it differs from the entity title)
    if (entry.target.brick_title && entry.target.brick_title !== entry.target.title) {
      card.append(el('div', { class: 'history-entry-brick' }, `From: ${entry.target.brick_title}`));
    }
    // Buzzword chips — first cluesUsed were seen during play, rest were dealt at round-end
    const chips = el('div', { class: 'history-buzzwords' });
    entry.shuffledClues.forEach((b, idx) => {
      const cls = 'history-buzzword' + (idx < entry.cluesUsed ? ' seen' : '');
      if (isImageClue(b)) {
        chips.append(el('span', { class: cls + ' is-image' },
          el('img', { src: b.img, alt: 'visual clue' })
        ));
      } else {
        chips.append(el('span', { class: cls }, b));
      }
    });
    card.append(chips);
    listEl.append(card);
  }
}

function onClueDeckClick() {
  const g = state.game;
  if (chipBusy) return afterChips(onClueDeckClick);
  if (!g || !g.target || g.animating) return;
  sfx.flip();
  revealNextClue('voluntary');
}

function onExtrasDeckClick() {
  const g = state.game;
  if (chipBusy) return afterChips(onExtrasDeckClick);
  if (!g || !g.target || g.animating) return;
  if (g.extras.length === 0) return;
  // Pop next extra and merge into the player's hand. Draws are free during the round —
  // but each draw retroactively counts as a miss if the target was already in the hand
  // when the round started. We apply that penalty at round-end (correct play or exhaust).
  const drawn = g.extras.shift();
  g.hand.push(drawn);
  g.justDrewExtraId = drawn.id;  // flag for animation in renderGame
  sfx.flip();
  renderGame();
}

// ---------- screens ----------

function show(name) {
  // At the table (and its end screen) the course illustration and promo step
  // aside so the whole game fits the window.
  document.body.classList.toggle('at-table', name === 'game' || name === 'over');
  document.querySelectorAll('.screen').forEach(s => s.classList.add('hidden'));
  byId('screen-' + name).classList.remove('hidden');
  byId('screen-' + name).classList.remove('screen'); void byId('screen-' + name).offsetWidth; byId('screen-' + name).classList.add('screen');
  if (name === 'game' || name === 'over') window.scrollTo(0, 0);
  if (name === 'game') fitTable();
  if (name === 'over') fitOver();
}

// The end-of-game panel scales to the window the same way.
function fitOver() {
  const panel = document.querySelector('#screen-over > div');
  if (!panel || byId('screen-over').classList.contains('hidden')) return;
  panel.style.zoom = '';
  if (window.innerWidth <= 640) return;
  const avail = window.innerHeight - byId('screen-over').getBoundingClientRect().top - 24;
  const z = Math.max(0.55, Math.min(1, avail / panel.offsetHeight));
  if (z < 0.995) panel.style.zoom = z.toFixed(3);
}

// Scale the table down (never up) so the clue cards, chips and hand all fit
// the window height without zooming the browser. Phones scroll instead.
function fitTable() {
  const fit = byId('game-fit');
  if (!fit || byId('screen-game').classList.contains('hidden')) return;
  fit.style.zoom = '';
  if (window.innerWidth <= 640) return;
  const top = fit.getBoundingClientRect().top + window.scrollY;
  const avail = window.innerHeight - top - 16;
  const need = fit.scrollHeight;
  const z = Math.max(0.55, Math.min(1, avail / need, (window.innerWidth - 24) / Math.max(1, fit.scrollWidth)));
  if (z < 0.995) fit.style.zoom = z.toFixed(3);
}
// Elements inside the scaled table move in its own (scaled) pixels.
function tableZoom() { return parseFloat(byId('game-fit').style.zoom) || 1; }
window.addEventListener('resize', () => { clearTimeout(fitTable._t); fitTable._t = setTimeout(() => { fitTable(); fitOver(); }, 120); });

// ---------- select screen ----------

function renderSelectScreen() {
  // type filter pills (counts: number of cards of this type)
  const tf = byId('type-filters');
  tf.innerHTML = '';
  for (const t of TYPES) {
    const count = state.allCards.filter(c => c.type === t).length;
    if (!count) continue;
    const pill = el('button', { class: 'pill ' + (state.typeFilter.has(t) ? 'active' : '') }, `${TYPE_LABEL[t]} · ${count}`);
    pill.onclick = () => {
      state.typeFilter.has(t) ? state.typeFilter.delete(t) : state.typeFilter.add(t);
      renderSelectScreen();
    };
    tf.append(pill);
  }

  // Bricks grouped by course (top level), then by week within a course if that
  // course's bricks carry week numbers (renal), else a flat brick list (boom).
  const grid = byId('brick-grid');
  grid.innerHTML = '';
  const visible = state.bricks.filter(b => state.typeFilter.has(b.type));

  const byCourse = new Map();
  for (const b of visible) {
    if (!byCourse.has(b.course)) byCourse.set(b.course, []);
    byCourse.get(b.course).push(b);
  }
  // Render courses in manifest order, then any leftovers.
  const order = [...state.courseOrder, ...[...byCourse.keys()].filter(c => !state.courseOrder.includes(c))];
  for (const courseId of order) {
    if (!byCourse.has(courseId)) continue;
    grid.append(renderCourseSection(courseId, byCourse.get(courseId)));
  }

  // counter shows total CARDS from selected, visible bricks
  const selectedCardCount = visible
    .filter(b => state.selectedBrickIds.has(b.key))
    .reduce((sum, b) => sum + b.cards.length, 0);
  byId('selected-count').textContent = selectedCardCount;
  byId('btn-deal').disabled = selectedCardCount < parseInt(byId('hand-size').value, 10);
}

// One collapsible course panel. Inside: week sub-sections if the course has
// weeks, otherwise brick tiles directly.
function renderCourseSection(courseId, bricks) {
  const expanded     = state.expandedCourses.has(courseId);
  const courseName   = bricks[0].courseName || courseId;
  const totalCards   = bricks.reduce((s, b) => s + b.cards.length, 0);
  const selectedHere = bricks.filter(b => state.selectedBrickIds.has(b.key)).length;
  const allSelected  = selectedHere === bricks.length;

  const section = el('div', { class: 'course-section' + (expanded ? ' expanded' : '') });

  const header = el('div', { class: 'course-header' });
  header.append(
    el('span', { class: 'week-chevron' }, '▾'),
    el('span', { class: 'course-title' }, courseName),
    el('span', { class: 'week-meta' }, `${selectedHere}/${bricks.length} bricks · ${totalCards} cards`),
  );
  const selAll = el('button', { class: 'week-select-all', type: 'button' },
    allSelected ? 'Clear course' : 'All in course');
  selAll.onclick = (e) => {
    e.stopPropagation();
    if (allSelected) bricks.forEach(b => state.selectedBrickIds.delete(b.key));
    else             bricks.forEach(b => state.selectedBrickIds.add(b.key));
    renderSelectScreen();
  };
  header.append(selAll);
  header.onclick = () => {
    if (state.expandedCourses.has(courseId)) state.expandedCourses.delete(courseId);
    else                                      state.expandedCourses.add(courseId);
    section.classList.toggle('expanded');
  };

  const body = el('div', { class: 'course-body' });
  const hasWeeks = bricks.some(b => b.week != null && b.week !== '');
  if (hasWeeks) {
    const byWeek = new Map();
    for (const b of bricks) {
      const wk = b.week != null ? b.week : 0;
      if (!byWeek.has(wk)) byWeek.set(wk, []);
      byWeek.get(wk).push(b);
    }
    const weeks = [...byWeek.keys()].sort((a, b) => a - b);
    for (const wk of weeks) body.append(renderWeekSection(courseId, wk, byWeek.get(wk)));
  } else {
    const tiles = el('div', { class: 'course-tiles' });
    for (const b of bricks) tiles.append(renderBrickTile(b));
    body.append(tiles);
  }

  section.append(header, body);
  return section;
}

// One collapsible week panel — header bar + an expanding grid of brick tiles.
// Week expansion is keyed by "course:week" so weeks don't collide across courses.
function renderWeekSection(courseId, week, bricks) {
  const wkKey        = `${courseId}:${week}`;
  const expanded     = state.expandedWeeks.has(wkKey);
  const totalCards   = bricks.reduce((s, b) => s + b.cards.length, 0);
  const selectedHere = bricks.filter(b => state.selectedBrickIds.has(b.key)).length;
  const allSelected  = selectedHere === bricks.length;

  const section = el('div', { class: 'week-section' + (expanded ? ' expanded' : '') });

  // ---- header ----
  const header = el('div', { class: 'week-header' });
  header.append(
    el('span', { class: 'week-chevron' }, '▾'),
    el('span', { class: 'week-title' }, `Week ${week}`),
    el('span', { class: 'week-meta' },
      `${selectedHere}/${bricks.length} bricks · ${totalCards} cards`),
  );
  const selAll = el('button', { class: 'week-select-all', type: 'button' },
    allSelected ? 'Clear week' : 'All in week');
  selAll.onclick = (e) => {
    e.stopPropagation();
    if (allSelected) bricks.forEach(b => state.selectedBrickIds.delete(b.key));
    else             bricks.forEach(b => state.selectedBrickIds.add(b.key));
    renderSelectScreen();
  };
  header.append(selAll);
  header.onclick = () => {
    if (state.expandedWeeks.has(wkKey)) state.expandedWeeks.delete(wkKey);
    else                                 state.expandedWeeks.add(wkKey);
    section.classList.toggle('expanded');
  };

  // ---- body (brick tiles) ----
  const body = el('div', { class: 'week-body' });
  for (const b of bricks) body.append(renderBrickTile(b));

  section.append(header, body);
  return section;
}

function renderBrickTile(b) {
  const checked = state.selectedBrickIds.has(b.key);
  const tile = el('label', { class: 'tile' + (checked ? ' selected' : '') });
  const cb = el('input', { type: 'checkbox' });
  cb.checked = checked;
  cb.onchange = () => {
    cb.checked ? state.selectedBrickIds.add(b.key) : state.selectedBrickIds.delete(b.key);
    renderSelectScreen();
  };
  const body = el('div', { class: 'flex-1 min-w-0' });
  body.append(
    el('div', { class: 'font-medium leading-snug' }, b.title),
    el('div', { class: 'text-[10px] uppercase tracking-wider text-ink-500 mt-1' },
      `${TYPE_LABEL[b.type] || b.type} · ${b.cards.length} card${b.cards.length === 1 ? '' : 's'}`),
  );
  tile.append(cb, body);
  return tile;
}

// ---------- game loop ----------

function startGame() {
  const handSize = clamp(parseInt(byId('hand-size').value, 10) || 5, 3, 10);
  const pool = state.bricks
    .filter(b => state.selectedBrickIds.has(b.key) && state.typeFilter.has(b.type))
    .flatMap(b => b.cards.map(c => ({ ...c })));
  if (pool.length < handSize) return;

  const chips = chipsPref();
  const rebought = chips && rebuyIfBroke();
  clearSave();
  state.history = [];
  state.game = newGameState(pool, handSize, new Set(), { chips });
  state.game.startBank = wallet.bank;
  beginTable(rebought ? 'rebuy' : wallet.fresh ? 'new' : 'bankroll');
}

function newGameState(pool, handSize, usedTargetIds, saved) {
  return {
    pool,                       // universe of cards for this session (no mutation)
    usedTargetIds,              // targets already played this game (correct or exhausted)
    handSize,                   // per-round
    handMode: state.handMode,
    hand: [],
    extras: [],
    target: null,
    revealed: [],
    shuffledClues: [],
    bank: 0,                    // chips in front of the player (not on the bet)
    bet: 0,                     // chips on the bet circle
    rackCount: {},              // the rack's chips, count per denomination
    betChips: [],               // the bet stack, bottom to top
    revives: saved.revives || 0, // times this game was resumed after busting
    ante: 0,                    // this round's minimum bet
    roundNet: 0,
    cardsPlayed: saved.cardsPlayed || 0,
    wins: saved.wins || 0,
    best: saved.best || 0,      // biggest single win
    startBank: wallet.bank,
    chips: saved.chips !== false,   // false = played without betting
    cluesToSolve: saved.cluesToSolve || 0, // total clues seen on right picks
    wrongThisRound: new Set(),
    animating: true,
    posted: false,
  };
}

// Clear the table, drop the player's chips on it (buy-in or a resumed game),
// then deal the first round.
function beginTable(mode, amount) {
  const g = state.game;
  byId('hand').innerHTML = '';
  byId('clue-pile').innerHTML = '';
  byId('clue-pile').classList.remove('has-answer');
  byId('bet-stack').innerHTML = '';
  byId('chip-rack').innerHTML = '';
  setMoneyText(byId('stat-bank'), 0);
  setMoneyText(byId('bet-amount'), 0);
  byId('stat-cards-left').textContent = g.pool.length - g.usedTargetIds.size;
  byId('clue-deck-count').textContent = '–';
  byId('extras-deck-count').textContent = '–';
  setOdds(ODDS[0], false);
  document.body.classList.toggle('no-chips', !g.chips);
  byId('btn-cashout').textContent = g.chips ? 'Cash out' : 'End game';
  byId('clue-deck').querySelector('.face-down-cost').textContent = g.chips ? 'lowers payout' : 'next clue';
  byId('extras-deck').querySelector('.face-down-cost').textContent = g.chips ? 'cuts payout if not needed' : 'another card';
  byId('final-best-label').textContent = g.chips ? 'Biggest win' : 'Avg clues to solve';
  updateCasualStats();
  show('game');
  (g.chips ? buyInAnimation(amount ?? g.startBank, mode) : sleep(250)).then(() => {
    if (state.game !== g) return;
    g.animating = false;
    startRound();
  });
}

// Build a hand that biases toward the target's siblings/cousins.
// modes:
//   'siblings' — fill with same-brick siblings first, then cousins (same week+type), then anything.
//   'decoys'   — half siblings, ~25% cousins, ~25% other. The default.
//   'random'   — old behavior, no bias.
function buildBiasedHand(target, pool, n, mode) {
  const others = pool.filter(c => c.id !== target.id);
  if (mode === 'random') {
    return [target, ...shuffled(others).slice(0, n - 1)];
  }

  const siblings = shuffled(others.filter(c => c.brick_id === target.brick_id));
  const cousins  = shuffled(others.filter(c =>
    c.brick_id !== target.brick_id && c.week === target.week && c.type === target.type
  ));
  const rest     = shuffled(others.filter(c =>
    c.brick_id !== target.brick_id && (c.week !== target.week || c.type !== target.type)
  ));

  let need = n - 1;
  const hand = [target];

  if (mode === 'siblings') {
    take(hand, siblings, need); need = n - hand.length;
    take(hand, cousins,  need); need = n - hand.length;
    take(hand, rest,     need);
  } else { // decoys
    const wantSib    = Math.min(siblings.length, Math.max(1, Math.floor((n - 1) * 0.5)));
    const wantCousin = Math.min(cousins.length,  Math.max(1, Math.floor((n - 1) * 0.25)));
    take(hand, siblings, wantSib);
    take(hand, cousins,  wantCousin);
    take(hand, rest,     n - hand.length);
    // if not enough rest, top up from remaining cousins then siblings
    if (hand.length < n) take(hand, cousins,  n - hand.length);
    if (hand.length < n) take(hand, siblings, n - hand.length);
  }

  return shuffled(hand);
}

function take(target, src, k) {
  while (k-- > 0 && src.length) target.push(src.shift());
}
function shuffled(arr) { const a = [...arr]; shuffle(a); return a; }

function startRound() {
  const g = state.game;

  // Eligible targets = pool minus already-used targets.
  const eligible = g.pool.filter(c => !g.usedTargetIds.has(c.id));
  if (eligible.length === 0) return endGame('done');

  // Pick the round's target at random.
  const target = eligible[Math.floor(Math.random() * eligible.length)];

  // Build a fresh hand biased around THIS target. The decoys actually decoy now.
  // Hand draws from the eligible pool (excluding used targets) but excludes the target
  // itself from filler choices (we want target placed deliberately, in hand or extras).
  const handCandidates = eligible.filter(c => c.id !== target.id);
  const handAndTarget  = buildBiasedHand(target, [target, ...handCandidates], g.handSize, state.handMode);

  // Hand is the set MINUS the target (we'll place target in either hand or extras separately).
  let hand   = handAndTarget.filter(c => c.id !== target.id);
  let extras = [];

  // Decide where the target goes: ~5/7 of the time in hand, ~2/7 in extras, mirroring the layout odds.
  const totalSlots = g.handSize + 2;
  const targetInExtras = Math.random() < (2 / totalSlots);

  if (targetInExtras) {
    // Hand: pick handSize cards from the non-target pool (already in `hand` above, but length = handSize - 1).
    // We need to top it up.
    if (hand.length < g.handSize) {
      const used = new Set([target.id, ...hand.map(c => c.id)]);
      const extra = shuffled(eligible.filter(c => !used.has(c.id))).slice(0, g.handSize - hand.length);
      hand = [...hand, ...extra];
    }
    // Extras: target + 1 more decoy
    const handIds = new Set([target.id, ...hand.map(c => c.id)]);
    const extraDecoy = pickExtraDecoy(target, eligible, handIds);
    extras = shuffled([target, ...(extraDecoy ? [extraDecoy] : [])]);
  } else {
    // Target sits in hand. Replace one hand slot with the target.
    if (hand.length >= g.handSize) hand = hand.slice(0, g.handSize - 1);
    hand = shuffled([target, ...hand]);
    // Extras: 2 decoys from the eligible pool
    const handIds = new Set(hand.map(c => c.id));
    const decoys = pickExtraDecoys(target, 2, eligible, handIds);
    extras = decoys;
  }

  g.hand = hand;
  g.extras = extras;
  g.target = target;
  g.targetInHandAtStart = !targetInExtras;       // for end-of-round draw penalty
  g.initialExtrasCount  = extras.length;
  g.shuffledClues = shuffleWithImageBias([...target.buzzwords]);
  g.revealed = [];
  g.wrongThisRound = new Set();
  g.roundNet = 0;
  g.lastOdds = null;
  g.justStartedRound = true;                     // tells renderGame to animate the deal
  revealNextClue('initial');                     // this calls renderGame, which animates everything
  if (g.chips) postAnte(350);
  saveGame();
}

// Pick decoy cards for the extras: prefer siblings of target, fall back to cousins, then any.
function pickExtraDecoys(target, n, eligible, excludeIds) {
  const out = [];
  const remaining = eligible.filter(c => !excludeIds.has(c.id) && c.id !== target.id);
  const siblings = shuffled(remaining.filter(c => c.brick_id === target.brick_id));
  const cousins  = shuffled(remaining.filter(c =>
    c.brick_id !== target.brick_id && c.week === target.week && c.type === target.type
  ));
  const rest     = shuffled(remaining.filter(c =>
    c.brick_id !== target.brick_id && (c.week !== target.week || c.type !== target.type)
  ));
  while (out.length < n) {
    let next = siblings.shift() || cousins.shift() || rest.shift();
    if (!next) break;
    out.push(next);
  }
  return out;
}
function pickExtraDecoy(target, eligible, excludeIds) {
  return pickExtraDecoys(target, 1, eligible, excludeIds)[0];
}

function revealNextClue(why) {
  const g = state.game;
  if (!g.target) return;
  if (g.revealed.length >= g.shuffledClues.length) {
    // all clues exhausted — auto-resolve round
    return exhaustRound();
  }
  const idx = g.revealed.length;
  g.revealed.push(g.shuffledClues[idx]);
  g.justRevealedClueIdx = idx;   // flag for animation in renderGame
  renderGame();
}

function playCard(cardId) {
  const g = state.game;
  if (chipBusy) return afterChips(() => playCard(cardId));
  if (!g || !g.target || g.animating || g.wrongThisRound.has(cardId)) return;
  if (!g.hand.some(c => c.id === cardId)) return; // only hand cards are playable; extras must be drawn first

  if (cardId === g.target.id) {
    // Correct: celebrate, pay the bet at the current odds (less any unneeded
    // draws), move the card into the pile, deal the rest of the clues, shuffle.
    const seen     = g.revealed.length;
    const draws    = computeUnneededDrawCount();
    const baseOdds = oddsFor(seen);
    const odds     = Math.max(MIN_ODDS, baseOdds - DRAW_CUT * draws);
    const stake    = g.bet;
    const won      = stake > 0 ? Math.max(1, Math.round(stake * odds)) : 0;
    g.cardsPlayed += 1;
    g.wins += 1;
    g.best = Math.max(g.best, won);
    g.roundNet += won;
    g.usedTargetIds.add(g.target.id);
    state.history.push({
      target: { ...g.target },
      result: 'correct',
      cluesUsed:     seen,
      totalClues:    g.shuffledClues.length,
      shuffledClues: [...g.shuffledClues],
      net: g.chips ? g.roundNet : undefined,
    });
    saveGame(g.bank + stake + won, true);
    byId('stat-cards-left').textContent = g.pool.length - g.usedTargetIds.size;
    g.target = null;
    g.animating = true;

    const playedCardEl = byId('hand').querySelector(`[data-id="${cardId}"]`);
    celebrateCorrect(playedCardEl, g.hand.find(c => c.id === cardId).title);
    sfx.celebrate();
    g.cluesToSolve += seen;
    updateCasualStats();
    g.settling = g.chips ? settleWin(stake, won, baseOdds, draws) : null;

    // After the spotlight, the played card glides into the clue pile and becomes
    // the base of the stack; the remaining clues then land on top of it.
    setTimeout(() => moveAnswerToPile(playedCardEl, g.hand.find(c => c.id === cardId) || { id: cardId }), 800);
    setTimeout(() => dealRemainingCluesThenShuffle(), 1700);
  } else {
    // Wrong: the bet goes to the house, the card is out for this round, the
    // next clue is forced, and a fresh ante goes down.
    g.wrongThisRound.add(cardId);
    const cardEl = byId('hand').querySelector(`[data-id="${cardId}"]`);
    if (cardEl) { cardEl.classList.remove('shake'); void cardEl.offsetWidth; cardEl.classList.add('shake'); }
    sfx.wrong();
    const lost = g.bet;
    g.roundNet -= lost;
    toast(lost ? `Not it · −${money(lost)}` : 'Not it', 'wrong');
    const loss = g.chips ? settleLoss() : Promise.resolve();
    const cluesLeft = g.shuffledClues.length - g.revealed.length;
    if (g.chips && g.bank <= 0) return exhaustRound('broke', loss);
    if (cluesLeft <= 0) return exhaustRound('clues', loss);
    revealNextClue('forced');
    g.animating = true;
    loss.then(() => {
      if (state.game !== g) return;
      if (g.chips) postAnte(0);
      saveGame();
      setTimeout(() => { if (state.game === g && g.target) g.animating = false; }, 380);
    });
  }
}

function exhaustRound(reason = 'clues', pendingLoss = null) {
  const g = state.game;
  const target = g.target;
  if (!target) return;
  const lost = g.bet;
  g.roundNet -= lost;
  const loss = lost ? settleLoss() : (pendingLoss || Promise.resolve());
  state.history.push({
    target: { ...target },
    result: 'exhaust',
    cluesUsed:     g.revealed.length,
    totalClues:    g.shuffledClues.length,
    shuffledClues: [...g.shuffledClues],
    net: g.chips ? g.roundNet : undefined,
  });
  g.cardsPlayed += 1;
  updateCasualStats();
  g.usedTargetIds.add(target.id);
  saveGame(g.bank, true);
  toast(reason === 'broke'
    ? `Out of chips — it was ${target.title}`
    : `Out of clues — it was ${target.title}${lost ? ` · −${money(lost)}` : ''}`, 'info', 1900);
  byId('stat-cards-left').textContent = g.pool.length - g.usedTargetIds.size;
  sfx.lose();
  // Point out the card that was the answer before the table clears.
  const ans = byId('hand').querySelector(`[data-id="${target.id}"]`);
  if (ans) ans.classList.add('was-answer');
  g.target = null;
  g.animating = true;
  g.settling = loss;
  setTimeout(() => endRoundFlyBackAndShuffle(), 1300);
}

// Returns how many extras were drawn while the target was already in the hand.
function computeUnneededDrawCount() {
  const g = state.game;
  if (!g.targetInHandAtStart) return 0;
  return Math.max(0, (g.initialExtrasCount || 0) - g.extras.length);
}

// Deal each remaining (unused) clue out as a card so the player sees the full set.
// We append new clue cards directly to the pile DOM rather than re-rendering so the
// .answer-card we placed in the pile center is preserved underneath the growing stack.
function dealRemainingCluesThenShuffle() {
  const g = state.game;
  const total = g.shuffledClues.length;
  const remaining = total - g.revealed.length;
  if (remaining === 0) {
    setTimeout(endRoundFlyBackAndShuffle, 250);
    return;
  }
  const pile = byId('clue-pile');
  const clueDeck = byId('clue-deck');
  let i = 0;
  function dealNext() {
    if (i >= remaining) {
      setTimeout(endRoundFlyBackAndShuffle, 400);
      return;
    }
    const newIdx = g.revealed.length;
    const clue = g.shuffledClues[newIdx];
    g.revealed.push(clue);

    // Build + append the new clue card manually (z-index above the answer card).
    const card = el('div', { class: 'card clue-card' });
    card.style.zIndex = String(newIdx + 1);
    card.append(
      el('div', { class: 'card-emblem clue-emblem' }, '✦'),
      el('div', { class: 'clue-index' }, toRoman(newIdx + 1)),
    );
    appendClueBody(card, clue);
    pile.append(card);

    // Animate it in from the clue deck, auto-fit its text (text clues only),
    // ping the deck count.
    requestAnimationFrame(() => {
      const txt = card.querySelector('.clue-text');
      if (txt) autoFitText(txt, 15, 7);
      flyFromDeck(card, clueDeck, { duration: 380 });
    });
    sfx.flip();
    // Decrement the deck counter visually
    byId('clue-deck-count').textContent = Math.max(0, total - g.revealed.length);

    i++;
    setTimeout(dealNext, 330);
  }
  dealNext();
}

function endRoundFlyBackAndShuffle() {
  const g = state.game;
  Promise.all([endRoundAnimation(), g.settling || null]).then(() => {
    if (state.game !== g) return;
    g.animating = false;
    g.settling = null;
    g.revealed = [];
    if (g.chips && g.bank + g.bet <= 0) return endGame('bust');
    startRound();
  });
}

// After the celebration, the played card flies from the hand to a NEW spot
// to the right of the clue pile. The whole pile shifts with it — existing
// clue cards slide along, and any clues dealt out next will land on top of
// the answer card at that new location.
function moveAnswerToPile(cardEl, cardData) {
  if (!cardEl) return;
  const pile = byId('clue-pile');

  // 1) Capture old positions BEFORE applying the pile shift, so we can
  //    FLIP each affected card to its new home in one synchronized animation.
  const playedOldRect = cardEl.getBoundingClientRect();
  const existingClues = [...pile.querySelectorAll('.clue-card')];
  const clueOldRects  = existingClues.map(c => c.getBoundingClientRect());

  // 2) Strip celebration + hand-specific styling. Suppress the base .card
  //    transform transition so CSS doesn't try to ease the celebrating
  //    transform back to none in parallel with the WAA animation below.
  //    Also pin a high z-index inline so the card stays visible the whole
  //    flight — .celebrating has z-index 2000 but .answer-card drops to 0,
  //    which lets the hand cards / decks / confetti occlude the travel.
  cardEl.style.transition = 'none';
  cardEl.style.zIndex = '3000';
  cardEl.classList.remove('celebrating', 'fading', 'hand-card', 'lift');
  cardEl.classList.add('answer-card');
  cardEl.style.removeProperty('--card-rot');
  cardEl.style.removeProperty('--card-y');
  cardEl.style.removeProperty('--card-z');
  cardEl.style.removeProperty('margin-left');
  cardEl.style.transform = '';

  // 3) Apply the pile shift instantly — CSS moves .clue-pile right via a
  //    translateX rule keyed on .has-answer. Each card then gets its own
  //    WAA animation below so they all slide together smoothly.
  pile.classList.add('has-answer');

  // 4) Move the played card into the pile DOM (prepend → DOM index 0 →
  //    z-index 0 by the .answer-card rule, so clues stack on top of it).
  pile.prepend(cardEl);
  if (state.game) state.game.hand = state.game.hand.filter(c => c.id !== cardData.id);

  // 5) FLIP-animate the played card from its hand position to its new spot.
  //    Because the card was scaled up by .celebrating, we MUST use the center
  //    delta (not left/top delta) — `transform: translate() scale()` with
  //    transform-origin 50% 50% positions by center, not by top-left.
  const playedNewRect = cardEl.getBoundingClientRect();
  const oldCx = playedOldRect.left + playedOldRect.width  / 2;
  const oldCy = playedOldRect.top  + playedOldRect.height / 2;
  const newCx = playedNewRect.left + playedNewRect.width  / 2;
  const newCy = playedNewRect.top  + playedNewRect.height / 2;
  const Zt = tableZoom();
  const pdx = (oldCx - newCx) / Zt;
  const pdy = (oldCy - newCy) / Zt;
  const psx = playedOldRect.width  / Math.max(1, playedNewRect.width);
  const psy = playedOldRect.height / Math.max(1, playedNewRect.height);
  const startScale = ((psx + psy) / 2).toFixed(3);
  // Slight arc: lift the card a bit past straight-line during the middle of
  // the flight so it visibly travels rather than dissolving toward the target.
  const midScale = (1 + parseFloat(startScale)) / 2;
  const playedAni = cardEl.animate(
    [
      { transform: `translate(${pdx}px, ${pdy}px) scale(${startScale})`, opacity: 1, offset: 0 },
      { transform: `translate(${(pdx * 0.5).toFixed(1)}px, ${(pdy * 0.5 - 30).toFixed(1)}px) scale(${midScale.toFixed(3)})`, opacity: 1, offset: 0.5 },
      { transform: 'none', opacity: 1, offset: 1 },
    ],
    { duration: 900, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'none' }
  );
  // Restore the base transition + drop the inline z-index once the flight ends,
  // letting CSS (z-index 0 from .clue-pile .answer-card) take over.
  const restore = () => {
    cardEl.style.transition = '';
    cardEl.style.zIndex = '';
  };
  playedAni.finished.then(restore, restore);

  // 6) FLIP-animate each existing clue card so it slides along with the pile
  //    to its new (shifted) position. We compose the inverse offset with each
  //    card's natural nth-child transform so it lands exactly where CSS wants it.
  existingClues.forEach((c, i) => {
    const oldR = clueOldRects[i];
    const newR = c.getBoundingClientRect();
    const cdx = (oldR.left - newR.left) / Zt;
    const cdy = (oldR.top  - newR.top) / Zt;
    if (Math.abs(cdx) < 1 && Math.abs(cdy) < 1) return;
    const naturalT = getComputedStyle(c).transform;
    const naturalStr = naturalT && naturalT !== 'none' ? naturalT : 'translate(0,0)';
    c.animate(
      [
        { transform: `translate(${cdx}px, ${cdy}px) ${naturalStr}` },
        { transform: naturalStr },
      ],
      { duration: 700, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'none' }
    );
  });
}

// --- Celebration ---

function celebrateCorrect(cardEl, title) {
  // 1) Lift, glow, and scale the played card via a CSS class.
  // (No .fading anymore — the card animates into the clue pile instead.)
  if (cardEl) cardEl.classList.add('celebrating');
  // 2) Confetti burst centered on the played card.
  if (cardEl) {
    const r = cardEl.getBoundingClientRect();
    spawnConfetti(r.left + r.width / 2, r.top + r.height / 2);
  } else {
    spawnConfetti(window.innerWidth / 2, window.innerHeight / 2);
  }
  // 3) Big target-title burst near the top of the screen.
  spawnTitleBurst(title);
}

function spawnConfetti(x, y) {
  const COUNT = 30;
  const COLORS = ['#10b981', '#f59e0b', '#3b82f6', '#ec4899', '#f97316', '#a855f7', '#22c55e'];
  for (let i = 0; i < COUNT; i++) {
    const piece = document.createElement('div');
    piece.className = 'confetti' + (i % 3 === 0 ? ' square' : '');
    const angle = (Math.PI * 2 * i / COUNT) + (Math.random() * 0.5 - 0.25);
    const dist  = 90 + Math.random() * 130;
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist - 30;            // slight upward bias
    const finalDy = dy + 220 + Math.random() * 120;     // gravity after the burst
    const rot = Math.random() * 720 - 360;
    piece.style.left = x + 'px';
    piece.style.top  = y + 'px';
    piece.style.backgroundColor = COLORS[i % COLORS.length];
    document.body.appendChild(piece);
    piece.animate(
      [
        { transform: 'translate(-50%, -50%) rotate(0deg) scale(1)',                opacity: 1 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) rotate(${rot}deg) scale(1)`,             opacity: 1, offset: 0.32 },
        { transform: `translate(calc(-50% + ${dx * 1.15}px), calc(-50% + ${finalDy}px)) rotate(${rot * 1.6}deg) scale(0.8)`, opacity: 0 }
      ],
      { duration: 1400 + Math.random() * 600, easing: 'cubic-bezier(0.2, 0.6, 0.3, 1)', fill: 'forwards' }
    ).finished.then(() => piece.remove(), () => piece.remove());
  }
}

function spawnTitleBurst(title) {
  const div = document.createElement('div');
  div.className = 'correct-burst';
  div.append(
    el('div', { class: 'correct-burst-check' }, '✓'),
    el('div', { class: 'correct-burst-title' }, title),
  );
  document.body.appendChild(div);
  div.animate(
    [
      { transform: 'translate(-50%, -50%) scale(0.45) rotate(-6deg)', opacity: 0 },
      { transform: 'translate(-50%, -50%) scale(1.15) rotate(2deg)',  opacity: 1, offset: 0.18 },
      { transform: 'translate(-50%, -50%) scale(1.0) rotate(-1deg)',  opacity: 1, offset: 0.60 },
      { transform: 'translate(-50%, -50%) scale(0.92) rotate(0deg)',  opacity: 0 }
    ],
    { duration: 1500, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)', fill: 'forwards' }
  ).finished.then(() => div.remove(), () => div.remove());
}

// --- Money: chips, bets, payouts ---------------------------------------------

const sleep = ms => new Promise(r => setTimeout(r, ms));
function money(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
function fmtOdds(o) { return (Number.isInteger(o) ? String(o) : String(+o.toFixed(2))) + '×'; }
function oddsFor(seen) { return ODDS[Math.min(Math.max(seen, 1), ODDS.length) - 1]; }

// Fewest chips for an amount (used for the bet and for payouts).
function chipsFor(amount) {
  const out = [];
  let left = Math.max(0, Math.round(amount));
  for (const d of DENOMS) while (left >= d) { out.push(d); left -= d; }
  return out;
}
// The player's rack: up to 5 chips in each visible stack below the biggest,
// smallest first, then the rest in the fewest chips, so a big bankroll reads
// as several tall stacks rather than one chip per column.
function rackChipsFor(amount) {
  let left = Math.max(0, Math.round(amount));
  const cols = rackDenoms(left).filter(d => d <= left);
  const out = [];
  const top = cols[cols.length - 1] || 0;      // always keep at least one of the biggest chip
  for (const d of cols.slice(0, -1)) {
    const n = Math.max(0, Math.min(5, Math.floor((left - top) / d)));
    for (let i = 0; i < n; i++) out.push(d);
    left -= n * d;
  }
  return [...out, ...chipsFor(left)];
}

// Rack columns: the six biggest chips you can afford, smallest first; a poor
// player still sees $1-$100 (the unaffordable ones dimmed).
function rackDenoms(bank) {
  const asc = [...DENOMS].reverse();
  let cols = asc.filter(d => d <= bank).slice(-6);
  for (const d of asc) if (cols.length < 4 && !cols.includes(d)) cols.push(d);
  return cols.sort((a, b) => a - b);
}

function chipFace(d) {
  return el('div', { class: 'chip', 'data-d': String(d) }, el('span', { class: 'chip-val' }, d >= 1e6 ? (d / 1e6) + 'M' : d >= 1000 ? (d / 1000) + 'k' : String(d)));
}
// A chip lying flat in a stack, i-th from the bottom.
function stackChip(d, i) {
  const c = el('div', { class: 'chip flat', 'data-d': String(d) });
  c.style.setProperty('--i', i);
  return c;
}

function rectOf(x) {
  if (!x) return null;
  if (x.getBoundingClientRect) {
    if (!x.isConnected) return null;
    return x.getBoundingClientRect();
  }
  return x;
}

// One chip flies in an arc from `from` to `to` (elements or rects), spinning.
function flyChip(d, from, to, { delay = 0, dur = 520, arc = 70, fade = false } = {}) {
  const a = rectOf(from), b = rectOf(to);
  if (!a || !b) return Promise.resolve();
  const chip = chipFace(d);
  chip.classList.add('fly');
  const x0 = a.left + a.width / 2, y0 = a.top + a.height / 2;
  const dx = b.left + b.width / 2 - x0, dy = b.top + b.height / 2 - y0;
  chip.style.left = x0 + 'px';
  chip.style.top  = y0 + 'px';
  document.body.append(chip);
  const spin = (Math.random() < 0.5 ? -1 : 1) * (300 + Math.random() * 240);
  const anim = chip.animate([
    { transform: 'translate(-50%, -50%) scale(0.85) rotate(0deg)', opacity: 1 },
    { transform: `translate(calc(-50% + ${dx * 0.5}px), calc(-50% + ${dy * 0.5 - arc}px)) scale(1.18) rotate(${spin / 2}deg)`, opacity: 1, offset: 0.5 },
    { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(${fade ? 0.5 : 0.8}) rotate(${spin}deg)`, opacity: fade ? 0 : 1 },
  ], { duration: dur, delay, easing: 'cubic-bezier(.45,.05,.35,1)', fill: 'both' });
  return anim.finished.then(() => chip.remove(), () => chip.remove());
}

// Ease a money readout from what it shows now to `to`.
const tweenTimers = new WeakMap();
function setMoneyText(node, v) { node.dataset.v = String(v); node.textContent = money(v); }
function tweenMoney(node, to, ms = 650) {
  if (!node) return;
  const from = parseFloat(node.dataset.v || '0');
  node.dataset.v = String(to);
  cancelAnimationFrame(tweenTimers.get(node));
  if (from === to) { node.textContent = money(to); return; }
  const t0 = performance.now();
  const step = now => {
    const p = Math.min(1, (now - t0) / ms);
    const e = 1 - Math.pow(1 - p, 3);
    node.textContent = money(from + (to - from) * e);
    if (p < 1) tweenTimers.set(node, requestAnimationFrame(step));
  };
  tweenTimers.set(node, requestAnimationFrame(step));
}
function pulse(node, kind) {
  if (!node) return;
  node.classList.remove('pulse-positive', 'pulse-negative');
  void node.offsetWidth;
  node.classList.add(kind === 'positive' ? 'pulse-positive' : 'pulse-negative');
  setTimeout(() => node.classList.remove('pulse-positive', 'pulse-negative'), 600);
}

// --- Chip engine -----------------------------------------------------------------
// Chips are real objects: the rack is a count per denomination (g.rackCount)
// and the bet is a stack listed bottom to top (g.betChips). Every move takes
// actual chips out of one stack and flies them, tilted like the stacks they
// sit in, into exact (hidden until they land) slots in the other. Paying an
// amount you hold no chip for breaks a bigger chip into change first, and a
// column that grows past 12 chips colors up into the next denomination.

const CHANGE = { 5: [1, 1, 1, 1, 1], 25: [5, 5, 5, 5, 5], 100: [25, 25, 25, 25], 500: [100, 100, 100, 100, 100],
  1000: [500, 500], 5000: [1000, 1000, 1000, 1000, 1000], 25000: [5000, 5000, 5000, 5000, 5000],
  100000: [25000, 25000, 25000, 25000], 500000: [100000, 100000, 100000, 100000, 100000],
  1000000: [500000, 500000], 5000000: [1000000, 1000000, 1000000, 1000000, 1000000],
  25000000: [5000000, 5000000, 5000000, 5000000, 5000000] };
const UP = { 1: 5, 5: 25, 25: 100, 100: 500, 500: 1000, 1000: 5000, 5000: 25000, 25000: 100000, 100000: 500000, 500000: 1000000, 1000000: 5000000, 5000000: 25000000 };
const VIS_RACK = 9, VIS_BET = 12, MAX_COLS = 7;

function countsOf(list) { const c = {}; for (const d of list) c[d] = (c[d] || 0) + 1; return c; }
function listFromCounts(c) { const out = []; for (const d of DENOMS) for (let i = 0; i < (c[d] || 0); i++) out.push(d); return out; }
function sumCounts(c) { let s = 0; for (const d in c) s += d * c[d]; return s; }

// Take exactly `amount` out of `counts` (mutated), breaking bigger chips into
// change when needed. Denominations divide each other, so this always lands.
function takeFromCounts(counts, amount) {
  const taken = [], broke = [];
  let rem = Math.round(amount), guard = 0;
  while (rem > 0 && guard++ < 400) {
    for (const d of DENOMS) while ((counts[d] || 0) > 0 && d <= rem) { counts[d]--; taken.push(d); rem -= d; }
    if (rem <= 0) break;
    const big = [...DENOMS].reverse().find(d => d > rem && (counts[d] || 0) > 0);
    if (!big) break;
    counts[big]--;
    for (const c of CHANGE[big]) counts[c] = (counts[c] || 0) + 1;
    broke.push(big);
  }
  return { taken, broke };
}

// Rack columns: denominations you hold, plus the biggest ones you can afford
// (to raise with), at least four and at most MAX_COLS, smallest on the left.
function rackCols(counts, bank) {
  const asc = [...DENOMS].reverse();
  const present = asc.filter(d => (counts[d] || 0) > 0);
  const afford = asc.filter(d => d <= bank).slice(-6);
  let cols = [...new Set([...present, ...afford])].sort((a, b) => a - b);
  for (const d of asc) if (cols.length < 4 && !cols.includes(d)) cols.push(d);
  cols.sort((a, b) => a - b);
  return cols.slice(-MAX_COLS);
}

function liveChips(stack) { return stack ? [...stack.querySelectorAll('.chip.flat:not(.gone)')] : []; }
function rackStack(d) { return byId('chip-rack').querySelector(`.rack-col[data-d="${d}"] .chip-stack`); }
function topChip(stack) { const l = liveChips(stack); return l[l.length - 1] || null; }

function syncNums() {
  const g = state.game;
  g.bank = sumCounts(g.rackCount);
  g.bet = g.betChips.reduce((a, b) => a + b, 0);
  tweenMoney(byId('stat-bank'), g.bank, 450);
  tweenMoney(byId('bet-amount'), g.bet, 450);
  const spot = byId('bet-spot');
  spot.classList.toggle('empty', !g.bet);
  spot.classList.toggle('can-pull', !!g.target && g.bet > g.ante);
  spot.classList.toggle('all-in', !!g.target && g.bet > 0 && g.bank === 0);
  byId('btn-allin').disabled = !g.bank || !g.target;
  if (!byId('odds-plaque').classList.contains('locked')) updateOddsWinOnly();
}

function makeRackCol(d) {
  const col = el('button', { class: 'rack-col', type: 'button', 'data-d': String(d), title: `Add ${money(d)} to your bet` });
  col.append(el('div', { class: 'chip-stack' }), el('div', { class: 'rack-label' }));
  return col;
}
function dropChip(c, delay) {
  c.classList.add('gone');
  if (delay < 0) { c.remove(); return; }
  c.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 -10px' }],
    { duration: 200, delay, fill: 'forwards', easing: 'ease-in' }).finished.then(() => c.remove(), () => c.remove());
}

// Bring the rack's DOM in line with g.rackCount. New chips are returned per
// denomination; with `pending` they stay invisible until a flight lands on them.
function syncRack({ pending = false, drop = false, fade = false, keepCols = false } = {}) {
  const g = state.game;
  const rack = byId('chip-rack');
  let cols = rackCols(g.rackCount, g.bank);
  // While chips are leaving, keep their columns so nothing slides under them.
  if (keepCols) cols = [...new Set([...cols, ...[...rack.children].map(c => +c.dataset.d)])].sort((a, b) => a - b);
  [...rack.children].forEach(c => { if (!cols.includes(+c.dataset.d)) c.remove(); });
  let prev = null, k = 0;
  const added = {};
  for (const d of cols) {
    let col = rack.querySelector(`.rack-col[data-d="${d}"]`);
    const isNew = !col;
    if (isNew) col = makeRackCol(d);
    if (prev) { if (prev.nextElementSibling !== col) prev.after(col); }
    else if (rack.firstElementChild !== col) rack.prepend(col);
    prev = col;
    if (isNew && !drop) col.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' });
    col.classList.toggle('off', g.bank < d);
    const stack = col.querySelector('.chip-stack');
    const n = g.rackCount[d] || 0, vis = Math.min(n, VIS_RACK);
    const chips = liveChips(stack);
    for (let i = chips.length - 1; i >= vis; i--) dropChip(chips[i], fade ? (chips.length - 1 - i) * 30 : -1);
    for (let i = chips.length; i < vis; i++) {
      const c = stackChip(d, i);
      if (pending) c.classList.add('pending');
      stack.append(c);
      if (drop) dropInChip(c, k++);
      (added[d] = added[d] || []).push(c);
    }
    const lab = col.querySelector('.rack-label');
    lab.replaceChildren(money(d));
    if (n > vis) lab.append(el('span', { class: 'rack-count' }, `×${n}`));
  }
  return added;
}

// Same for the bet stack: keep the matching bottom, rebuild above it.
function syncBet({ pending = false } = {}) {
  const g = state.game;
  const s = byId('bet-stack');
  const list = g.betChips.slice(0, VIS_BET);
  const chips = liveChips(s);
  let k = 0;
  while (k < chips.length && k < list.length && +chips[k].dataset.d === list[k]) k++;
  for (let i = chips.length - 1; i >= k; i--) dropChip(chips[i], -1);
  const added = [];
  for (let i = k; i < list.length; i++) {
    const c = stackChip(list[i], i);
    if (pending) c.classList.add('pending');
    s.append(c);
    added.push(c);
  }
  return { added, from: k };
}
function revealPending(container) {
  container.querySelectorAll('.chip.pending').forEach(c => c.classList.remove('pending'));
}

// Lift the top `n` visible chips off a stack (top first) and return where they were.
function pullTop(stack, n) {
  const chips = liveChips(stack);
  const out = [];
  for (let i = chips.length - 1; i >= 0 && out.length < n; i--) {
    out.push({ d: +chips[i].dataset.d, rect: chips[i].getBoundingClientRect() });
    chips[i].classList.add('gone');
    chips[i].remove();
  }
  return out;
}

let lastClack = 0;
function clack() {
  const now = performance.now();
  if (now - lastClack > 40) { lastClack = now; sfx.chip(); }
}

// One chip flies, tilted like a stacked chip, from rect a to rect b. With a
// delay it waits at a looking exactly like the chip it replaced.
function flyFlat(d, a, b, { delay = 0, dur = 480, arc = 60, z = 0, fadeOut = false } = {}) {
  if (!a || !b) return Promise.resolve();
  const chip = el('div', { class: 'chip flat flying', 'data-d': String(d) });
  const Z = tableZoom();               // match the scaled stacks it leaves and lands on
  const x0 = (a.left + a.width / 2) / Z, y0 = (a.top + a.height / 2) / Z;
  const dx = (b.left + b.width / 2) / Z - x0, dy = (b.top + b.height / 2) / Z - y0;
  if (Z !== 1) chip.style.zoom = String(Z);
  chip.style.left = x0 + 'px';
  chip.style.top = y0 + 'px';
  chip.style.zIndex = String(6000 + z);
  document.body.append(chip);
  const spin = (Math.random() < 0.5 ? -1 : 1) * 360;
  const lift = Math.min(arc, 18 + Math.hypot(dx, dy) * 0.16);
  const T = (x, y, s, rx, rz) =>
    `translate(-50%, -50%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) perspective(320px) rotateX(${rx}deg) rotateZ(${rz}deg) scale(${s})`;
  const anim = chip.animate([
    { transform: T(0, 0, 1, 58, 0), opacity: 1 },
    { transform: T(dx * 0.5, dy * 0.5 - lift, 1.14, 42, spin * 0.5), opacity: 1, offset: 0.5 },
    { transform: T(dx, dy, fadeOut ? 0.75 : 1, 58, spin), opacity: fadeOut ? 0 : 1 },
  ], { duration: dur, delay, easing: 'cubic-bezier(.35,.05,.2,1)', fill: 'both' });
  return anim.finished.then(() => chip.remove(), () => chip.remove());
}

// Run a set of chip moves: {d, from: rect, reveal: el | toRect: rect, z}. A
// revealed slot shows (with a little settle) once every chip aimed at it lands.
// At most MAX_FLIGHTS chips are animated per move (slot-filling ones first);
// the rest just appear when the move ends, so big bankrolls stay smooth.
const MAX_FLIGHTS = 14;
function runFlights(moves, { stagger = 45, dur = 480, arc = 60, fadeOut = false } = {}) {
  if (moves.length > MAX_FLIGHTS) {
    const all = moves;
    const keep = new Set([...all.filter(m => m.reveal), ...all.filter(m => !m.reveal)].slice(0, MAX_FLIGHTS));
    moves = all.filter(m => keep.has(m));
  }
  stagger = Math.min(stagger, Math.max(12, Math.round(700 / Math.max(1, moves.length))));
  const waiting = new Map();
  moves.forEach(m => { if (m.reveal) waiting.set(m.reveal, (waiting.get(m.reveal) || 0) + 1); });
  return Promise.all(moves.map((m, i) => {
    const to = m.toRect || (m.reveal && m.reveal.getBoundingClientRect());
    return flyFlat(m.d, m.from, to, { delay: i * stagger, dur, arc, z: m.z ?? (moves.length - i), fadeOut }).then(() => {
      clack();
      if (!m.reveal) return;
      const left = waiting.get(m.reveal) - 1;
      waiting.set(m.reveal, left);
      if (left <= 0) { m.reveal.classList.remove('pending'); settleChip(m.reveal); }
    });
  }));
}

function settleChip(c) {
  c.animate([{ translate: '0 -7px' }, { translate: '0 0', offset: 0.6 }, { translate: '0 -2px', offset: 0.8 }, { translate: '0 0' }],
    { duration: 260, easing: 'ease-out' });
}
function dropInChip(c, k) {
  c.animate([
    { translate: '0 -260px', opacity: 0 },
    { translate: '0 0', opacity: 1, offset: 0.82 },
    { translate: '0 -6px', opacity: 1, offset: 0.91 },
    { translate: '0 0', opacity: 1 },
  ], { duration: 560, delay: k * 40, easing: 'cubic-bezier(.45,0,.7,.2)', fill: 'backwards' });
  setTimeout(clack, k * 40 + 460);
}
function rackRect() { return byId('chip-rack').getBoundingClientRect(); }

// All chip animations run one after another, and game actions (play a card,
// flip a clue, draw) wait for them, so state and stacks never get out of step.
let chipQ = Promise.resolve();
let chipBusy = 0;
function chipTask(fn) {
  chipBusy++;
  const p = chipQ.then(fn).catch(e => console.error(e)).finally(() => { chipBusy--; });
  chipQ = p;
  return p;
}
function afterChips(fn) { if (chipBusy) chipQ.then(fn); else fn(); }

// A bigger chip pops into change, which hops onto the smaller stacks.
async function showBreaks(broke) {
  const g = state.game;
  for (const b of broke) {
    const src = pullTop(rackStack(b), 1)[0];
    g.rackCount[b]--;
    for (const c of CHANGE[b]) g.rackCount[c] = (g.rackCount[c] || 0) + 1;
    syncNums();
    const added = syncRack({ pending: true, keepCols: true });
    const from = src ? src.rect : rackRect();
    const moves = CHANGE[b].map((c, i) => {
      const slot = (added[c] || []).shift();
      const top = topChip(rackStack(c));
      return slot ? { d: c, from, reveal: slot, z: i } : { d: c, from, toRect: top ? top.getBoundingClientRect() : rackRect(), z: i };
    });
    sfx.chips(2);
    await runFlights(moves, { stagger: 35, dur: 320, arc: 28 });
    revealPending(byId('chip-rack'));
  }
}

// Move `amount` from the rack onto the bet.
async function moveRackToBet(amount, { stagger = 45 } = {}) {
  const g = state.game;
  if (!g.target || amount <= 0 || amount > g.bank) return;
  const plan = takeFromCounts({ ...g.rackCount }, amount);
  if (plan.broke.length) await showBreaks(plan.broke);
  if (state.game !== g || !g.target) return;
  const counts = { ...g.rackCount };
  const { taken } = takeFromCounts(counts, amount);
  let incoming = [...taken].sort((a, b) => b - a);
  if (g.betChips.length + incoming.length > VIS_BET) incoming = chipsFor(amount);
  // Lift the chips off their stacks (biggest first) so they leave from where they sat.
  const pulled = [];
  const tc = countsOf(taken);
  for (const d of Object.keys(tc).map(Number).sort((a, b) => b - a)) pulled.push(...pullTop(rackStack(d), tc[d]));
  g.rackCount = counts;
  const oldLen = g.betChips.length;
  g.betChips = [...g.betChips, ...incoming];
  syncNums();
  syncRack({ fade: true, keepCols: true });
  const { added, from } = syncBet({ pending: true });
  const betTop = () => { const t = topChip(byId('bet-stack')); return t ? t.getBoundingClientRect() : byId('bet-spot').getBoundingClientRect(); };
  const used = new Set();
  const pick = d => {
    let i = pulled.findIndex((p, j) => !used.has(j) && p.d === d);
    if (i < 0) i = pulled.findIndex((p, j) => !used.has(j));
    if (i < 0) return rackRect();
    used.add(i);
    return pulled[i].rect;
  };
  const moves = incoming.map((d, j) => {
    const L = oldLen + j;
    const slot = L < VIS_BET ? added[L - from] : null;
    return slot ? { d, from: pick(d), reveal: slot, z: j } : { d, from: pick(d), toRect: betTop(), z: j };
  });
  // Chips that were colored up on the way merge into the top of the bet.
  pulled.forEach((p, j) => { if (!used.has(j)) moves.push({ d: p.d, from: p.rect, toRect: betTop(), z: 0 }); });
  await runFlights(moves, { stagger, dur: 470 });
  revealPending(byId('bet-stack'));
  tidyRack();
}
// Drop columns that emptied out, fading them rather than snapping.
function tidyRack() {
  const g = state.game;
  const want = rackCols(g.rackCount, g.bank);
  const gone = [...byId('chip-rack').children].filter(c => !want.includes(+c.dataset.d));
  if (!gone.length) return syncRack();
  Promise.all(gone.map(c => c.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: 'forwards' }).finished))
    .catch(() => {}).then(() => { if (state.game === g) syncRack(); });
}

// Return the bet to the rack, keeping `keepAmount` (the ante) on the circle.
async function moveBetToRack(keepAmount, { stagger = 40 } = {}) {
  const g = state.game;
  const list = g.betChips;
  let keep, ret, sum = 0, i = 0;
  while (i < list.length && sum + list[i] <= keepAmount) { sum += list[i]; i++; }
  if (sum === keepAmount) { keep = list.slice(0, i); ret = list.slice(i); }
  else {
    const c = countsOf(list);
    keep = takeFromCounts(c, keepAmount).taken.sort((a, b) => b - a);
    ret = listFromCounts(c);
    g.betChips = [...keep, ...ret];
    syncBet();
    byId('bet-stack').animate([{ scale: '1 0.85' }, { scale: '1 1' }], { duration: 220, easing: 'ease-out' });
    await sleep(200);
  }
  if (!ret.length) return;
  const betStack = byId('bet-stack');
  const visAbove = Math.max(0, liveChips(betStack).length - keep.length);
  const pulled = pullTop(betStack, Math.min(ret.length, visAbove));     // top first
  const fallback = byId('bet-spot').getBoundingClientRect();
  g.betChips = keep;
  for (const d of ret) g.rackCount[d] = (g.rackCount[d] || 0) + 1;
  syncNums();
  syncBet();
  const added = syncRack({ pending: true });
  const moves = [...ret].reverse().map((d, j) => {
    const from = pulled[j] ? pulled[j].rect : fallback;
    const slot = (added[d] || []).shift();
    if (slot) return { d, from, reveal: slot };
    const top = topChip(rackStack(d));
    return { d, from, toRect: top ? top.getBoundingClientRect() : rackRect() };
  });
  await runFlights(moves, { stagger, dur: 500 });
  revealPending(byId('chip-rack'));
}

// The house pays `won` in chips onto the bet.
async function payFromHouse(won) {
  const g = state.game;
  const inc = chipsFor(won);
  const oldLen = g.betChips.length;
  g.betChips = [...g.betChips, ...inc];
  syncNums();
  const { added, from } = syncBet({ pending: true });
  const betTop = () => { const t = topChip(byId('bet-stack')); return t ? t.getBoundingClientRect() : byId('bet-spot').getBoundingClientRect(); };
  const house = houseTarget();
  const moves = inc.map((d, j) => {
    const L = oldLen + j;
    const slot = L < VIS_BET ? added[L - from] : null;
    return slot ? { d, from: house, reveal: slot, z: j } : { d, from: house, toRect: betTop(), z: j };
  });
  gulpHouse();
  await runFlights(moves, { stagger: 75, dur: 540 });
  revealPending(byId('bet-stack'));
}

// The bet slides off to the house.
async function moveBetToHouse() {
  const s = byId('bet-stack');
  const pulled = pullTop(s, liveChips(s).length);
  syncBet();
  gulpHouse();
  await runFlights(pulled.map((p, i) => ({ d: p.d, from: p.rect, toRect: houseTarget(), z: pulled.length - i })),
    { stagger: 40, dur: 540, arc: 36, fadeOut: true });
  sfx.chips(2);
}
function gulpHouse() {
  const house = byId('house-tray');
  house.classList.remove('gulp'); void house.offsetWidth; house.classList.add('gulp');
}

// Tall stacks of small chips trade up: e.g. five $5s become a $25.
async function colorUpRack() {
  const g = state.game;
  let guard = 0;
  for (const d of [...DENOMS].reverse()) {
    const up = UP[d];
    if (!up) continue;
    const r = CHANGE[up].length;
    while ((g.rackCount[d] || 0) > 12 && guard++ < 30) {
      const pulled = pullTop(rackStack(d), r);
      g.rackCount[d] -= r;
      g.rackCount[up] = (g.rackCount[up] || 0) + 1;
      syncNums();
      const added = syncRack({ pending: true });
      const slot = (added[up] || [])[0];
      const top = topChip(rackStack(up));
      const target = slot ? { reveal: slot } : { toRect: top ? top.getBoundingClientRect() : rackRect() };
      const moves = (pulled.length ? pulled : [{ d, rect: rackRect() }]).map((p, i) => ({ d, from: p.rect, ...target, z: i }));
      await runFlights(moves, { stagger: 30, dur: 360, arc: 24 });
      revealPending(byId('chip-rack'));
    }
  }
}

// --- Betting actions ------------------------------------------------------------

function setOdds(o, flash) {
  const m = byId('odds-mult');
  if (m.textContent !== fmtOdds(o)) {
    m.textContent = fmtOdds(o);
    if (flash) {
      const p = byId('odds-plaque');
      p.classList.remove('tick'); void p.offsetWidth; p.classList.add('tick');
    }
  }
  const g = state.game;
  byId('odds-win').textContent = g && g.bet ? `wins ${money(Math.max(1, Math.round(g.bet * o)))}` : 'place a bet';
}
function updateOdds() {
  const g = state.game;
  if (!g || !g.target) return;
  const o = oddsFor(g.revealed.length);
  const dropped = g.lastOdds != null && o < g.lastOdds;
  g.lastOdds = o;
  setOdds(o, dropped);
}
function updateOddsWinOnly() {
  const g = state.game;
  if (g && g.target) setOdds(oddsFor(g.revealed.length), false);
}

// Where the house's chips come from / go to. On phones the tray is hidden,
// so chips leave off the top of the bet row instead.
function houseTarget() {
  const h = byId('house-tray');
  if (h.offsetParent) return h.getBoundingClientRect();
  const r = byId('bet-spot').getBoundingClientRect();
  return { left: r.left + r.width / 2, top: Math.max(0, r.top - 160), width: 0, height: 0 };
}

function postAnte(delay = 0) {
  const g = state.game;
  return chipTask(async () => {
    if (delay) await sleep(delay);
    if (state.game !== g || !g.target) return;
    const amt = Math.min(ANTE, g.bank);
    g.ante = amt;
    await moveRackToBet(amt, { stagger: 80 });
  });
}

function raiseBet(d, colEl) {
  const g = state.game;
  if (!g || !g.target || g.animating) return;
  chipTask(async () => {
    if (state.game !== g || !g.target) return;
    if (g.bank < d) {
      if (colEl && colEl.isConnected) { colEl.classList.remove('nope'); void colEl.offsetWidth; colEl.classList.add('nope'); }
      return;
    }
    await moveRackToBet(d, { stagger: 45 });
  });
}

function allIn() {
  const g = state.game;
  if (!g || !g.target || g.animating || !g.bank) return;
  chipTask(async () => {
    if (state.game !== g || !g.target || !g.bank) return;
    await moveRackToBet(g.bank, { stagger: 32 });
  });
}

// Tap the bet circle: everything above the ante goes back to the rack.
function pullBackBet() {
  const g = state.game;
  if (!g || !g.target || g.animating || g.bet <= g.ante) return;
  chipTask(async () => {
    if (state.game !== g || !g.target || g.bet <= g.ante) return;
    await moveBetToRack(g.ante, { stagger: 35 });
  });
}

// Lose the bet. State changes now (callers read it); the chips follow.
function settleLoss() {
  const g = state.game;
  const amt = g.bet;
  if (!amt) return chipQ;
  g.betChips = [];
  syncNums();
  setOdds(g.target ? oddsFor(g.revealed.length) : (g.lastOdds || ODDS[0]), false);
  moneyPopup(`−${money(amt)}`, byId('bet-spot'), 'negative');
  pulse(byId('bet-spot'), 'negative');
  return chipTask(() => moveBetToHouse());
}

// Win: odds shaved by unneeded draws, the house pays onto the bet, then the
// whole stack comes home to the rack.
function settleWin(stake, won, baseOdds, draws) {
  const g = state.game;
  return chipTask(async () => {
    const plaque = byId('odds-plaque');
    plaque.classList.add('locked');
    await sleep(450);
    let o = baseOdds;
    for (let i = 0; i < draws; i++) {
      o = Math.max(MIN_ODDS, o - DRAW_CUT);
      setOdds(o, true);
      const deck = byId('extras-deck');
      deck.classList.remove('shuffling'); void deck.offsetWidth; deck.classList.add('shuffling');
      moneyPopup(`−${fmtOdds(DRAW_CUT)} unneeded draw`, deck, 'negative small');
      sfx.wrong();
      await sleep(520);
    }
    if (state.game !== g) return;
    plaque.classList.add('hit');
    if (won > 0) {
      await payFromHouse(won);
      moneyPopup(`+${money(won)}`, byId('bet-spot'), 'positive');
      await sleep(550);
    }
    if (state.game !== g) return;
    plaque.classList.remove('locked', 'hit');
    await moveBetToRack(0, { stagger: 32 });
    await colorUpRack();
    pulse(byId('stat-bank'), 'positive');
  });
}

function moneyPopup(text, originEl, kind) {
  const r = originEl ? originEl.getBoundingClientRect() : byId('stat-bank').getBoundingClientRect();
  const popup = document.createElement('div');
  popup.className = 'score-popup ' + kind;
  popup.textContent = text;
  popup.style.left = (r.left + r.width / 2) + 'px';
  popup.style.top  = (r.top + r.height * 0.2) + 'px';
  document.body.appendChild(popup);
  popup.animate([
    { transform: 'translate(-50%, 8px) scale(0.7)',    opacity: 0 },
    { transform: 'translate(-50%, -16px) scale(1.2)',  opacity: 1, offset: 0.18 },
    { transform: 'translate(-50%, -24px) scale(1.0)',  opacity: 1, offset: 0.6 },
    { transform: 'translate(-50%, -80px) scale(0.95)', opacity: 0 },
  ], { duration: 1500, easing: 'cubic-bezier(0.22, 0.8, 0.36, 1)', fill: 'forwards' })
    .finished.then(() => popup.remove(), () => popup.remove());
}

// Buy-in (or resumed bankroll): banner, then the chips rain onto the rack.
async function buyInAnimation(amount, mode) {
  const g = state.game;
  const banner = el('div', { class: 'buyin-banner' },
    el('div', { class: 'buyin-eyebrow' }, { resume: 'welcome back', rebuy: 'rebuy', bankroll: 'your bankroll', revive: 'back in the game' }[mode] || 'buy-in'),
    el('div', { class: 'buyin-amount' }, money(amount)));
  document.body.append(banner);
  banner.animate([
    { transform: 'translate(-50%, -50%) scale(0.5)', opacity: 0 },
    { transform: 'translate(-50%, -50%) scale(1.08)', opacity: 1, offset: 0.25 },
    { transform: 'translate(-50%, -50%) scale(1)', opacity: 1, offset: 0.75 },
    { transform: 'translate(-50%, -70%) scale(0.9)', opacity: 0 },
  ], { duration: 1500, easing: 'ease-out', fill: 'forwards' }).finished.then(() => banner.remove(), () => banner.remove());
  await sleep(550);
  if (state.game !== g) return;
  g.rackCount = countsOf(rackChipsFor(amount));
  g.betChips = [];
  g.bank = amount;
  g.bet = 0;
  syncRack({ drop: true });
  tweenMoney(byId('stat-bank'), amount, 1000);
  await sleep(1150);
}

function cashOut() {
  const g = state.game;
  if (!g || g.animating) return;
  if (!confirm(`Cash out with ${money(g.bank + g.bet)} and end this game?`)) return;
  endGame('cashout');
}

function endGame(reason) {
  const g = state.game;
  if (!g.chips) return endCasualGame(reason);
  const final = Math.max(0, g.bank + g.bet);
  g.final = final;
  g.endReason = reason;
  walletCommit(final, 0);
  const bust = reason === 'bust';
  // A busted game can be resumed for half the last stake: $50, then $25, ...
  const revive = bust ? reviveAmount(g.revives + 1) : 0;
  const cardsLeft = g.pool.length - g.usedTargetIds.size;
  if (revive >= 1 && cardsLeft > 0) writeSave(g, { busted: true });
  else clearSave();
  const rv = byId('btn-revive');
  rv.classList.toggle('hidden', !(revive >= 1 && cardsLeft > 0));
  rv.textContent = `Resume with ${money(revive)}`;
  byId('over-eyebrow').textContent = bust ? 'out of chips' : reason === 'cashout' ? 'cashed out' : 'deck complete';
  byId('over-title').textContent = bust ? 'Busted' : 'Your Bankroll';
  const fb = byId('final-bank');
  fb.classList.toggle('bust', bust);
  setMoneyText(fb, g.startBank);
  const net = final - g.startBank;
  g.net = net;
  byId('final-net').textContent = `${net >= 0 ? '+' : '−'}${money(Math.abs(net))} this game`;
  byId('final-net').className = 'final-net ' + (net >= 0 ? 'up' : 'down');
  byId('final-played').textContent = g.cardsPlayed;
  byId('final-wins').textContent = g.wins;
  byId('final-best').textContent = g.best ? money(g.best) : '—';
  byId('btn-replay').textContent = bust ? `New game · ${money(BUY_IN)}` : 'Play again';
  byId('post-box').classList.remove('hidden');
  show('over');
  setTimeout(() => {
    tweenMoney(fb, final, 1100);
    if (!bust && net > 0) {
      const r = fb.getBoundingClientRect();
      const chips = chipsFor(net).slice(0, 14);
      chips.forEach((d, i) => flyChip(d, { left: r.left + r.width / 2, top: -40, width: 0, height: 0 },
        { left: r.left + r.width * (0.2 + Math.random() * 0.6), top: r.bottom + 10, width: 0, height: 0 },
        { delay: i * 70, dur: 800, arc: -20, fade: true }));
      sfx.chips(Math.min(chips.length, 8));
    }
  }, 250);
  renderPostBox();
  fitOver();
}

// Without chips: the end screen is about how well you named the cards.
function endCasualGame(reason) {
  const g = state.game;
  g.endReason = reason;
  clearSave();
  byId('over-eyebrow').textContent = reason === 'done' ? 'deck complete' : 'game over';
  byId('over-title').textContent = 'Right Picks';
  const fb = byId('final-bank');
  fb.classList.remove('bust');
  fb.textContent = `${g.wins} / ${g.cardsPlayed}`;
  fb.dataset.v = '0';
  const pct = g.cardsPlayed ? Math.round(100 * g.wins / g.cardsPlayed) : 0;
  byId('final-net').textContent = g.cardsPlayed ? `${pct}% named before the clues ran out` : 'No cards played';
  byId('final-net').className = 'final-net ' + (pct >= 50 ? 'up' : 'down');
  byId('final-played').textContent = g.cardsPlayed;
  byId('final-wins').textContent = g.wins;
  byId('final-best').textContent = g.wins ? (g.cluesToSolve / g.wins).toFixed(1) : '—';
  byId('btn-revive').classList.add('hidden');
  byId('btn-replay').textContent = 'Play again';
  byId('post-box').classList.add('hidden');
  show('over');
  fitOver();
}

// Header stats for a game without chips.
function updateCasualStats() {
  const g = state.game;
  if (!g) return;
  byId('stat-right').textContent = `${g.wins}/${g.cardsPlayed}`;
  byId('stat-avg').textContent = g.wins ? (g.cluesToSolve / g.wins).toFixed(1) : '—';
}

// --- Wallet: one chip balance across games, courses and (signed in) devices ---

const WALLET_KEY = 'brickbuzz-wallet-v1';
const wallet = loadLocalWallet();
let walletServer = 'none';     // 'none' (signed out) | 'syncing' | 'ok' | 'error'
let walletPush = null;         // debounce timer
let walletQueue = Promise.resolve();
let lbName = '';

function loadLocalWallet() {
  try {
    const w = JSON.parse(localStorage.getItem(WALLET_KEY) || 'null');
    if (w && typeof w.bank === 'number') return { bank: 100, rounds: 0, rebuys: 0, peak: 100, listed: false, ...w };
  } catch (e) { /* ignore */ }
  return { bank: BUY_IN, rounds: 0, rebuys: 0, peak: BUY_IN, listed: false, fresh: true };
}
function storeLocalWallet() {
  try { localStorage.setItem(WALLET_KEY, JSON.stringify({ ...wallet, fresh: undefined })); } catch (e) { /* ignore */ }
}
function adoptWallet(w) {
  if (!w) return;
  wallet.bank = w.bank; wallet.rounds = w.rounds; wallet.rebuys = w.rebuys;
  wallet.peak = w.peak; wallet.listed = !!w.listed;
  delete wallet.fresh;
  storeLocalWallet();
}

function walletApi(method, body) {
  const t = atToken();
  return fetch(`${WALLET_API}?at=${encodeURIComponent(t)}`, {
    method, mode: 'cors', keepalive: method === 'POST',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).then(r => r.json().then(d => ({ status: r.status, d })));
}

// Signed in: the account's wallet wins over this browser's copy. A first-time
// account takes this browser's wallet (the server bounds it).
async function syncWalletOnLoad() {
  if (!atToken()) { walletServer = 'none'; renderWalletLine(); return; }
  walletServer = 'syncing';
  renderWalletLine();
  try {
    const { status, d } = await walletApi('GET');
    if (status !== 200) throw new Error('wallet ' + status);
    lbName = d.display_name || '';
    if (d.exists) adoptWallet(d.wallet);
    else await pushWallet(true);
    walletServer = 'ok';
  } catch (e) {
    walletServer = 'error';
  }
  renderWalletLine();
}

function pushWallet(now) {
  if (!atToken()) return Promise.resolve();
  clearTimeout(walletPush);
  const send = () => {
    walletQueue = walletQueue.then(async () => {
      try {
        const { status, d } = await walletApi('POST', { bank: wallet.bank, rounds: wallet.rounds, rebuys: wallet.rebuys });
        if (status === 409 && d.wallet && !state.game?.target) adoptWallet(d.wallet);
        else if (status === 409 && d.wallet) walletPendingAdopt = d.wallet;
        walletServer = status === 200 || status === 409 ? 'ok' : 'error';
      } catch (e) { walletServer = 'error'; }
    });
    return walletQueue;
  };
  if (now) return send();
  walletPush = setTimeout(send, 900);
  return Promise.resolve();
}
let walletPendingAdopt = null;

// Record the chips the player now has (bank + bet on the table).
function walletCommit(bank, roundsDone) {
  wallet.bank = Math.max(0, Math.round(bank));
  wallet.rounds += roundsDone || 0;
  wallet.peak = Math.max(wallet.peak || 0, wallet.bank);
  delete wallet.fresh;
  storeLocalWallet();
  pushWallet(false);
}

// Out of chips: a free $100 (the board shows how many rebuys you took).
function rebuyIfBroke() {
  if (walletPendingAdopt) { adoptWallet(walletPendingAdopt); walletPendingAdopt = null; }
  if (wallet.bank >= 1) return false;
  wallet.bank = BUY_IN;
  wallet.rebuys += 1;
  storeLocalWallet();
  pushWallet(true);
  return true;
}

function renderWalletLine() {
  const amt = byId('wallet-amount');
  if (!amt) return;
  amt.textContent = money(wallet.bank);
  const note = byId('wallet-note');
  note.innerHTML = '';
  if (walletServer === 'none') {
    note.append('Saved on this device · ', el('a', { href: signInUrl(), class: 'bz-link' }, 'sign in'), ' to keep it on every device');
  } else if (walletServer === 'syncing') {
    note.append('Syncing with your account…');
  } else if (walletServer === 'error') {
    note.append('Couldn\'t reach your account; saved on this device for now');
  } else {
    note.append('Saved to your Active Transport account');
  }
}

// --- Save / continue (this browser): which cards you've done + history -------

function saveKey() { return 'brickbuzz-save-v1:' + (COURSE_PARAM || 'mix'); }
function saveGame(bankNow, roundDone) {
  const g = state.game;
  if (!g || g.endReason) return;
  if (g.chips) walletCommit(bankNow ?? (g.bank + g.bet), roundDone ? 1 : 0);
  writeSave(g);
}
function writeSave(g, extra = {}) {
  const data = {
    v: 1,
    savedAt: Date.now(),
    poolIds: g.pool.map(c => c.id),
    usedIds: [...g.usedTargetIds],
    handSize: g.handSize,
    handMode: g.handMode,
    cardsPlayed: g.cardsPlayed,
    wins: g.wins,
    best: g.best,
    startBank: g.startBank,
    revives: g.revives,
    chips: g.chips,
    cluesToSolve: g.cluesToSolve,
    history: state.history.slice(-400),
    ...extra,
  };
  try { localStorage.setItem(saveKey(), JSON.stringify(data)); } catch (e) { /* storage full or blocked */ }
}
function loadSave() {
  try {
    const s = JSON.parse(localStorage.getItem(saveKey()) || 'null');
    return s && s.v === 1 && Array.isArray(s.poolIds) ? s : null;
  } catch (e) { return null; }
}
function clearSave() { try { localStorage.removeItem(saveKey()); } catch (e) { /* ignore */ } }

function renderContinue() {
  renderWalletLine();
  const s = loadSave();
  const box = byId('continue-box');
  if (!s) { box.classList.add('hidden'); return; }
  const left = s.poolIds.length - s.usedIds.length;
  const busted = s.chips !== false && s.busted && wallet.bank < 1;
  byId('btn-continue').textContent = busted ? `Resume with ${money(reviveAmount((s.revives || 0) + 1))}` : 'Continue game';
  byId('continue-meta').textContent =
    `${busted ? 'Busted · ' : ''}${s.cardsPlayed} card${s.cardsPlayed === 1 ? '' : 's'} played · ${left} left`;
  box.classList.remove('hidden');
}

function reviveAmount(n) { return Math.floor(BUY_IN / Math.pow(2, n)); }

// Busted: put chips back on the table for this same game ($50, then $25, ...).
// It counts as a rebuy on the leaderboard.
function reviveGame() {
  const g = state.game;
  if (!g || g.endReason !== 'bust') return;
  const amt = reviveAmount(g.revives + 1);
  if (amt < 1) return;
  if (wallet.bank < 1) {
    wallet.bank = amt;
    wallet.rebuys += 1;
    storeLocalWallet();
    pushWallet(true);
  }
  g.revives += 1;
  g.endReason = null;
  g.final = undefined;
  g.animating = true;
  saveGame(wallet.bank);
  beginTable('revive', wallet.bank);
}

function continueGame() {
  const s = loadSave();
  if (!s) return renderContinue();
  const chips = s.chips !== false;
  if (chips && s.busted && wallet.bank < 1) {
    const amt = reviveAmount((s.revives || 0) + 1);
    if (amt < 1) { clearSave(); return renderContinue(); }
    wallet.bank = amt;
    wallet.rebuys += 1;
    storeLocalWallet();
    pushWallet(true);
    s.revives = (s.revives || 0) + 1;
    s.revived = true;
  }
  const byIdMap = new Map(state.allCards.map(c => [c.id, c]));
  const pool = s.poolIds.map(id => byIdMap.get(id)).filter(Boolean).map(c => ({ ...c }));
  if (pool.length < (s.handSize || 5)) { clearSave(); renderContinue(); return; }
  const rebought = chips && rebuyIfBroke();
  state.handMode = s.handMode || 'decoys';
  state.history = Array.isArray(s.history) ? s.history : [];
  state.game = newGameState(pool, s.handSize || 5, new Set(s.usedIds.filter(id => byIdMap.has(id))), s);
  state.game.startBank = rebought ? wallet.bank : (s.startBank ?? wallet.bank);
  beginTable(s.revived ? 'revive' : rebought ? 'rebuy' : 'resume', wallet.bank);
}

function quitToMenu() {
  const g = state.game;
  if (g && !g.endReason) {
    // Mid-round, the chips on the table come back with you; the round replays.
    if (g.target) saveGame(g.bank + g.bet);
    toast('Game saved — continue it from the menu', 'info', 1600);
  }
  show('title');
  renderContinue();
}

// --- Leaderboard (opt-in; needs an Active Transport sign-in to join) ----------

function atToken() {
  try {
    const m = (location.search || '').match(/[?&]at=([A-Za-z0-9._-]+)/);
    if (m) return m[1];
    return sessionStorage.getItem('at_tool_uid');
  } catch (e) { return null; }
}
function lbCourse() { return COURSE_PARAM && /^[a-z]+$/.test(COURSE_PARAM) ? COURSE_PARAM : 'mix'; }
function lbUrl(board) {
  const t = atToken();
  const q = board === 'wallet' ? 'board=wallet' : `course=${lbCourse()}`;
  return `${LB_API}?${q}${t ? '&at=' + encodeURIComponent(t) : ''}`;
}
function signInUrl() {
  return `https://activetransport.app/tools/signin?next=${encodeURIComponent(location.href)}`;
}

let lbTab = 'wallet';
async function openLeaderboard(tab) {
  if (tab) lbTab = tab;
  byId('lb-modal').classList.remove('hidden');
  document.querySelectorAll('.lb-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === lbTab));
  byId('lb-sub').textContent = lbTab === 'wallet'
    ? 'Chips in the bank · every course'
    : `Most won in one game · ${lbCourseName()}`;
  const list = byId('lb-list');
  list.innerHTML = '<div class="history-empty">Loading…</div>';
  renderLbFoot();
  try {
    const data = await (await fetch(lbUrl(lbTab), { mode: 'cors' })).json();
    renderLeaderboard(data);
  } catch (e) {
    list.innerHTML = '<div class="history-empty">Couldn\'t load the leaderboard. Try again in a moment.</div>';
  }
}
function lbCourseName() {
  const co = state.courses.length === 1 ? state.courses[0] : null;
  return co ? (co.short || co.name) : 'mixed courses';
}
function closeLeaderboard() { byId('lb-modal').classList.add('hidden'); }

function renderLeaderboard(data) {
  const list = byId('lb-list');
  list.innerHTML = '';
  const rows = (data && data.rows) || [];
  const wal = lbTab === 'wallet';
  if (!rows.length) {
    list.append(el('div', { class: 'history-empty' }, wal
      ? 'Nobody has joined yet. Be the first.'
      : 'No games posted for this deck yet.'));
  }
  const meta = r => wal
    ? `${r.rounds} rounds${r.rebuys ? ` · ${r.rebuys} rebuy${r.rebuys === 1 ? '' : 's'}` : ''}`
    : `${r.cards} cards`;
  const row = (r, mine, suffix) => el('div', { class: 'lb-row' + (mine ? ' mine' : '') + (r.rank <= 3 ? ' top' + r.rank : '') },
    el('span', { class: 'lb-rank' }, String(r.rank)),
    el('span', { class: 'lb-name' }, r.name + (suffix || '')),
    el('span', { class: 'lb-cards' }, meta(r)),
    el('span', { class: 'lb-bank' }, (wal ? '' : '+') + money(r.bank)));
  rows.forEach(r => list.append(row(r, data.me && data.me.rank === r.rank)));
  if (data && data.me && data.me.rank > rows.length) list.append(row(data.me, true, ' (you)'));
}

// Footer: join / leave the board (signed in), or a sign-in link.
function renderLbFoot() {
  const foot = byId('lb-foot');
  foot.innerHTML = '';
  if (!atToken()) {
    foot.append('Joining is optional. ', el('a', { href: signInUrl(), class: 'bz-link' }, 'Sign in to Active Transport'),
      ' to keep your chips on every device and join the board.');
    return;
  }
  const name = el('input', { class: 'post-name', maxlength: '40', placeholder: 'Name to show', value: lbName || '' });
  const btn = el('button', { class: 'post-btn', type: 'button' }, wallet.listed ? 'Update name' : 'Join the board');
  const msg = el('div', { class: 'post-msg' }, wallet.listed
    ? `You're on the board with ${money(wallet.bank)}. Your best games on each deck are posted automatically.`
    : 'Show your bankroll here. Your best games on each deck get posted too.');
  btn.onclick = async () => {
    const n = name.value.trim();
    if (!n) { msg.textContent = 'Pick a name to show on the board.'; name.focus(); return; }
    btn.disabled = true;
    try {
      await walletQueue;
      const { status, d } = await walletApi('POST', { listed: true, name: n });
      if (status !== 200) throw new Error(d.error || 'Could not join');
      lbName = n;
      adoptWallet(d.wallet);
      openLeaderboard('wallet');
    } catch (e) { msg.textContent = e.message; btn.disabled = false; }
  };
  const row = el('div', { class: 'post-row' }, name, btn);
  foot.append(row, msg);
  if (wallet.listed) {
    const leave = el('button', { class: 'bz-link lb-leave', type: 'button' }, 'Leave the board');
    leave.onclick = async () => {
      leave.disabled = true;
      try {
        const { status, d } = await walletApi('POST', { listed: false });
        if (status === 200) { adoptWallet(d.wallet); openLeaderboard(lbTab); }
      } catch (e) { leave.disabled = false; }
    };
    foot.append(leave);
  }
}

// End of game: post the game to this deck's board if the player has joined.
function renderPostBox() {
  const g = state.game;
  const box = byId('post-box');
  const msg = byId('post-msg');
  box.classList.remove('hidden');
  msg.innerHTML = '';
  if (!atToken()) {
    msg.append('Your chips are saved on this device. ',
      el('a', { href: signInUrl(), class: 'bz-link' }, 'Sign in'), ' to keep them on every device and join the leaderboard.');
    return;
  }
  if (!wallet.listed) {
    msg.append('Your chips are saved to your account. ');
    const j = el('button', { class: 'bz-link lb-link', type: 'button' }, 'Join the leaderboard');
    j.onclick = () => openLeaderboard('wallet');
    msg.append(j, ' (optional).');
    return;
  }
  if (g.cardsPlayed < LB_MIN_CARDS || g.net <= 0) {
    msg.textContent = `Chips saved. Games of ${LB_MIN_CARDS}+ cards that finish up are posted to this deck's board.`;
    return;
  }
  msg.textContent = 'Posting this game…';
  fetch(lbUrl('best'), {
    method: 'POST', mode: 'cors', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bank: g.net, cards: g.cardsPlayed, wins: g.wins }),
  }).then(r => r.json()).then(d => {
    msg.textContent = d.ok && d.me
      ? `Posted. Your best game on this deck is #${d.me.rank}.`
      : (d.error || 'Couldn\'t post this game.');
  }).catch(() => { msg.textContent = 'Couldn\'t post this game.'; });
}

// ---------- render ----------

function renderGame() {
  const g = state.game;
  byId('stat-cards-left').textContent = g.pool.length - g.usedTargetIds.size;
  updateOdds();
  byId('btn-allin').disabled = !g.bank || !g.target;

  // Clue deck: shows clues remaining; disabled when none left
  const totalClues = g.shuffledClues ? g.shuffledClues.length : 0;
  const cluesLeft  = Math.max(0, totalClues - g.revealed.length);
  byId('clue-deck-count').textContent = cluesLeft;
  byId('clue-deck').classList.toggle('disabled', !g.target || cluesLeft <= 0);

  // Clue pile: each revealed clue is a face-up card, oldest first, newest on top.
  const pile = byId('clue-pile');
  pile.classList.remove('has-answer');
  pile.innerHTML = '';
  g.revealed.forEach((clue, i) => {
    const card = el('div', { class: 'card clue-card' });
    card.style.zIndex = String(i + 1);
    card.append(
      el('div', { class: 'card-emblem clue-emblem' }, '✦'),
      el('div', { class: 'clue-index' }, toRoman(i + 1)),
    );
    appendClueBody(card, clue);
    pile.append(card);
  });

  // Hand (fan layout)
  const handEl = byId('hand');
  handEl.innerHTML = '';
  const n = g.hand.length;
  const center = (n - 1) / 2;
  const ROT_STEP = 6;
  const ARC_STEP = 3;
  g.hand.forEach((c, i) => {
    const offset   = i - center;
    const rotation = offset * ROT_STEP;
    const yArc     = Math.abs(offset) * ARC_STEP;
    const card     = renderHandCard(c);
    card.style.setProperty('--card-rot', `${rotation}deg`);
    card.style.setProperty('--card-y',   `${yArc}px`);
    card.style.setProperty('--card-z',   String(i + 1));
    handEl.append(card);
  });

  // Extras deck
  byId('extras-deck-count').textContent = g.extras.length;
  byId('extras-deck').classList.toggle('disabled', !g.target || g.extras.length === 0);

  // Post-render: auto-fit text + run animations triggered by state flags.
  requestAnimationFrame(() => {
    // Shrink the font as low as 7px when needed so even the longest
    // single word fits the card width — no hyphenation, no mid-word breaks.
    handEl.querySelectorAll('.card-title').forEach(t => autoFitText(t, 16, 7));
    pile.querySelectorAll('.clue-text').forEach(t => autoFitText(t, 15, 7));

    // Deal-in animation when a fresh round starts
    if (g.justStartedRound) {
      const deck = byId('extras-deck');
      [...handEl.children].forEach((c, i) => flyFromDeck(c, deck, { delay: 60 + i * 55 }));
      g.justStartedRound = false;
    }
    // Clue reveal animation
    if (g.justRevealedClueIdx !== undefined) {
      const newClue = pile.children[g.justRevealedClueIdx];
      if (newClue) flyFromDeck(newClue, byId('clue-deck'), { duration: 380 });
      g.justRevealedClueIdx = undefined;
    }
    // Extra-draw animation
    if (g.justDrewExtraId) {
      const drawnCard = handEl.querySelector(`[data-id="${g.justDrewExtraId}"]`);
      if (drawnCard) flyFromDeck(drawnCard, byId('extras-deck'), { duration: 380 });
      g.justDrewExtraId = null;
    }
  });
}

// ---------- Animations ----------

// Animate a freshly-placed card so it appears to fly out of the given deck into its current position.
function flyFromDeck(targetEl, deckEl, opts = {}) {
  if (!targetEl || !deckEl || typeof targetEl.animate !== 'function') return null;
  const t = targetEl.getBoundingClientRect();
  const d = deckEl.getBoundingClientRect();
  const Z = tableZoom();
  const dx = ((d.left + d.width / 2) - (t.left + t.width / 2)) / Z;
  const dy = ((d.top  + d.height / 2) - (t.top  + t.height / 2)) / Z;
  // The card already has a CSS-computed transform (fan/stack rotation). Concatenate
  // the deck-direction translate onto it so the FROM state preserves rotation.
  const natural  = getComputedStyle(targetEl).transform;
  const naturalT = (natural && natural !== 'none') ? natural : 'translate(0,0)';
  const startT   = `${naturalT} translate(${dx}px, ${dy}px) scale(0.55)`;
  return targetEl.animate(
    [
      { transform: startT,   opacity: 0 },
      { transform: naturalT, opacity: 1 },
    ],
    {
      duration: opts.duration ?? 420,
      delay: opts.delay ?? 0,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'none',
    }
  );
}

// Animate a card from its current spot away into the given deck (round-end).
function flyToDeck(sourceEl, deckEl, opts = {}) {
  if (!sourceEl || !deckEl || typeof sourceEl.animate !== 'function') return { finished: Promise.resolve() };
  const s = sourceEl.getBoundingClientRect();
  const d = deckEl.getBoundingClientRect();
  const Z = tableZoom();
  const dx = ((d.left + d.width / 2) - (s.left + s.width / 2)) / Z;
  const dy = ((d.top  + d.height / 2) - (s.top  + s.height / 2)) / Z;
  const natural  = getComputedStyle(sourceEl).transform;
  const naturalT = (natural && natural !== 'none') ? natural : 'translate(0,0)';
  const endT     = `${naturalT} translate(${dx}px, ${dy}px) scale(0.35)`;
  return sourceEl.animate(
    [
      { transform: naturalT, opacity: 1 },
      { transform: endT,     opacity: 0 },
    ],
    {
      duration: opts.duration ?? 380,
      delay: opts.delay ?? 0,
      easing: 'cubic-bezier(0.55, 0, 0.65, 0)',
      fill: 'forwards',
    }
  );
}

// End-of-round: send hand cards → extras deck and clue cards → clue deck, then wiggle both decks.
function endRoundAnimation() {
  const handCards = [...byId('hand').children];
  const clueCards = [...byId('clue-pile').children];
  const extrasDeck = byId('extras-deck');
  const clueDeck   = byId('clue-deck');
  const finished = [];
  handCards.forEach((c, i) => finished.push(flyToDeck(c, extrasDeck, { delay: i * 25 }).finished));
  clueCards.forEach((c, i) => finished.push(flyToDeck(c, clueDeck,   { delay: i * 25 }).finished));
  if (!finished.length) return Promise.resolve();
  return Promise.all(finished).catch(() => {}).then(() => {
    // Both decks do a quick shuffle wobble; resolve when wobble ends.
    extrasDeck.classList.add('shuffling');
    clueDeck.classList.add('shuffling');
    sfx.shuffle();
    return new Promise(resolve => setTimeout(() => {
      extrasDeck.classList.remove('shuffling');
      clueDeck.classList.remove('shuffling');
      resolve();
    }, 380));
  });
}

// Shrink a text element's font size by 1px at a time until it stops overflowing
// either dimension of its parent card. Uses the element's own scrollWidth vs
// clientWidth (standard overflow check) and the card's available content height
// (computed from its padding) for accurate measurement.
function autoFitText(el, startPx, minPx) {
  if (!el) return;
  const card = el.closest('.card');
  if (!card) return;
  let px = startPx;
  el.style.fontSize = px + 'px';

  const cs = getComputedStyle(card);
  const padTop    = parseFloat(cs.paddingTop)    || 0;
  const padBottom = parseFloat(cs.paddingBottom) || 0;
  const availH    = card.clientHeight - padTop - padBottom - 4;   // tiny extra margin

  let guard = 0;
  while (guard++ < 36) {
    const overflowsW = el.scrollWidth  > el.clientWidth;            // a single word wider than its line
    const overflowsH = el.scrollHeight > availH;                    // wrapped text too tall
    if ((!overflowsW && !overflowsH) || px <= minPx) break;
    px -= 1;
    el.style.fontSize = px + 'px';
  }
}

function renderHandCard(c) {
  const g = state.game;
  const card = el('div', {
    class: 'card hand-card' + (g.wrongThisRound.has(c.id) ? ' eliminated' : ''),
    'data-id': c.id,
    'data-type': c.type,
  });
  card.append(
    el('div', { class: 'card-emblem' }, TYPE_SYMBOL[c.type] || '✦'),
    el('div', { class: 'card-title' }, c.title),
  );
  if (!g.wrongThisRound.has(c.id)) card.onclick = () => playCard(c.id);
  return card;
}

// ---------- helpers ----------

function byId(id) { return document.getElementById(id); }
function toRoman(n) {
  const map = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
  return map[n] || String(n);
}
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) n.append(k.nodeType ? k : document.createTextNode(k));
  return n;
}

// A clue is either a plain string (text buzzword) or an object { img: "path" }.
function isImageClue(c) { return c && typeof c === 'object' && typeof c.img === 'string'; }
// Click-to-enlarge lightbox for image clues. Click anywhere on the overlay
// (including the image) to dismiss; ESC also closes it.
function openImageLightbox(src) {
  closeImageLightbox();
  const overlay = el('div', { class: 'image-lightbox', id: 'image-lightbox' });
  overlay.append(el('img', { src, alt: 'enlarged clue image' }));
  overlay.addEventListener('click', closeImageLightbox);
  document.body.append(overlay);
  requestAnimationFrame(() => overlay.classList.add('open'));
  if (typeof sfx !== 'undefined') sfx.click();
}
function closeImageLightbox() {
  const overlay = byId('image-lightbox');
  if (overlay) overlay.remove();
}
// Shuffle that biases image clues toward the front of the reveal order.
// Each clue gets a sort key; images draw their key from a narrower range
// near 0, so they almost always end up in the first ~2 reveals, with enough
// noise that the exact slot still varies. Cards with no image clues behave
// like a uniform shuffle.
function shuffleWithImageBias(arr) {
  return arr
    .map(c => ({ c, k: isImageClue(c) ? Math.random() * 0.25 : Math.random() }))
    .sort((a, b) => a.k - b.k)
    .map(o => o.c);
}
// Append the right body content to a .clue-card based on the clue shape.
function appendClueBody(card, clue) {
  if (isImageClue(clue)) {
    card.classList.add('has-image');
    card.append(el('img', { class: 'clue-image', src: clue.img, alt: 'visual clue', loading: 'eager' }));
  } else {
    card.append(el('div', { class: 'clue-text' }, clue));
  }
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } }
function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

let toastTimer = null;
function toast(text, kind = 'info', ms = 1100) {
  const t = byId('toast');
  t.textContent = text;
  t.className = '';                  // strip everything
  t.classList.add(kind, 'show');      // visual style + visibility (#toast styles in styles.css)
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.classList.remove('show'); }, ms);
}

// Fallback stub data shown only when data/cards.json fails to load (e.g. file:// access).
// Three example cards from one brick so the brick-grouping UI is browsable.
const STUB_CARDS = [
  { id:'54-1', title:'Calcium Oxalate Stones', brick_id:'54', brick_title:'Renal Stones', week:3, type:'disease',
    buzzwords:['flank pain radiating to groin','most common kidney stone type','Crohn disease or bariatric surgery','low urinary citrate inhibitor','hyperparathyroidism mobilizes bone calcium','high urine calcium and oxalate','thiazides and citrate for prevention','envelope or dumbbell urine crystals'] },
  { id:'54-3', title:'Struvite Stones', brick_id:'54', brick_title:'Renal Stones', week:3, type:'disease',
    buzzwords:['recurrent upper urinary tract infections','alkaline urine pH','magnesium ammonium phosphate composition','urease-positive bacteria split urea','Proteus, Klebsiella, Ureaplasma organisms','large branching renal pelvis cast','staghorn calculus on imaging','coffin-lid shaped crystals'] },
  { id:'47-1', title:'Anti-GBM Disease (Goodpasture Syndrome)', brick_id:'47', brick_title:'Anti-GBM Disease (Goodpasture Syndrome)', week:3, type:'disease',
    buzzwords:['hemoptysis and hematuria together','young smoker with cough and renal failure','rapidly progressive glomerulonephritis','pulmonary-renal syndrome','type II hypersensitivity reaction','antibodies against alpha-3 chain of type IV collagen','crescentic glomerulonephritis on biopsy','linear IgG along glomerular basement membrane'] },
];

// Sticky hover lift for hand and clue cards. A hovered card rises out from under
// the cursor; with plain :hover the cursor then falls off the card's bottom edge,
// the card drops back under it, lifts again, and it flickers. Instead the lift is
// a class that stays on while the pointer is over the card's resting spot OR its
// lifted spot, and only moves to another card once the pointer leaves both.
(function stickyLift() {
  const SEL = '.hand-row .hand-card:not(.eliminated), .clue-pile .clue-card';
  let lifted = null, rest = null;
  const inside = (r, x, y) => r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  const drop = () => { if (lifted) lifted.classList.remove('lift'); lifted = rest = null; };
  document.addEventListener('pointermove', e => {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    const x = e.clientX, y = e.clientY;
    if (lifted) {
      if (lifted.isConnected && lifted.matches(SEL) &&
          (inside(rest, x, y) || inside(lifted.getBoundingClientRect(), x, y))) return;
      drop();
    }
    const t = e.target.closest && e.target.closest(SEL);
    if (t) { rest = t.getBoundingClientRect(); lifted = t; t.classList.add('lift'); }
  }, { passive: true });
  document.documentElement.addEventListener('mouseleave', drop);
})();
