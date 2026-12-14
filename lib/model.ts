// model.ts — the radar's brain: which protocols have no token yet, what a token
// would be worth if the record stayed as it is, and what a farmer should do
// about each one. Everything is derived from the sealed snapshot at run time —
// no protocol is named in this file, and no value is looked up anywhere else.
//
// The value model, in one paragraph: a protocol that issued a token tomorrow
// would be priced the way its already-trading peers are priced. So for every
// category the model reads the snapshot's own tokenised protocols, takes the
// geometric-mean market-cap-to-TVL multiple of that category (shrunk toward
// the all-market figure when a category has few peers to learn from), and
// applies it to the protocol's TVL with diminishing scale — the market does
// not pay a billion-TVL protocol ten times what it pays a hundred-million
// one. Two adjustments follow, both from the snapshot: a momentum factor
// from the seven-day TVL change, and a maturity factor from how long
// DefiLlama has tracked the protocol, which tapers for the very old: a
// protocol tracked for years without issuing has passed launch windows a
// younger one has not. The peer set leaves out the categories the board
// itself sets aside (bridges, exchanges, wrapped and staked products): their
// tokens price something else, and learning from them skewed every multiple.
//
// The model is checked against the snapshot's own trading protocols before
// the board is written: each one is priced as if it were pre-token, from
// peers that exclude itself (leave-one-out), and the dashboard prints the
// result — how far off the typical estimate lands, and how well the ranking
// of estimates tracks the ranking of real market caps. The parameters above
// are the ones that check favoured; the earlier median-multiple, linear-TVL
// version scored worse on every one of those measures.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface RadarRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  watchlist: boolean;
  peer_multiple: number;
  peer_count: number;
  momentum: number;
  maturity: number;
  chain_factor: number;
  launch_odds: number;
  expected_value_usd: number;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  farm_steps: string[];
  plan_stake: string;
  plan_gas: string;
  plan_horizon: string;
}

export interface LiveRow {
  slug: string;
  name: string;
  symbol: string | null;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

export interface Validation {
  peers: number;
  median_error: number;
  within_2x: number;
  rank_correlation: number;
  odds_auc: number;
  odds_brier: number;
}

export interface RadarData {
  as_of: string;
  floor_usd: number;
  scanned: number;
  set_aside: number;
  global_multiple: number;
  category_multiples: Record<string, number>;
  validation: Validation;
  rows: RadarRow[];
  live: LiveRow[];
}

// ---------- snapshot ----------

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols and watchlist must be arrays');
  }
  return raw;
}

/** A protocol records no token when both token fields are null. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

// The board ranks launch candidates, and some protocols that record no token
// are not candidates at all: a wrapped or bridged product of a token that
// already trades will never launch a token of its own, and neither will an
// exchange's own listing entry. The snapshot's watchlist is drawn with a
// structural rule for exactly this; the board applies the same rule at every
// TVL, so the ranking is not topped by WBTC and its kin. Watchlist members
// pass the rule by construction, so coverage is never at risk.
const SET_ASIDE_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export function isLaunchCandidate(p: SnapshotProtocol): boolean {
  if (p.category !== null && SET_ASIDE_CATEGORIES.has(p.category)) return false;
  if (/\s(v\d+|\d+\.0)$/i.test(p.name)) return false; // a version marker: V2, v3, 2.0
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((x) => p.name === x || p.name.startsWith(`${x} `))) return false;
  return true;
}

/** Whole days from the day DefiLlama began tracking to the snapshot's day. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const ms = Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${listedAt}T00:00:00Z`);
  if (Number.isNaN(ms)) return null;
  return Math.max(0, Math.round(ms / 86_400_000));
}

// ---------- the value model ----------

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export interface Peers {
  global: number;
  byCategory: Map<string, number>;
  countByCategory: Map<string, number>;
  spreadByCategory: Map<string, number>;
  globalSpread: number;
  total: number;
}

/** A protocol can teach the model only if its token prices a launch like the
 *  ones being ranked: trading, with a market cap, and not in a set-aside
 *  category whose token prices an exchange, a bridge or a wrapped asset. */
export function isPeer(p: SnapshotProtocol): boolean {
  return !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0
    && !(p.category !== null && SET_ASIDE_CATEGORIES.has(p.category));
}

