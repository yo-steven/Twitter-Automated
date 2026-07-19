'use strict';

const LABELS = {
  hook_build:           'Hook + Build  [A]',
  raw_truth:            'Raw Truth  [A]',
  numbered_list:        'Numbered List  [B]',
  real_list:            'Real List  [B]',
  story_twist:          'Story + Twist  [C]',
  real_moment:          'Real Moment  [C]',
  contrarian:           'Contrarian  [D]',
  vs_reality:           'vs. Reality  [D]',
  identity_take:        'Identity Take  [E]',
  show_more_bait:       'Show More Bait  [F]',
  psych_hot_take:       'Psych Hot Take',
  psych_observation:    'Psych Observation',
  psych_reframe:        'Psych Reframe',
  challenge:            'Challenge',
  extend_hot_take:      'Extend + Hot Take',
  competing_quote:      'Competing Quote',
  personal_proof:       'Personal Proof',
  sharp_question:       'Sharp Question',
  extend_deeper:        'Extend Deeper',
  flip_it:              'Flip It',
  hot_take_response:    'Hot Take Response',
  // feed reply
  hyperbole:            'Hyperbole',
  misdirection:         'Misdirection',
  juxtaposition:        'Juxtaposition',
  assumption_challenge: 'Assumption Challenge',
  reframe_question:     'Reframe Question',
  consequences_question:'Consequences Question',
};

const LONG_TYPES  = new Set(['argument', 'experience', 'deconstruction']);
const NAVAL_TYPES = new Set(['challenge', 'personal_proof', 'extend_deeper', 'flip_it', 'hot_take_response']);

const state = {
  naval:      { tweets: [], method: '', loaded: false, loading: false },
  spark:      { results: [] },
  reply:      { results: [] },
  bank:       { results: [] },
  long:       { results: [] },
  navalReply: { results: [], selectedTweet: null },
  feed: {
    tweets:          [],
    loaded:          false,
    loading:         false,
    // reply panel
    activeCard:      null,   // { tweet } object
    replies:         [],
    repliesLoading:  false,
    // edit overlay
    editActive:      false,
    editReply:       null,   // { content, method, group }
    editTweetId:     '',
  },
  activeTab: 'spark',
};

const $ = id => document.getElementById(id);

const loginScreen   = $('login-screen');
const appScreen     = $('app-screen');
const passwordInput = $('password-input');
const loginBtn      = $('login-btn');
const loginError    = $('login-error');
const logoutBtn     = $('logout-btn');
const tabBtns       = document.querySelectorAll('.tab-btn');
const navalStatus   = $('naval-status');

const panels = {
  spark: $('panel-spark'),
  reply: $('panel-reply'),
  bank:  $('panel-bank'),
  long:  $('panel-long'),
  naval: $('panel-naval'),
  feed:  $('panel-feed'),
};

// ── Auth ───────────────────────────────────────────────────────────────────────
async function checkAuth() {
  try { const r = await fetch('/api/check'); return r.ok; } catch { return false; }
}

async function login() {
  const pw = passwordInput.value.trim();
  if (!pw) return;
  loginBtn.disabled = true; loginBtn.textContent = '...';
  loginError.classList.add('hidden');
  try {
    const res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) });
    if (res.ok) { showApp(); }
    else {
      const d = await res.json();
      loginError.textContent = d.error || 'Wrong password';
      loginError.classList.remove('hidden');
      passwordInput.value = ''; passwordInput.focus();
    }
  } catch { loginError.textContent = 'Network error'; loginError.classList.remove('hidden'); }
  finally { loginBtn.disabled = false; loginBtn.textContent = 'Enter →'; }
}

async function logout() {
  await fetch('/api/logout', { method: 'POST' }).catch(() => {});
  location.reload();
}

async function boot() {
  if (await checkAuth()) { showApp(); }
  else { loginScreen.classList.remove('hidden'); appScreen.classList.add('hidden'); setTimeout(() => passwordInput.focus(), 50); }
}

function showApp() {
  loginScreen.classList.add('hidden');
  appScreen.classList.remove('hidden');
}

