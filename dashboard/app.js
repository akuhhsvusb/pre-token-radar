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

function header() {
  const totalImplied = D.rows.reduce((s, r) => s + r.implied_value_usd, 0);
  const watchCount = D.rows.filter((r) => r.watchlist).length;
  return `
  <header class="masthead">
    <h1><span class="dot">◉</span> PRE-TOKEN RADAR</h1>
    <p class="sub">Every protocol in the snapshot that <b>records no token</b>, ranked by what a launch
    would be worth if its record stayed as it is — TVL priced at its category's own trading multiple,
    adjusted for seven-day momentum and for how long it has run tokenless. Click a row for the
    arithmetic and the farm plan. Snapshot of ${esc(D.as_of)}.</p>
    <div class="stats">
      <div class="stat"><div class="k">Protocols scanned</div><div class="v">${D.scanned}</div></div>
      <div class="stat"><div class="k">Pre-token, ranked</div><div class="v"><em>${D.rows.length}</em></div></div>
      <div class="stat"><div class="k">On the $${Math.round(D.floor_usd / 1e6)}M+ watchlist</div><div class="v">${watchCount}</div></div>
      <div class="stat"><div class="k">Combined implied value</div><div class="v">${money(totalImplied)}</div></div>
      <div class="stat"><div class="k">Median trading multiple</div><div class="v">${D.global_multiple.toFixed(2)}× TVL</div></div>
    </div>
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
  ['tvl_usd', 'TVL'], ['change_7d', '7d'], ['age_days', 'Age'], ['peer_multiple', 'Peer ×'],
  ['implied_value_usd', 'Implied value'],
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
      <td class="name"><span class="nm">${esc(r.name)}</span>${r.watchlist ? '<span class="watch">WATCHLIST</span>' : ''}<br><span class="sl">${esc(r.slug)}</span></td>
      <td class="cat">${esc(r.category ?? '—')}</td>
      <td class="chains">${esc(r.chains.slice(0, 3).join(' · '))}${r.chains.length > 3 ? ` +${r.chains.length - 3}` : ''}</td>
      <td>${money(r.tvl_usd)}</td>
      <td>${pct(r.change_7d)}</td>
      <td class="age">${age(r.age_days)}</td>
      <td>${r.peer_multiple.toFixed(2)}×</td>
      <td class="implied">${money(r.implied_value_usd)}</td>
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
    evidence: the board's multiples are the medians of this set, category by category. The last column is market cap, not an estimate.</p>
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
      TVL ${money(r.tvl_usd)}<br>
      × ${r.peer_multiple.toFixed(2)} peer multiple (${esc(r.category ?? 'all-market')} median)<br>
      × ${r.momentum.toFixed(2)} momentum (7d ${r.change_7d === null ? 'unreported' : `${r.change_7d > 0 ? '+' : ''}${r.change_7d.toFixed(1)}%`})<br>
      × ${r.maturity.toFixed(2)} maturity (${r.age_days === null ? 'untracked age' : `${r.age_days} days tokenless`})<br>
      = <span class="tot">${money(r.implied_value_usd)} implied</span>
    </div>
    <h3>The record</h3>
    <div class="kv"><span class="k">Rank on the board</span><span class="v">#${D.rows.indexOf(r) + 1} of ${D.rows.length}</span></div>
    <div class="kv"><span class="k">TVL</span><span class="v">${money(r.tvl_usd)}</span></div>
    <div class="kv"><span class="k">TVL change, 7 days</span><span class="v">${r.change_7d === null ? '—' : `${r.change_7d > 0 ? '+' : ''}${r.change_7d.toFixed(1)}%`}</span></div>
    <div class="kv"><span class="k">Days tracked, no token</span><span class="v">${r.age_days === null ? '—' : r.age_days}</span></div>
    <div class="kv"><span class="k">Chains</span><span class="v">${r.chains.length}</span></div>
    <div class="kv"><span class="k">Token</span><span class="v">none recorded</span></div>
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
    <code>implied = TVL × peer multiple × momentum × maturity</code>. The peer multiple is the median
    market-cap-to-TVL of the snapshot's tokenised protocols in the same category, shrunk toward the
    all-market median (<code>${D.global_multiple.toFixed(2)}×</code>) when a category has few peers to learn from —
    nothing is priced from a list of names. Momentum leans on the seven-day TVL change, maturity on the
    days the protocol has been tracked without issuing. Protocols whose token already trades are kept off
    the board and shown under <b>Already trading</b>: they are the evidence, not the quarry.</p>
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
  main.innerHTML = header() + controls() + (state.view === 'radar' ? board() : liveBoard()) + method() + detail();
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
  document.querySelectorAll('tbody tr[data-slug]').forEach((tr) => tr.addEventListener('click', () => {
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