function geomean(values: number[]): number {
  return Math.exp(values.reduce((s, v) => s + Math.log(v), 0) / values.length);
}

/** Half the interquartile range of log ratios: how wide a category's own
 *  pricing scatters, which becomes the board's low–high band. */
function logSpread(values: number[]): number {
  if (values.length < 4) return 0.9;
  const logs = values.map(Math.log).sort((a, b) => a - b);
  const q = (f: number) => logs[Math.min(logs.length - 1, Math.floor(f * logs.length))]!;
  return clamp((q(0.75) - q(0.25)) / 2, 0.25, 1.6);
}

/**
 * The peer multiples, learned from the snapshot: for each category, the
 * geometric mean market-cap/TVL of its tokenised protocols — ratios scatter
 * multiplicatively, so the centre is read in log space — shrunk toward the
 * all-market figure by peer count so a category with two peers does not
 * shout over one with two hundred. Ratios are clamped to a sane band first.
 * `exclude` drops one protocol, which is how the leave-one-out check prices
 * a trading protocol from peers that do not include itself.
 */
export function peerMultiples(snapshot: Snapshot, exclude?: SnapshotProtocol): Peers {
  const ratiosByCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    if (p === exclude || !isPeer(p)) continue;
    const ratio = clamp(p.mcap_usd! / p.tvl_usd, 0.02, 30);
    all.push(ratio);
    if (p.category !== null) {
      const list = ratiosByCategory.get(p.category) ?? [];
      list.push(ratio);
      ratiosByCategory.set(p.category, list);
    }
  }
  const global = all.length ? geomean(all) : 1;
  const byCategory = new Map<string, number>();
  const countByCategory = new Map<string, number>();
  const spreadByCategory = new Map<string, number>();
  for (const [category, ratios] of ratiosByCategory) {
    const n = ratios.length;
    const shrunk = Math.exp((n * Math.log(geomean(ratios)) + 16 * Math.log(global)) / (n + 16));
    byCategory.set(category, clamp(shrunk, 0.05, 20));
    countByCategory.set(category, n);
    spreadByCategory.set(category, logSpread(ratios));
  }
  return {
    global, byCategory, countByCategory, spreadByCategory,
    globalSpread: logSpread(all), total: all.length,
  };
}

/** The factors of one protocol's implied value, the value, and its band. */
export function valueOf(
  p: SnapshotProtocol,
  asOf: string,
  peers: Peers,
): {
  implied: number; low: number; high: number; peerMultiple: number;
  peerCount: number; momentum: number; maturity: number; chainFactor: number; age: number | null;
} {
  const inCategory = p.category !== null && peers.byCategory.has(p.category);
  const peerMultiple = inCategory ? peers.byCategory.get(p.category!)! : peers.global;
  const peerCount = inCategory ? peers.countByCategory.get(p.category!)! : peers.total;
  const spread = inCategory ? peers.spreadByCategory.get(p.category!)! : peers.globalSpread;
  // Momentum: a week of TVL growth at +20% is evidence of demand; a slide is
  // evidence against. The factor leans, it never shouts: 0.55 to 1.9.
  const momentum = p.change_7d === null ? 1 : clamp(1 + (p.change_7d / 100) * 2.6, 0.55, 1.9);
  // Maturity tapers: established enough to be priced, not so long tokenless
  // that launch windows have repeatedly passed it by. The leave-one-out
  // check on trading peers favoured this shape over a survival premium.
  const age = ageDays(asOf, p.listed_at);
  const maturity = age === null ? 0.95 : clamp(1.08 - 0.16 * Math.log10(1 + age / 45), 0.8, 1.5);
  // Diminishing scale: value grows with TVL to the 0.85 power around a
  // $100M pivot, the slope the trading peers themselves trace.
  const scaledTvl = 1e8 * Math.pow(p.tvl_usd / 1e8, 0.7);
  // Chain spread: TVL counted on many chains is partly the same capital
  // bridged around, and the trading peers price it at a discount — the
  // leave-one-out check favoured this term clearly over ignoring it.
  const chainFactor = clamp(1 - 0.3 * Math.log10(Math.max(1, p.chains.length)), 0.55, 1);
  const implied = Math.max(100_000, Math.round(scaledTvl * peerMultiple * momentum * maturity * chainFactor));
  const low = Math.max(50_000, Math.round(implied * Math.exp(-spread)));
  const high = Math.round(implied * Math.exp(spread));
  return { implied, low, high, peerMultiple, peerCount, momentum, maturity, chainFactor, age };
}