// ── Tabs ───────────────────────────────────────────────────────────────────────
function switchTab(tab) {
  state.activeTab = tab;
  tabBtns.forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  Object.entries(panels).forEach(([k, el]) => {
    el.classList.toggle('active', k === tab);
    el.classList.toggle('hidden', k !== tab);
  });
  // Re-render persisted results for text-only tabs
  const containerMap = { spark: 'spark-results', reply: 'reply-results', bank: 'bank-results', long: 'long-results' };
  const cid = containerMap[tab];
  if (cid && state[tab]?.results?.length > 0) {
    if (tab === 'reply') renderReplyResults($('reply-results'), state.reply.results);
    else renderResults($(cid), state[tab].results, tab);
  }
  if (tab === 'naval') {
    if (!state.naval.loaded && !state.naval.loading) loadNavalTweets();
    else if (state.naval.loaded) renderNavalTweets(state.naval.tweets);
  }
  if (tab === 'feed' && state.feed.loaded) {
    renderFeedTweets(state.feed.tweets);
  }
}

tabBtns.forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));

// ── Naval Load ─────────────────────────────────────────────────────────────────
async function loadNavalTweets(force = false) {
  if ((state.naval.loaded || state.naval.loading) && !force) return;
  state.naval.loading = true;
  setNavalStatus('⟳ Fetching @naval…', '');
  $('naval-tweets-list').innerHTML = `<div class="loading-card"><span class="spinner naval-spin"></span>Loading @naval's posts…</div>`;
  try {
    const res = await fetch('/api/naval');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.naval.tweets  = data.tweets || [];
    state.naval.method  = data.method || '';
    state.naval.loaded  = true; state.naval.loading = false;
    const isFallback = state.naval.method.includes('fallback') || state.naval.method.includes('Curated');
    setNavalStatus('✓ ' + state.naval.method, isFallback ? 'warn' : 'ok');
    if (state.activeTab === 'naval') renderNavalTweets(state.naval.tweets);
  } catch (e) {
    state.naval.loading = false;
    setNavalStatus('⚠ Could not load @naval', 'warn');
    $('naval-tweets-list').innerHTML = `<div class="empty-hint">Could not fetch. Tap refresh to retry.</div>`;
  }
}

function setNavalStatus(text, cls) {
  [navalStatus, $('naval-fetch-status')].forEach(el => {
    if (!el) return;
    el.textContent = text;
    el.className = 'status-line' + (cls ? ' ' + cls : '');
  });
}

function renderNavalTweets(tweets) {
  const container = $('naval-tweets-list');
  if (!tweets || tweets.length === 0) { container.innerHTML = '<div class="empty-hint">No posts loaded.</div>'; return; }
  container.innerHTML = tweets.map((t, i) => {
    const dateStr = t.date && t.date !== 'classic' ? formatDate(t.date) : 'classic';
    return `<div class="naval-tweet-card" data-idx="${i}">
      <div class="naval-tweet-meta">
        <div class="naval-avatar">N</div>
        <span class="naval-name">Naval</span>
        <span class="naval-date">${esc(dateStr)}</span>
      </div>
      <div class="naval-tweet-text">${esc(t.text)}</div>
      <div class="naval-tweet-footer"><button class="reply-trigger-btn" data-idx="${i}">Spark posts from this →</button></div>
    </div>`;
  }).join('');
}

function formatDate(iso) {
  try {
    const d = new Date(iso), now = new Date(), diff = Math.floor((now - d) / 1000);
    if (diff < 60)   return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    return Math.floor(diff / 86400) + 'd ago';
  } catch { return ''; }
}

// Naval tweet card click → spark posts
document.addEventListener('click', e => {
  const btn = e.target.closest('.reply-trigger-btn');
  if (!btn) return;
  const panel = btn.closest('#naval-tweets-list');
  if (!panel) return;
  const idx   = parseInt(btn.dataset.idx, 10);
  const tweet = state.naval.tweets[idx];
  if (!tweet) return;
  state.navalReply.selectedTweet = tweet;
  $('selected-naval-tweet').textContent = tweet.text;
  $('naval-reply-panel').classList.remove('hidden');
  generateNavalPosts(tweet.text);
});

$('naval-back-btn').addEventListener('click', () => {
  $('naval-reply-panel').classList.add('hidden');
});

$('naval-refresh-btn').addEventListener('click', () => loadNavalTweets(true));

