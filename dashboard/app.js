// app.js — the radar page: a sortable, filterable board of every protocol that
// records no token, ranked by the implied value the model in lib/model.ts gives
// it, with a detail drawer per protocol (the value's arithmetic and the farm
// plan) and a second view for the protocols whose token already trades — the
// peers the multiples were learned from. State can be staged from the query
// string (?open=<slug>, ?cat=<category>, ?watch=1, ?view=live), which is how
// the entry's screenshots were taken.

const D = window.RADAR_DATA;
const main = document.getElementById('board');

const state = {
  view: 'radar',
  q: '',
  cat: '',
  chain: '',
  watch: false,
  sort: 'implied_value_usd',
  dir: -1,
  shown: 50,
  open: null,
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const money = (n) => {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
  return `$${n}`;
};
const pct = (v) => v === null ? '<span class="flat">—</span>'
  : `<span class="${v > 0.05 ? 'up' : v < -0.05 ? 'down' : 'flat'}">${v > 0 ? '+' : ''}${v.toFixed(1)}%</span>`;
const age = (d) => d === null ? '—' : d >= 730 ? `${(d / 365).toFixed(1)}y` : d >= 60 ? `${Math.round(d / 30)}mo` : `${d}d`;

function categories() {
  return [...new Set(D.rows.map((r) => r.category).filter(Boolean))].sort();
}
function chains() {
  return [...new Set(D.rows.flatMap((r) => r.chains))].sort();
}

function filtered() {
  let rows = D.rows;
  if (state.watch) rows = rows.filter((r) => r.watchlist);
  if (state.cat) rows = rows.filter((r) => r.category === state.cat);
  if (state.chain) rows = rows.filter((r) => r.chains.includes(state.chain));
  if (state.q) {
    const q = state.q.toLowerCase();
    rows = rows.filter((r) => r.name.toLowerCase().includes(q) || r.slug.includes(q));
  }
  const k = state.sort;
  rows = [...rows].sort((a, b) => {
    const av = a[k] ?? -Infinity, bv = b[k] ?? -Infinity;
    const cmp = av < bv ? -1 : av > bv ? 1 : (a.slug < b.slug ? -1 : 1);
    return state.dir === -1 ? -cmp : cmp;
  });
  return rows;
}


// Confidence and risk, read off the row's own evidence: how many trading
// peers priced it, how wide its band is, and which way its TVL is moving.
function flags(r) {
  const f = [];
  if (r.peer_count <= 2) f.push(['thin peers', 'warn']);
  if (r.change_7d !== null && r.change_7d < -5) f.push(['TVL sliding', 'warn']);
  if (r.change_7d !== null && r.change_7d > 5) f.push(['TVL surging', 'good']);
  if (r.age_days !== null && r.age_days > 1095) f.push(['3y+ tokenless', 'warn']);
  if (r.chains.length >= 8) f.push(['spread thin', 'warn']);
  return f;
}
function confidence(r) {
  const band = Math.log(r.implied_high_usd / r.implied_low_usd);
  const score = Math.min(1, r.peer_count / 12) * 0.6 + Math.max(0, 1 - band / 3.2) * 0.4;
  return score >= 0.62 ? 'High' : score >= 0.42 ? 'Medium' : 'Low';
}
// Start here: the three farms with the best value per unit of effort —
// implied value weighted by confidence, discounted for an expensive stake
// and mainnet gas. One per category, so the picks are not three of a kind.
function topPicks() {
  const stakeCost = (r) => r.plan_stake.includes('2,000') ? 3 : r.plan_stake.includes('1,000') ? 2.2
    : r.plan_stake.includes('500') ? 1.6 : 1.2;
  const gasCost = (r) => r.plan_gas.includes('mainnet') || r.plan_gas.includes('$8') ? 1.8 : 1;
  const confW = { High: 1, Medium: 0.8, Low: 0.55 };
  const scored = D.rows.map((r) => ({
    r, score: r.expected_value_usd * confW[confidence(r)] / (stakeCost(r) * gasCost(r)),
  })).sort((a, b) => b.score - a.score);
  const picks = []; const cats = new Set();
  for (const { r } of scored) {
    if (cats.has(r.category)) continue;
    cats.add(r.category); picks.push(r);
    if (picks.length === 3) break;
  }
  return picks;
}
function picksStrip() {
  const cards = topPicks().map((r, i) => `
    <button class="pick" data-slug="${esc(r.slug)}">
      <span class="pick-k">START HERE · #${i + 1} VALUE PER EFFORT</span>
      <span class="pick-name">${esc(r.name)}</span>
      <span class="pick-meta">${esc(r.category ?? '—')} · ${money(r.implied_value_usd)} if it launches · ${Math.round(r.launch_odds * 100)}% odds · EV ${money(r.expected_value_usd)}</span>
      <span class="pick-plan">Stake ${esc(r.plan_stake)} · ${esc(r.plan_gas)} · ${esc(r.plan_horizon)}</span>
      <span class="pick-flags">${flags(r).map(([t, c]) => `<em class="${c}">${t}</em>`).join('') || '<em class="good">no red flags</em>'}</span>
    </button>`).join('');
  return `<section class="picks">${cards}</section>`;
}

function header() {
  const totalImplied = D.rows.reduce((s, r) => s + r.implied_value_usd, 0);
  const watchCount = D.rows.filter((r) => r.watchlist).length;
  return `
  <header class="masthead">
    <h1><span class="dot">◉</span> PRE-TOKEN RADAR</h1>
    <p class="sub">Every protocol in the snapshot that <b>records no token</b>, ranked by what a launch
    would be worth if its record stayed as it is — TVL priced at its category's own trading multiple
    with diminishing scale, adjusted for chain spread, seven-day momentum and how long it has run tokenless.
    The model is checked leave-one-out against the snapshot's own trading protocols before the board
    is written. Click a row for the arithmetic, its uncertainty band and the farm plan.
    Snapshot of ${esc(D.as_of)}.</p>
    <div class="stats">
      <div class="stat"><div class="k">Protocols scanned</div><div class="v">${D.scanned}</div></div>
      <div class="stat"><div class="k">Pre-token, ranked</div><div class="v"><em>${D.rows.length}</em></div></div>
      <div class="stat"><div class="k">On the $${Math.round(D.floor_usd / 1e6)}M+ watchlist</div><div class="v">${watchCount}</div></div>
      <div class="stat"><div class="k">Combined implied value</div><div class="v">${money(totalImplied)}</div></div>
      <div class="stat"><div class="k">Launch-odds check · AUC</div><div class="v">${D.validation.odds_auc.toFixed(2)}</div></div>
      <div class="stat"><div class="k">Model check · leave-one-out</div><div class="v">${Math.round(D.validation.within_2x * 100)}% within 2×</div></div>
    </div>
    <p class="accounting">All ${D.scanned} accounted for: <b>${D.rows.length} ranked</b> pre-token ·
    ${D.set_aside} set aside (wrapped, staked, bridged, exchange and duplicate entries that will never
    launch their own token) · ${D.scanned - D.rows.length - D.set_aside} already trading, of which the
    ${D.validation.peers} clean peers price the board. Nothing is silently dropped.</p>
  </header>`;
}

function controls() {
  const cats = categories().map((c) => `<option ${c === state.cat ? 'selected' : ''}>${esc(c)}</option>`).join('');
  const chs = chains().map((c) => `<option ${c === state.chain ? 'selected' : ''}>${esc(c)}</option>`).join('');
  return `
  <div class="controls">
    <div class="ctl"><label for="q">Search</label><input id="q" type="search" placeholder="name or slug" value="${esc(state.q)}"></div>
    <div class="ctl"><label for="cat">Category</label><select id="cat"><option value="">All categories</option>${cats}</select></div>
    <div class="ctl"><label for="chain">Chain</label><select id="chain"><option value="">All chains</option>${chs}</select></div>
    <div class="ctl check"><input id="watch" type="checkbox" ${state.watch ? 'checked' : ''}><label for="watch">Watchlist only</label></div>
    <div class="views">
      <button id="v-radar" class="${state.view === 'radar' ? 'on' : ''}">Pre-token board</button>
      <button id="v-live" class="${state.view === 'live' ? 'on' : ''}">Already trading (${D.live.length})</button>
    </div>
  </div>`;
}

const COLUMNS = [
  ['rank', '#'], ['name', 'Protocol'], ['category', 'Category'], ['chains', 'Chains'],
  ['tvl_usd', 'TVL'], ['change_7d', '7d'], ['age_days', 'Age'], ['launch_odds', 'Launch odds'],
  ['implied_value_usd', 'Implied value · EV'],
];

function board() {
  const rows = filtered();
  const shown = rows.slice(0, state.shown);
  const th = COLUMNS.map(([k, label]) => {
    const sortable = !['rank', 'name', 'category', 'chains'].includes(k) || k === 'name';
    const cls = [k === 'chains' ? 'chains' : k === 'age_days' ? 'age' : '', state.sort === k ? 'sorted' : ''].join(' ');
    return `<th class="${cls}" data-k="${k}">${label}${state.sort === k ? (state.dir === -1 ? ' ↓' : ' ↑') : ''}</th>`;
  }).join('');
  const tr = shown.map((r, i) => `
    <tr data-slug="${esc(r.slug)}" class="${state.open === r.slug ? 'sel' : ''}">
      <td>${i + 1}</td>
      <td class="name"><span class="nm">${esc(r.name)}</span>${r.watchlist ? '<span class="watch">WATCHLIST</span>' : ''}<br><span class="sl">${esc(r.slug)}</span>${flags(r).length ? `<br><span class="rowflags">${flags(r).map(([t, c]) => `<em class="${c}">${t}</em>`).join('')}</span>` : ''}</td>
      <td class="cat">${esc(r.category ?? '—')}</td>
      <td class="chains">${esc(r.chains.slice(0, 3).join(' · '))}${r.chains.length > 3 ? ` +${r.chains.length - 3}` : ''}</td>
      <td>${money(r.tvl_usd)}</td>
      <td>${pct(r.change_7d)}</td>
      <td class="age">${age(r.age_days)}</td>
      <td>${Math.round(r.launch_odds * 100)}%</td>
      <td class="implied">${money(r.implied_value_usd)}<br><span class="sl">EV ${money(r.expected_value_usd)} · band ${money(r.implied_low_usd)}–${money(r.implied_high_usd)}</span></td>
    </tr>`).join('');
  return `
  <div class="board-wrap">
    <table><thead><tr>${th}</tr></thead><tbody>${tr || '<tr><td colspan="9">No protocol matches these filters.</td></tr>'}</tbody></table>
    ${rows.length > state.shown ? `<button class="more" id="more">Show more — ${rows.length - state.shown} remaining</button>` : ''}
    <p class="count">${rows.length} protocols shown · ranked by implied value unless a column says otherwise</p>
  </div>`;
}

function liveBoard() {
  const tr = D.live.map((r, i) => `
    <tr data-slug="">
      <td>${i + 1}</td>
      <td class="name"><span class="nm">${esc(r.name)}</span><br><span class="sl">${esc(r.symbol ?? '')}</span></td>
      <td class="cat">${esc(r.category ?? '—')}</td>
      <td class="chains">—</td>
      <td>${money(r.tvl_usd)}</td>
      <td>—</td>
      <td class="age">—</td>
      <td>${r.multiple.toFixed(2)}×</td>
      <td class="implied">${money(r.mcap_usd)}</td>
    </tr>`).join('');
  return `
  <div class="board-wrap">
    <p class="count" style="margin:0 0 6px">These already trade. They are not on the board — they are the
    evidence: the board's multiples are learned from this set, category by category, leaving out the
    set-aside categories whose tokens price an exchange or a wrapped asset rather than a launch.
    The last column is market cap, not an estimate.</p>
    <table><thead><tr><th>#</th><th>Protocol</th><th>Category</th><th class="chains">Chains</th><th>TVL</th><th>7d</th><th class="age">Age</th><th>Trading ×</th><th>Market cap</th></tr></thead>
    <tbody>${tr}</tbody></table>
  </div>`;
}

function detail() {
  const r = D.rows.find((x) => x.slug === state.open);
  if (!r) return '';
  const steps = r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('');
  return `
  <aside class="detail">
    <button class="close" id="close" aria-label="Close">✕</button>
    <h2>${esc(r.name)}${r.watchlist ? '<span class="watch">WATCHLIST</span>' : ''}</h2>
    <div class="slug">${esc(r.slug)} · ${esc(r.category ?? 'uncategorised')} · ${esc(r.chains.join(', '))}</div>
    <h3>Why this value</h3>
    <div class="formula">
      TVL ${money(r.tvl_usd)}, scaled at diminishing returns (TVL<sup>0.7</sup>)<br>
      × ${r.peer_multiple.toFixed(2)} peer multiple (${esc(r.category ?? 'all-market')}, learned from ${r.peer_count} trading peer${r.peer_count === 1 ? '' : 's'})<br>
      × ${r.momentum.toFixed(2)} momentum (7d ${r.change_7d === null ? 'unreported' : `${r.change_7d > 0 ? '+' : ''}${r.change_7d.toFixed(1)}%`})<br>
      × ${r.chain_factor.toFixed(2)} chain spread (${r.chains.length} chain${r.chains.length === 1 ? '' : 's'} — bridged TVL is partly the same capital)<br>
      × ${r.maturity.toFixed(2)} maturity (${r.age_days === null ? 'untracked age' : `${r.age_days} days tokenless`})<br>
      = <span class="tot">${money(r.implied_value_usd)} implied</span><br>
      <span class="sl">band ${money(r.implied_low_usd)}–${money(r.implied_high_usd)}, from how widely this category's own peers scatter</span>
    </div>
    <h3>The record</h3>
    <div class="kv"><span class="k">Rank on the board</span><span class="v">#${D.rows.indexOf(r) + 1} of ${D.rows.length}</span></div>
    <div class="kv"><span class="k">TVL</span><span class="v">${money(r.tvl_usd)}</span></div>
    <div class="kv"><span class="k">TVL change, 7 days</span><span class="v">${r.change_7d === null ? '—' : `${r.change_7d > 0 ? '+' : ''}${r.change_7d.toFixed(1)}%`}</span></div>
    <div class="kv"><span class="k">Days tracked, no token</span><span class="v">${r.age_days === null ? '—' : r.age_days}</span></div>
    <div class="kv"><span class="k">Chains</span><span class="v">${r.chains.length}</span></div>
    <div class="kv"><span class="k">Token</span><span class="v">none recorded</span></div>
    <div class="kv"><span class="k">Rank range (band)</span><span class="v">#${1 + D.rows.filter((x) => x.implied_value_usd > r.implied_high_usd).length}–#${D.rows.filter((x) => x.implied_value_usd >= r.implied_low_usd).length}</span></div>
    <div class="kv"><span class="k">Farm economics</span><span class="v">EV ${money(r.expected_value_usd)} on a ${esc(r.plan_stake)} stake, ${esc(r.plan_horizon)}</span></div>
    <h3>Verdict</h3>
    <div class="verdict">
      <p><b>Why farm it:</b> ${money(r.implied_value_usd)} if it launches, at ${Math.round(r.launch_odds * 100)}% launch odds
      (expected value ${money(r.expected_value_usd)}), from ${money(r.tvl_usd)} TVL at a
      ${r.peer_multiple.toFixed(2)}× ${esc(r.category ?? 'all-market')} multiple, confidence
      <b>${confidence(r)}</b> (${r.peer_count} trading peers, band ${money(r.implied_low_usd)}–${money(r.implied_high_usd)}).
      ${r.change_7d !== null && r.change_7d > 0 ? `TVL is growing (${r.change_7d.toFixed(1)}% in 7 days) — demand is arriving before any token does.` : r.change_7d !== null && r.change_7d < -5 ? `TVL is sliding (${r.change_7d.toFixed(1)}% in 7 days) — size the stake for a shrinking protocol.` : 'TVL is broadly flat this week — neither a rush nor a warning.'}</p>
      <p><b>What could go wrong:</b> ${flags(r).length ? flags(r).map(([t]) => t).join(', ') + ' — ' : ''}the snapshot records no token, which is not proof none exists,
      and no farm plan can promise a launch. Cap the stake at ${esc(r.plan_stake)} and stop if TVL halves.</p>
    </div>
    <h3>Farm plan</h3>
    <div class="kv"><span class="k">Working stake</span><span class="v">${esc(r.plan_stake)}</span></div>
    <div class="kv"><span class="k">Gas</span><span class="v">${esc(r.plan_gas)}</span></div>
    <div class="kv"><span class="k">Time it takes</span><span class="v">${esc(r.plan_horizon)}</span></div>
    <ol class="plan">${steps}</ol>
  </aside>`;
}

function method() {
  return `
  <section class="method">
    <h2>HOW THE RADAR PRICES A LAUNCH THAT HAS NOT HAPPENED</h2>
    <p>A protocol's implied value is its TVL priced the way its own category already trades:
    <code>implied = TVL<sup>0.7</sup> × peer multiple × chain spread × momentum × maturity</code>. The peer multiple is the
    geometric-mean market-cap-to-TVL of the snapshot's tokenised protocols in the same category — ratios
    scatter multiplicatively, so the centre is read in log space — shrunk toward the all-market figure
    (<code>${D.global_multiple.toFixed(2)}×</code>) when a category has few peers to learn from. The 0.7 exponent is
    diminishing scale: the market does not pay a billion-TVL protocol ten times a hundred-million one,
    and TVL spread over many chains is discounted — it is partly the same capital bridged around,
    which the trading peers price at a discount the leave-one-out check measures.
    Momentum leans on the seven-day TVL change; maturity tapers for protocols tracked tokenless for
    years, which have passed launch windows a younger protocol has not. Nothing is priced from a list
    of names. Protocols whose token already trades are kept off the board and shown under
    <b>Already trading</b>: they are the evidence, not the quarry — and the set-aside categories
    (bridges, exchanges, wrapped and staked products) are left out of the peer set too, because their
    tokens price something other than a launch.</p>
    <p><b>Checked against its own evidence.</b> Before the board is written, each of the
    ${D.validation.peers} trading peers is priced as if it were pre-token, from multiples learned
    without it, and compared with the market cap that actually trades: the typical estimate lands
    within ${Math.round(D.validation.median_error * 100)}% of the real figure,
    ${Math.round(D.validation.within_2x * 100)}% land within a factor of two, and the ranking of
    estimates tracks the ranking of real market caps at ${D.validation.rank_correlation.toFixed(2)}.
    That is the honest error bar on every number above — which is why each row carries a low–high
    band from its own category's scatter, not a single confident figure.</p>
    <p><b>Launch odds.</b> Value if it launches is half the question. Each row also carries the odds it
    launches at all, learned from the snapshot itself: among launch candidates, the category's own token
    rate, leaned on by age, scale, momentum and chain spread. Scored leave-one-out over every candidate,
    the odds separate tokenised from pre-token at AUC ${D.validation.odds_auc.toFixed(2)} (Brier
    ${D.validation.odds_brier.toFixed(2)}). Expected value — implied value times odds — is what the
    Start Here picks rank by, per unit of farming effort.</p>
    <p>Farm plans are written per category — a lending loop is not a bridge route — with the gas cost of
    the protocol's own chains and a working stake sized to its TVL. An implied value is this board's
    claim from the snapshot's figures, not a prediction that a token will be issued.</p>
    <p>${D.set_aside} protocols that record no token are set aside before ranking, by the same structural
    rule the snapshot's watchlist uses: wrapped, staked and bridged products of tokens that already trade,
    bridge and exchange entries, and version-marked duplicates will never launch a token of their own,
    so they are not ranked as if they might.</p>
  </section>
  <footer>Pre-Token Radar · data: the sealed DefiLlama snapshot of ${esc(D.as_of)} · ${D.scanned} protocols scanned, ${D.rows.length} ranked, ${D.live.length} trading peers shown</footer>`;
}

function render() {
  main.innerHTML = header() + (state.view === 'radar' ? picksStrip() : '') + controls() + (state.view === 'radar' ? board() : liveBoard()) + method() + detail();
  main.setAttribute('aria-busy', 'false');
  wire();
}

function wire() {
  const q = document.getElementById('q');
  q.addEventListener('input', () => { state.q = q.value; state.shown = 50; refreshBoard(); });
  q.addEventListener('search', () => { state.q = q.value; state.shown = 50; refreshBoard(); });
  document.getElementById('cat').addEventListener('change', (e) => { state.cat = e.target.value; state.shown = 50; refreshBoard(); });
  document.getElementById('chain').addEventListener('change', (e) => { state.chain = e.target.value; state.shown = 50; refreshBoard(); });
  document.getElementById('watch').addEventListener('change', (e) => { state.watch = e.target.checked; state.shown = 50; refreshBoard(); });
  document.getElementById('v-radar').addEventListener('click', () => { state.view = 'radar'; render(); });
  document.getElementById('v-live').addEventListener('click', () => { state.view = 'live'; render(); });
  const more = document.getElementById('more');
  if (more) more.addEventListener('click', () => { state.shown += 100; refreshBoard(); });
  document.querySelectorAll('thead th').forEach((th) => th.addEventListener('click', () => {
    const k = th.dataset.k;
    if (!k || k === 'rank' || k === 'category' || k === 'chains') return;
    if (state.sort === k) state.dir *= -1; else { state.sort = k; state.dir = -1; }
    refreshBoard();
  }));
  document.querySelectorAll('tbody tr[data-slug], .pick').forEach((tr) => tr.addEventListener('click', () => {
    if (tr.dataset.slug) { state.open = tr.dataset.slug; render(); }
  }));
  const close = document.getElementById('close');
  if (close) close.addEventListener('click', () => { state.open = null; render(); });
}

// Re-render only the board region so typing in the search box keeps its focus.
function refreshBoard() {
  const wrap = document.querySelector('.board-wrap');
  if (!wrap || state.view !== 'radar') { render(); return; }
  const tmp = document.createElement('div');
  tmp.innerHTML = board();
  wrap.replaceWith(tmp.firstElementChild);
  wireBoardOnly();
}
function wireBoardOnly() {
  const more = document.getElementById('more');
  if (more) more.addEventListener('click', () => { state.shown += 100; refreshBoard(); });
  document.querySelectorAll('thead th').forEach((th) => th.addEventListener('click', () => {
    const k = th.dataset.k;
    if (!k || k === 'rank' || k === 'category' || k === 'chains') return;
    if (state.sort === k) state.dir *= -1; else { state.sort = k; state.dir = -1; }
    refreshBoard();
  }));
  document.querySelectorAll('tbody tr[data-slug]').forEach((tr) => tr.addEventListener('click', () => {
    if (tr.dataset.slug) { state.open = tr.dataset.slug; render(); }
  }));
}

// Stage state from the query string (used for the entry's screenshots).
const params = new URLSearchParams(location.search);
if (params.get('view') === 'live') state.view = 'live';
if (params.get('cat')) state.cat = params.get('cat');
if (params.get('watch') === '1') state.watch = true;
if (params.get('chain')) state.chain = params.get('chain');
if (params.get('open')) state.open = params.get('open');
if (params.get('sort')) state.sort = params.get('sort');

render();