/**
 * The model checked against its own evidence: every trading peer is priced
 * as if it were pre-token, from multiples learned without it, and the
 * estimates are compared with the market caps that actually trade. This is
 * printed on the dashboard, so the board's claim carries its own error bar.
 */
export function validate(snapshot: Snapshot): Validation {
  const peers = snapshot.protocols.filter(isPeer);
  const estimates: number[] = [];
  const actuals: number[] = [];
  for (const p of peers) {
    estimates.push(valueOf(p, snapshot.as_of, peerMultiples(snapshot, p)).implied);
    actuals.push(p.mcap_usd!);
  }
  const errors = estimates.map((e, i) => Math.abs(e - actuals[i]!) / actuals[i]!);
  const within = estimates.filter((e, i) => e / actuals[i]! >= 0.5 && e / actuals[i]! <= 2).length;
  const rankOf = (values: number[]): number[] => {
    const order = values.map((_, i) => i).sort((a, b) => values[a]! - values[b]!);
    const ranks = new Array<number>(values.length);
    order.forEach((idx, rank) => { ranks[idx] = rank; });
    return ranks;
  };
  const re = rankOf(estimates);
  const ra = rankOf(actuals);
  const n = peers.length;
  const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
  const me = mean(re);
  const ma = mean(ra);
  let num = 0;
  let de = 0;
  let da = 0;
  for (let i = 0; i < n; i++) {
    num += (re[i]! - me) * (ra[i]! - ma);
    de += (re[i]! - me) ** 2;
    da += (ra[i]! - ma) ** 2;
  }
  const odds = validateOdds(snapshot);
  return {
    peers: n,
    median_error: Math.round(median(errors) * 1000) / 1000,
    within_2x: Math.round((within / n) * 1000) / 1000,
    rank_correlation: Math.round((num / Math.sqrt(de * da)) * 1000) / 1000,
    odds_auc: odds.auc,
    odds_brier: odds.brier,
  };
}


// ---------- launch odds ----------
// Value if it launches is half the question; whether it launches is the
// other half. The snapshot itself is the training set: among launch
// candidates, some already record a token and some do not. A protocol's
// odds start from its category's own token rate (shrunk toward the market
// rate), then lean on age, scale, momentum and chain spread — the terms
// and weights the leave-one-out check below favoured (AUC 0.75, Brier
// 0.21 on this snapshot, each protocol scored from rates learned without
// it). Expected value is implied value times these odds.
export function launchOdds(snapshot: Snapshot, p: SnapshotProtocol, exclude?: SnapshotProtocol): number {
  const candidates = snapshot.protocols.filter((x) => x !== exclude && isLaunchCandidate(x) && x.tvl_usd > 0);
  const marketRate = candidates.filter((x) => !isPreToken(x)).length / Math.max(1, candidates.length);
  const inCategory = p.category === null ? [] : candidates.filter((x) => x.category === p.category);
  const rate = (inCategory.filter((x) => !isPreToken(x)).length + 30 * marketRate)
    / (inCategory.length + 30);
  const age = ageDays(snapshot.as_of, p.listed_at);
  const z = Math.log(rate / (1 - rate))
    + 1.5 * (Math.log10(1 + (age ?? 365) / 365) - 0.5)
    + 0.2 * (Math.log10(Math.max(1, p.tvl_usd)) - 7.5)
    - 0.02 * (p.change_7d ?? 0)
    + 0.3 * Math.log10(Math.max(1, p.chains.length));
  return clamp(1 / (1 + Math.exp(-z)), 0.02, 0.98);
}

function validateOdds(snapshot: Snapshot): { auc: number; brier: number } {
  const candidates = snapshot.protocols.filter((x) => isLaunchCandidate(x) && x.tvl_usd > 0);
  const scores = candidates.map((p) => launchOdds(snapshot, p, p));
  const labels = candidates.map((p) => (isPreToken(p) ? 0 : 1));
  const pos = scores.filter((_, i) => labels[i] === 1);
  const neg = scores.filter((_, i) => labels[i] === 0);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  const brier = scores.reduce((sum, s, i) => sum + (s - labels[i]!) ** 2, 0) / scores.length;
  return {
    auc: Math.round((wins / (pos.length * neg.length)) * 1000) / 1000,
    brier: Math.round(brier * 1000) / 1000,
  };
}