async function generateNavalPosts(tweetText) {
  const container = $('naval-reply-results');
  container.innerHTML = `<div class="loading-card" style="margin:12px 0"><span class="spinner naval-spin"></span>Generating posts<span class="loading-dots"></span></div>`;
  try {
    const res = await fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'naval_reply', input: tweetText }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    state.navalReply.results = data.results;
    container.innerHTML = data.results.map((item, i) => {
      const label = LABELS[item.type] || item.type;
      return `<div class="result-card" style="animation-delay:${i * 0.06}s">
        <div class="result-tag naval-tag">${esc(label)}</div>
        <div class="result-body">${esc(item.content || '')}</div>
        <div class="result-footer"><button class="copy-btn" data-idx="${i}" data-mode="navalReply">Copy</button></div>
      </div>`;
    }).join('') + '<div style="height:40px"></div>';
  } catch (e) {
    container.innerHTML = `<div class="loading-card" style="color:#ff6b6b;border-color:#3a2020">⚠ ${esc(e.message)}</div>`;
  }
}

// ── Render ─────────────────────────────────────────────────────────────────────
function renderResults(container, results, stateKey) {
  if (!results || results.length === 0) { container.innerHTML = '<div class="empty-hint">Nothing yet — generate something.</div>'; return; }
  if (stateKey && state[stateKey]) state[stateKey].results = results;
  const isLong = stateKey === 'long';
  container.innerHTML = results.map((item, i) => {
    const label   = LABELS[item.type] || item.type;
    const cardCls = isLong ? 'result-card long-card' : 'result-card';
    const tagCls  = isLong ? 'result-tag long-tag'   : 'result-tag';
    const bodyCls = isLong ? 'result-body long-body'  : 'result-body';
    return `<div class="${cardCls}" style="animation-delay:${i * 0.06}s">
      <div class="${tagCls}">${esc(label)}</div>
      <div class="${bodyCls}">${esc(item.content || '')}</div>
      <div class="result-footer"><button class="copy-btn" data-idx="${i}" data-mode="${stateKey}">Copy</button></div>
    </div>`;
  }).join('');
}

function renderReplyResults(container, results) {
  if (!results || results.length === 0) { container.innerHTML = '<div class="empty-hint">Nothing yet — paste a tweet above.</div>'; return; }
  state.reply.results = results;
  const single   = results.filter(r => r.group === 'single' || r.group === 'comedic');
  const combined = results.filter(r => r.group === 'combined');
  const singleFinal   = single.length   ? single   : results.slice(0, 14);
  const combinedFinal = combined.length ? combined : results.slice(14);
  const renderCard = (item, globalIdx) => {
    const method  = (item.method || item.type || '').replace(/_/g, ' ');
    const isCombo = item.group === 'combined';
    return `<div class="result-card ${isCombo ? 'combined-card' : ''}" style="animation-delay:${globalIdx * 0.04}s">
      <div class="result-tag ${isCombo ? 'combined-tag' : 'comedic-tag'}">${esc(method.toUpperCase())}</div>
      <div class="result-body">${esc(item.content || '')}</div>
      <div class="result-footer"><button class="copy-btn" data-idx="${globalIdx}" data-mode="reply">Copy</button></div>
    </div>`;
  };
  container.innerHTML =
    `<div class="group-header">Single Device — ${singleFinal.length} replies</div>` +
    singleFinal.map((item, i) => renderCard(item, i)).join('') +
    `<div class="group-header combined-header">Combined Devices — ${combinedFinal.length} replies</div>` +
    combinedFinal.map((item, i) => renderCard(item, singleFinal.length + i)).join('') +
    '<div style="height:60px"></div>';
}

function renderLoading(container, msg, spinCls = '') {
  container.innerHTML = `<div class="loading-card"><span class="spinner ${spinCls}"></span>${msg}<span class="loading-dots"></span></div>`;
}

setInterval(() => {
  document.querySelectorAll('.loading-dots').forEach(el => { const d = el._d || 0; el.textContent = '.'.repeat((d % 3) + 1); el._d = d + 1; });
}, 400);

// ── Copy ───────────────────────────────────────────────────────────────────────
document.addEventListener('click', async e => {
  const btn = e.target.closest('.copy-btn');
  if (!btn) return;
  const idx     = parseInt(btn.dataset.idx, 10);
  const mode    = btn.dataset.mode;
  const results = mode === 'navalReply' ? state.navalReply.results : state[mode]?.results;
  if (!results?.[idx]) return;
  const text = results[idx].content;
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
  }
  btn.textContent = 'Copied ✓'; btn.classList.add('copied');
  setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 2000);
});