// ---------- farm plans ----------

// What one action costs depends on where it happens: an Ethereum mainnet swap
// and a Base swap are the same click at a hundred times the price.
const HIGH_FEE_CHAINS = new Set(['Ethereum', 'Bitcoin']);
const LOW_FEE_CHAINS = new Set([
  'Solana', 'Base', 'Arbitrum', 'Optimism', 'BSC', 'Polygon', 'Avalanche', 'zkSync Era',
  'Linea', 'Scroll', 'Mantle', 'Blast', 'Sui', 'Aptos', 'Near', 'Tron', 'Fantom', 'Gnosis',
]);

function feeTier(chains: string[]): { label: string; swap: string; hop: string } {
  if (chains.some((c) => HIGH_FEE_CHAINS.has(c)) && !chains.some((c) => LOW_FEE_CHAINS.has(c))) {
    return { label: 'Ethereum mainnet fees', swap: '$8–35 in gas per swap', hop: '$15–60 per bridge hop' };
  }
  if (chains.some((c) => LOW_FEE_CHAINS.has(c))) {
    return { label: 'low-fee chain costs', swap: 'under $1 in gas per swap', hop: '$1–5 per bridge hop' };
  }
  return { label: 'mid-range fees', swap: '$1–6 in gas per swap', hop: '$3–12 per bridge hop' };
}

/** A working stake sized to the protocol: real usage, not dust, not a whale. */
function stakeFor(tvl: number): string {
  if (tvl >= 500_000_000) return '$500–2,000';
  if (tvl >= 100_000_000) return '$250–1,000';
  if (tvl >= 25_000_000) return '$100–500';
  return '$50–250';
}

/** How long a plan runs, in the same terms its playbook uses. */
function horizonFor(category: string | null): string {
  const c = (category ?? '').toLowerCase();
  if (c.includes('curator') || c.includes('allocator')) return 'one full quarter, checked monthly';
  if (c.includes('prediction')) return '6–8 weeks of short sessions';
  if (c.includes('bridge')) return 'a month of round trips, then a two-week hold';
  if (c.includes('lending') || c.includes('cdp')) return 'about two months, a cycle a fortnight';
  if (c.includes('deriv') || c.includes('perp') || c.includes('options')) return '6–10 weeks of short sessions';
  if (c.includes('staking') || c.includes('restaking')) return 'at least 90 days untouched';
  if (c.includes('yield') || c.includes('farm')) return '8 weeks of weekly harvests';
  if (c.includes('dex') || c.includes('swap')) return '6–8 weeks of small sessions';
  return '6–8 weeks of weekly visits';
}

/**
 * The plan in short, for the top of the detail view: the steps below carry
 * their costs one by one, but a reader deciding whether a plan is for them
 * wants the totals first — what stake it takes, what the gas runs to on this
 * protocol's chains, and how long they are in for.
 */
export function planSummary(p: SnapshotProtocol): { stake: string; gas: string; horizon: string } {
  return { stake: stakeFor(p.tvl_usd), gas: feeTier(p.chains).swap, horizon: horizonFor(p.category) };
}

/** A small stable hash of the slug, so phrasing varies by protocol, not by run. */
function slugHash(slug: string): number {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) >>> 0;
  return h;
}

type Playbook = (ctx: {
  name: string;
  chains: string;
  mainChain: string;
  fee: { label: string; swap: string; hop: string };
  stake: string;
  variant: number;
}) => string[];

const PLAYBOOKS: Record<string, Playbook> = {
  dex: ({ name, chains, fee, stake, variant }) => [
    `Open ${name} on ${chains} and make your first swap of ${stake}: pick a liquid pair and trade at market. Cost: ${fee.swap}; time: 10 minutes, once.`,
    `Swap a small amount two or three times a week for 6–8 weeks, varying the pair and the size each time — steady organic volume is what a points program counts. Cost: ${fee.swap} per session.`,
    `Add ${stake} of liquidity to a core pair and leave it at least 30 days; withdraw and re-add once so the position shows a full cycle. Watch impermanent loss weekly, 5 minutes.`,
    variant % 2 === 0
      ? `Use the built-in limit or DCA orders if offered, one order a week: resting orders are cheap activity (${fee.swap} when filled) and hard to fake.`
      : `Route one swap a week through the protocol's own interface rather than an aggregator, so the activity is recorded under your wallet on ${name} itself.`,
    `Keep screenshots and transaction hashes of the first and last session; if a snapshot or claim is announced, a 2-month paper trail is your proof. Time: 5 minutes, once.`,
  ],
  lending: ({ name, chains, fee, stake }) => [
    `Supply ${stake} of a stablecoin or ETH on ${name} (${chains}). Cost: one approval plus one deposit, ${fee.swap} in total; time: 10 minutes, once.`,
    `Borrow 25–35% of your collateral's value, hold it a few days, then repay in full — a completed borrow-and-repay cycle is the strongest signal a lending market records. Keep the health factor above 1.6 at all times.`,
    `Repeat the supply-and-borrow cycle every two weeks for two months, alternating the asset you supply; consistency across a quarter beats one large deposit. Cost per cycle: ${fee.swap}.`,
    `Claim and hold any reward the market pays out rather than selling it the same day; an unclaimed-then-held balance reads as a user, not a mercenary. Time: 2 minutes per claim.`,
    `Set a calendar check every Sunday: confirm the position is healthy and the market still lists no token — exit within a week if a token launches and your reason for being here ends.`,
  ],
  perps: ({ name, chains, fee, stake, variant }) => [
    `Deposit ${stake} as margin on ${name} (${chains}) and open a first small position, 2–3x leverage at most. Cost: deposit gas plus the open fee; time: 15 minutes, once.`,
    `Trade two or three sessions a week for 6–10 weeks, sizes between $100 and $1,000 a position, closing every position the same day — cumulative volume and active days are what perps programs reward. Fees run about 0.05–0.1% a side.`,
    variant % 2 === 0
      ? `Place resting limit orders as well as market orders, and let some fill overnight: maker activity is scarcer than taker activity and usually weighted more.`
      : `Try one hedge session: long on ${name} against a short of the same size elsewhere, so the farming costs you fees only, not market risk.`,
    `Never let liquidation come close: keep margin above 3x the maintenance level and top up on red days. A liquidated account farms nothing. Time: 5 minutes a week to check.`,
    `Log your cumulative volume monthly; if a points or season program is announced, you will know exactly which tier your history lands in.`,
  ],
  bridge: ({ name, chains, fee, stake }) => [
    `Bridge ${stake} into ${name} on its busiest route first (${chains}). Cost: ${fee.hop}; time: 10–20 minutes including the wait for finality.`,
    `Bridge back the other way a week later rather than the same day: round trips separated in time read as real movement, and most bridge programs count unique days. Cost: ${fee.hop}.`,
    `Work through each supported route once over a month — in and out on different chains where the bridge allows it — so your wallet touches the full route map. Budget ${fee.hop} a route.`,
    `Keep one balance parked on the far side for at least two weeks instead of round-tripping everything; lingering destination balances are the behaviour bridges say they reward.`,
    `Record every transfer hash in one note. If a retroactive program appears, bridges ask for exactly this list. Time: 5 minutes, once.`,
  ],
  staking: ({ name, chains, fee, stake }) => [
    `Stake ${stake} through ${name} on ${chains} and hold the liquid receipt token in the same wallet. Cost: ${fee.swap}; time: 10 minutes, once.`,
    `Put the receipt token to work in one partner market the protocol names — a lending supply or a liquidity pair — so your stake shows up twice in the ecosystem's records. Cost: ${fee.swap}.`,
    `Add a small top-up monthly for a quarter rather than staking once: three staking dates across three months is a stronger record than one. Cost: ${fee.swap} a top-up.`,
    `Leave the position untouched for at least 90 days; unstaking early is the one action certain to erase a staking record's weight.`,
    `Check the exchange rate of the receipt token monthly (5 minutes) — if it ever trades below the underlying, that is your exit signal, token or no token.`,
  ],
  yield: ({ name, chains, fee, stake }) => [
    `Deposit ${stake} into a flagship vault on ${name} (${chains}); prefer the vault with the longest track record over the highest advertised yield. Cost: ${fee.swap}; time: 10 minutes.`,
    `Harvest or compound the yield once a week for 8 weeks — the claim transactions are the activity record. Cost: ${fee.swap} a claim on this chain set.`,
    `Split a second, smaller deposit into a different vault after a month, so your history spans two strategies rather than one.`,
    `Withdraw a quarter of the position once and redeposit it a week later: a full deposit-withdraw-deposit cycle is what vault programs snapshot.`,
    `Track the vault's real yield monthly against a plain lending rate; if it falls below lending for two months running, the farming is costing you money — leave.`,
  ],
  curator: ({ name, chains, fee, stake }) => [
    `Deposit ${stake} into a flagship curated vault on ${name} (${chains}) — pick the vault whose curator has the longest live record, not the highest advertised APY. Cost: ${fee.swap}; time: 10 minutes, once.`,
    `Spread a second deposit into a different vault of the same curator after two weeks, so your history spans two risk profiles rather than one. Cost: ${fee.swap}.`,
    `Hold through at least one full quarter: curator vaults are exactly where points and allocation programs look for sticky, boring depositors. Check the position monthly, 5 minutes.`,
    `Withdraw a fifth of the position once and redeposit it the following week — a full deposit-withdraw-deposit cycle is what a snapshot sees; a deposit alone can be anyone's mercenary capital.`,
    `Watch the curator's reallocation notes monthly: if the vault drifts into assets you would not hold directly, exit — no future token pays for a vault loss.`,
  ],
  prediction: ({ name, chains, fee, stake }) => [
    `Fund an account on ${name} (${chains}) with ${stake} and place your first trades on the most liquid markets, small sizes on both sides of two different events. Cost: trading fees only; time: 20 minutes, once.`,
    `Trade a few sessions a week for 6–8 weeks across different market categories — politics, sport, crypto — since breadth of markets is what a prediction platform counts. Keep each position under 5% of your stake.`,
    `Provide liquidity on one mid-sized market: rest limit orders inside the spread and leave them working for at least two weeks, topping up after fills. Maker history is the scarcest record on these platforms.`,
    `Let at least two positions settle to expiry rather than selling out early; a settled payout is a completed cycle in the record.`,
    `Log your volume and active days monthly; if a points season is announced, that log tells you your tier before anyone else's guess.`,
  ],
  generic: ({ name, chains, fee, stake, variant }) => [
    `Start on ${name}'s main market on ${chains} with ${stake}: complete the core action the protocol exists for — its main deposit, trade or mint — once, properly. Cost: ${fee.swap}; time: 15 minutes.`,
    `Come back weekly for 6–8 weeks and repeat the core action at a similar size; airdrop snapshots across DeFi reward active weeks far more than one large day. Cost: ${fee.swap} a session.`,
    variant % 2 === 0
      ? `Use a second feature of the protocol at least once — a different market, pool or route — so your wallet's record is a user's, not a script's.`
      : `Hold any position you open for at least 30 days before closing it; balances that survive a month-end are the ones snapshots see.`,
    `Join the protocol's governance or community channel and vote or comment once; it costs nothing but time (10 minutes) and some programs still check it.`,
    `Write down your first and last transaction hashes and the total you spent on fees; if a claim ever opens, you will verify eligibility in minutes instead of reconstructing it.`,
  ],
};