// ── SPARK ──────────────────────────────────────────────────────────────────────
async function runSpark() {
  const btn = $('spark-btn'); btn.disabled = true;
  renderLoading($('spark-results'), 'Generating posts');
  try {
    const res  = await fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'spark', input: $('spark-input').value.trim(), navalTweets: state.naval.tweets }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    renderResults($('spark-results'), data.results, 'spark');
  } catch (e) { $('spark-results').innerHTML = `<div class="loading-card" style="color:#ff6b6b;border-color:#3a2020">⚠ ${esc(e.message)}</div>`; }
  finally { btn.disabled = false; }
}
$('spark-btn').addEventListener('click', runSpark);
$('spark-input').addEventListener('keydown', e => { if (e.key === 'Enter') runSpark(); });

// ── REPLY ──────────────────────────────────────────────────────────────────────
async function runReply() {
  if (!$('reply-input').value.trim()) { $('reply-input').focus(); return; }
  const btn = $('reply-btn'); btn.disabled = true;
  renderLoading($('reply-results'), 'Generating replies');
  try {
    const res  = await fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'reply', input: $('reply-input').value.trim() }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    renderReplyResults($('reply-results'), data.results);
  } catch (e) { $('reply-results').innerHTML = `<div class="loading-card" style="color:#ff6b6b;border-color:#3a2020">⚠ ${esc(e.message)}</div>`; }
  finally { btn.disabled = false; }
}
$('reply-btn').addEventListener('click', runReply);

// ── BANK ───────────────────────────────────────────────────────────────────────
async function runBank() {
  if (!$('bank-input').value.trim()) { $('bank-input').focus(); return; }
  const btn = $('bank-btn'); btn.disabled = true;
  renderLoading($('bank-results'), 'Polishing your idea');
  try {
    const res  = await fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'bank', input: $('bank-input').value.trim() }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    renderResults($('bank-results'), data.results, 'bank');
  } catch (e) { $('bank-results').innerHTML = `<div class="loading-card" style="color:#ff6b6b;border-color:#3a2020">⚠ ${esc(e.message)}</div>`; }
  finally { btn.disabled = false; }
}
$('bank-btn').addEventListener('click', runBank);

// ── LONG / PSYCH ───────────────────────────────────────────────────────────────
async function runLong() {
  const btn = $('long-btn'); btn.disabled = true;
  renderLoading($('long-results'), 'Finding psychology concepts', 'long-spin');
  try {
    const res  = await fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'long', input: $('long-input').value.trim(), navalTweets: state.naval.tweets }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    renderResults($('long-results'), data.results, 'long');
  } catch (e) { $('long-results').innerHTML = `<div class="loading-card" style="color:#ff6b6b;border-color:#3a2020">⚠ ${esc(e.message)}</div>`; }
  finally { btn.disabled = false; }
}
$('long-btn').addEventListener('click', runLong);
$('long-input').addEventListener('keydown', e => { if (e.key === 'Enter') runLong(); });

// ══════════════════════════════════════════════════════════════════════════════
// ── FEED ──────────────────────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