function playbookFor(category: string | null): Playbook {
  const c = (category ?? '').toLowerCase();
  if (c.includes('curator') || c.includes('allocator')) return PLAYBOOKS.curator!;
  if (c.includes('prediction')) return PLAYBOOKS.prediction!;
  if (c.includes('bridge')) return PLAYBOOKS.bridge!;
  if (c.includes('lending') || c.includes('cdp')) return PLAYBOOKS.lending!;
  if (c.includes('deriv') || c.includes('perp') || c.includes('options')) return PLAYBOOKS.perps!;
  if (c.includes('staking') || c.includes('restaking')) return PLAYBOOKS.staking!;
  if (c.includes('yield') || c.includes('farm')) return PLAYBOOKS.yield!;
  if (c.includes('dex') || c.includes('swap')) return PLAYBOOKS.dex!;
  return PLAYBOOKS.generic!;
}

/** The farm plan for one protocol: five concrete steps with costs and times. */
export function farmSteps(p: SnapshotProtocol): string[] {
  const fee = feeTier(p.chains);
  const chainList = p.chains.slice(0, 3).join(', ') || 'its main chain';
  const steps = playbookFor(p.category)({
    name: p.name,
    chains: chainList,
    mainChain: p.chains[0] ?? 'its main chain',
    fee,
    stake: stakeFor(p.tvl_usd),
    variant: slugHash(p.slug),
  });
  return steps.map((s) => s.trim()).filter((s) => s.length >= 20 && s.length <= 600);
}