// ─ Scrape feed ────────────────────────────────────────────────────────────────
async function runFeedScrape() {
  const btn = $('feed-scrape-btn');
  const statusEl = $('feed-status');
  const list     = $('feed-tweets-list');

  btn.disabled = true;
  state.feed.loaded   = false;
  state.feed.loading  = true;
  statusEl.className  = 'status-line';
  statusEl.textContent = '⟳ Logging in and loading feed…';
  list.innerHTML = `<div class="loading-card"><span class="spinner feed-spin"></span>Connecting to Twitter<span class="loading-dots"></span></div>`;

  try {
    const res  = await fetch('/api/feed');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    state.feed.tweets  = data.tweets || [];
    state.feed.loaded  = true;
    state.feed.loading = false;

    if (data.warning) {
      statusEl.className   = 'status-line warn';
      statusEl.textContent = '⚠ ' + data.warning;
    } else {
      statusEl.className   = 'status-line ok';
      statusEl.textContent = `✓ ${state.feed.tweets.length} posts loaded`;
    }
    renderFeedTweets(state.feed.tweets);
  } catch (e) {
    state.feed.loading = false;
    statusEl.className   = 'status-line warn';
    statusEl.textContent = '⚠ ' + e.message;
    list.innerHTML = `<div class="empty-hint">Failed to load feed.<br>${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
  }
}

$('feed-scrape-btn').addEventListener('click', runFeedScrape);

// ─ Render feed tweet list ─────────────────────────────────────────────────────
function renderFeedTweets(tweets) {
  const container = $('feed-tweets-list');
  if (!tweets || tweets.length === 0) {
    container.innerHTML = '<div class="empty-hint">No posts found. Try scraping again.</div>';
    return;
  }
  container.innerHTML = tweets.map((t, i) => {
    const initial = (t.name || t.username || '?')[0].toUpperCase();
    const handle  = t.username ? '@' + t.username : '';
    const dateStr = t.date ? formatDate(t.date) : '';
    return `<div class="feed-tweet-card" data-feed-idx="${i}">
      <div class="feed-tweet-meta">
        <div class="feed-avatar">${esc(initial)}</div>
        <div>
          <div class="feed-author-name">${esc(t.name || t.username || 'Unknown')}</div>
          <div class="feed-author-handle">${esc(handle)}</div>
        </div>
        <span class="feed-tweet-date">${esc(dateStr)}</span>
      </div>
      <div class="feed-tweet-text">${esc(t.text)}</div>
      <div class="feed-tweet-footer">
        <button class="feed-reply-trigger-btn" data-feed-idx="${i}">Generate 6 Replies →</button>
      </div>
    </div>`;
  }).join('');
}

// ─ Tap a feed card → generate 6 replies ──────────────────────────────────────
document.addEventListener('click', e => {
  const btn = e.target.closest('.feed-reply-trigger-btn');
  if (!btn) return;
  const idx   = parseInt(btn.dataset.feedIdx, 10);
  const tweet = state.feed.tweets[idx];
  if (!tweet) return;
  openFeedReplyPanel(tweet);
});

function openFeedReplyPanel(tweet) {
  state.feed.activeCard = tweet;
  state.feed.replies    = [];

  // Show the reply panel overlay
  const panel = $('feed-reply-panel');
  $('feed-selected-tweet').textContent = tweet.text;
  $('feed-reply-results').innerHTML = '';
  panel.classList.remove('hidden');
  panel.scrollTop = 0;

  generateFeedReplies(tweet);
}

$('feed-back-btn').addEventListener('click', () => {
  $('feed-reply-panel').classList.add('hidden');
  state.feed.activeCard = null;
});

async function generateFeedReplies(tweet) {
  const container = $('feed-reply-results');
  container.innerHTML = `<div class="loading-card" style="margin:12px 0"><span class="spinner feed-spin"></span>Generating 6 replies<span class="loading-dots"></span></div>`;

  try {
    const res  = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'feed_reply', input: tweet.text }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);

    state.feed.replies = data.results || [];
    renderFeedReplies(container, state.feed.replies, tweet);
  } catch (e) {
    container.innerHTML = `<div class="loading-card" style="color:#ff6b6b;border-color:#3a2020">⚠ ${esc(e.message)}</div>`;
  }
}

function renderFeedReplies(container, results, tweet) {
  if (!results || results.length === 0) {
    container.innerHTML = '<div class="empty-hint">No replies generated.</div>';
    return;
  }

  const funny    = results.filter(r => r.group === 'funny');
  const bsq      = results.filter(r => r.group === 'bs_question');

  const renderCard = (item, globalIdx) => {
    const method  = (item.method || item.type || '').replace(/_/g, ' ');
    const isBs    = item.group === 'bs_question';
    const cardCls = isBs ? 'result-card bs-card' : 'result-card';
    const tagCls  = isBs ? 'result-tag bs-tag'    : 'result-tag comedic-tag';
    return `<div class="${cardCls}" style="animation-delay:${globalIdx * 0.05}s">
      <div class="${tagCls}">${esc(method.toUpperCase())}</div>
      <div class="result-body">${esc(item.content || '')}</div>
      <div class="result-footer">
        <button class="copy-btn" data-feed-reply-idx="${globalIdx}">Copy</button>
        <button class="feed-select-btn" data-feed-reply-idx="${globalIdx}">Select →</button>
      </div>
    </div>`;
  };

  let html = '';
  if (funny.length)    html += `<div class="group-header comedic-tag" style="padding-top:12px">Funny — ${funny.length}</div>` + funny.map((item, i) => renderCard(item, i)).join('');
  if (bsq.length)      html += `<div class="group-header bs-header">BS-Calling Questions — ${bsq.length}</div>` + bsq.map((item, i) => renderCard(item, funny.length)).join('');
  html += '<div style="height:60px"></div>';
  container.innerHTML = html;
}

// ─ Copy from feed reply panel ─────────────────────────────────────────────────
document.addEventListener('click', async e => {
  const copyBtn = e.target.closest('[data-feed-reply-idx]');
  if (!copyBtn) return;
  if (!copyBtn.classList.contains('copy-btn') && !copyBtn.classList.contains('feed-select-btn')) return;

  const idx  = parseInt(copyBtn.dataset.feedReplyIdx, 10);
  const item = state.feed.replies[idx];
  if (!item) return;

  // "Select" → open edit overlay
  if (copyBtn.classList.contains('feed-select-btn')) {
    openFeedEditOverlay(item);
    return;
  }

  // "Copy"
  const text = item.content;
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
  }
  copyBtn.textContent = 'Copied ✓'; copyBtn.classList.add('copied');
  setTimeout(() => { copyBtn.textContent = 'Copy'; copyBtn.classList.remove('copied'); }, 2000);
});

// ─ Edit overlay ───────────────────────────────────────────────────────────────
function openFeedEditOverlay(item) {
  const tweet = state.feed.activeCard;
  state.feed.editActive  = true;
  state.feed.editReply   = item;
  state.feed.editTweetId = tweet?.id || '';

  // Populate edit context (the original tweet, truncated)
  const ctx = tweet ? `Replying to: "${tweet.text.slice(0, 120)}${tweet.text.length > 120 ? '…' : ''}"` : '';
  $('feed-edit-context').textContent = ctx;

  // Populate textarea
  const ta = $('feed-edit-textarea');
  ta.value = item.content || '';
  updateCharCount();

  // Hide any previous send status
  const statusEl = $('feed-send-status');
  statusEl.className = 'feed-send-status hidden';
  statusEl.textContent = '';

  $('feed-send-btn').disabled = false;
  $('feed-edit-overlay').classList.remove('hidden');
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

function updateCharCount() {
  const ta  = $('feed-edit-textarea');
  const el  = $('feed-char-count');
  const len = ta.value.length;
  const rem = 280 - len;
  el.textContent = rem;
  el.classList.toggle('over', rem < 0);
}

$('feed-edit-textarea').addEventListener('input', updateCharCount);

$('feed-edit-cancel').addEventListener('click', () => {
  $('feed-edit-overlay').classList.add('hidden');
  state.feed.editActive = false;
});

// ─ Open in X button ───────────────────────────────────────────────────────────
$('feed-open-btn').addEventListener('click', () => {
  const text    = $('feed-edit-textarea').value.trim();
  const tweetId = state.feed.editTweetId;

  if (!text) return;

  let url = 'https://x.com/intent/tweet?';
  const params = new URLSearchParams({ text });
  if (tweetId) params.set('in_reply_to', tweetId);
  url += params.toString();

  window.open(url, '_blank', 'noopener,noreferrer');
});

// ─ Send directly button ───────────────────────────────────────────────────────
$('feed-send-btn').addEventListener('click', async () => {
  const text    = $('feed-edit-textarea').value.trim();
  const tweetId = state.feed.editTweetId;

  if (!text) return;
  if (text.length > 280) {
    showFeedSendStatus('Tweet is over 280 characters — shorten it first.', 'error');
    return;
  }

  const btn = $('feed-send-btn');
  btn.disabled   = true;
  btn.textContent = 'Sending…';
  const statusEl  = $('feed-send-status');
  statusEl.className   = 'feed-send-status hidden';
  statusEl.textContent = '';

  try {
    const res  = await fetch('/api/feed/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tweetId, text }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    showFeedSendStatus('✓ Sent!', 'success');
    btn.textContent = 'Sent ✓';
    // Auto-close overlay after 1.4s
    setTimeout(() => {
      $('feed-edit-overlay').classList.add('hidden');
      state.feed.editActive = false;
      btn.disabled    = false;
      btn.textContent = 'Send Directly';
    }, 1400);
  } catch (e) {
    showFeedSendStatus('⚠ ' + e.message, 'error');
    btn.disabled    = false;
    btn.textContent = 'Send Directly';
  }
});

function showFeedSendStatus(msg, type) {
  const el = $('feed-send-status');
  el.textContent = msg;
  el.className   = `feed-send-status ${type}`;
}

// ══════════════════════════════════════════════════════════════════════════════
// ── Misc ───────────────────────────────────────────────────────────────────────
function esc(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/\n/g, '<br>');
}

loginBtn.addEventListener('click', login);
passwordInput.addEventListener('keydown', e => { if (e.key === 'Enter') login(); });
logoutBtn.addEventListener('click', logout);

boot();