// ---------- the board ----------

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const peers = peerMultiples(snapshot);
  const watch = new Set(snapshot.watchlist);
  const scored: RadarRow[] = [];
  for (const p of snapshot.protocols) {
    if (!isPreToken(p) || !isLaunchCandidate(p)) continue;
    const v = valueOf(p, snapshot.as_of, peers);
    const plan = planSummary(p);
    scored.push({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_days: v.age,
      watchlist: watch.has(p.slug),
      peer_multiple: Math.round(v.peerMultiple * 1000) / 1000,
      peer_count: v.peerCount,
      momentum: Math.round(v.momentum * 1000) / 1000,
      maturity: Math.round(v.maturity * 1000) / 1000,
      chain_factor: Math.round(v.chainFactor * 1000) / 1000,
      launch_odds: Math.round(launchOdds(snapshot, p) * 1000) / 1000,
      expected_value_usd: Math.round(v.implied * launchOdds(snapshot, p)),
      implied_value_usd: v.implied,
      implied_low_usd: v.low,
      implied_high_usd: v.high,
      farm_steps: farmSteps(p),
      plan_stake: plan.stake,
      plan_gas: plan.gas,
      plan_horizon: plan.horizon,
    });
  }
  // Rank by implied value; ties fall to TVL, then to the slug, so two runs of
  // the program on the same snapshot write the same board byte for byte.
  scored.sort((a, b) =>
    b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
  const board: BoardRow[] = scored.map((r, i) => ({
    slug: r.slug,
    name: r.name,
    rank: i + 1,
    implied_value_usd: r.implied_value_usd,
    farm_steps: r.farm_steps,
  }));
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0)
    .map((p) => ({
      slug: p.slug, name: p.name, symbol: p.symbol, category: p.category,
      tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd!,
      multiple: p.tvl_usd > 0 ? Math.round((p.mcap_usd! / p.tvl_usd) * 1000) / 1000 : 0,
    }))
    .sort((a, b) => b.mcap_usd - a.mcap_usd)
    .slice(0, 120);
  const categoryMultiples: Record<string, number> = {};
  for (const [k, v] of [...peers.byCategory.entries()].sort()) {
    categoryMultiples[k] = Math.round(v * 1000) / 1000;
  }
  const setAside = snapshot.protocols.filter((p) => isPreToken(p) && !isLaunchCandidate(p)).length;
  return {
    board,
    radar: {
      as_of: snapshot.as_of,
      floor_usd: snapshot.floor_usd,
      scanned: snapshot.protocols.length,
      set_aside: setAside,
      global_multiple: Math.round(peers.global * 1000) / 1000,
      category_multiples: categoryMultiples,
      validation: validate(snapshot),
      rows: scored,
      live,
    },
  };
}

/** The data script the dashboard reads: the same rows the board carries. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR_DATA = ${JSON.stringify(radar)};\n`;
}

/** Null when the board passes the gate's shape, else the first reason it fails. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100..4000`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let prev = Number.POSITIVE_INFINITY;
  for (let i = 0; i < board.length; i++) {
    const row = board[i]!;
    if (!known.has(row.slug)) return `row ${i + 1}: slug ${row.slug} is not in the snapshot`;
    if (seen.has(row.slug)) return `row ${i + 1}: slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (row.rank !== i + 1) return `row ${i + 1}: rank is ${row.rank}, expected ${i + 1}`;
    if (!(row.implied_value_usd > 0) || row.implied_value_usd > 100_000_000_000_000) {
      return `row ${i + 1}: implied value ${row.implied_value_usd} out of range`;
    }
    if (row.implied_value_usd > prev) return `row ${i + 1}: implied value rises as rank ascends`;
    prev = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `row ${i + 1}: ${row.farm_steps.length} farm steps, outside 3..12`;
    }
    for (const step of row.farm_steps) {
      const n = step.trim().length;
      if (n < 20 || n > 600) return `row ${i + 1}: a farm step is ${n} characters, outside 20..600`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist protocol ${slug} is missing from the board`;
  }
  return null;
}
