import type { Db, Q } from '../db/types';
import { fetchSource } from './fetch';
import { getCoverage } from './reports';

/**
 * Implied vol versus hedge cost. Annualized hedge costs are the desk's weekly marks, shown exactly as supplied with the
 * sign removed. Seven-day at-the-money implied volatility is computed here from public option prices (Nasdaq option
 * chain, delayed): never estimated, never back-filled. A week with no recorded IV says so.
 */
export const WEEKS = 4;
export type Side = 'Long' | 'Short';
const TICKER = /^[A-Z][A-Z0-9.\-]{0,14}$/;

// ---------- desk cost files ----------
export type CostLine = { symbol: string; direction: Side; cost: number; display: string };
/** Reads the desk's pasted block ("AMD  Short  -0.8%"); header lines and stray characters are ignored. */
export function parseCostText(text: string): { rows: CostLine[]; invalid: string[] } {
  const rows = new Map<string, CostLine>(),
    invalid: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[[\]]/g, '').trim();
    if (!line || /^ticker\b/i.test(line) || /^week\b|^this is\b/i.test(line)) continue;
    const m = /^([A-Za-z][A-Za-z0-9.\-]{0,14})\s+(long|short)\s+([+-]?\d+(?:\.\d+)?)\s*%$/i.exec(line);
    if (!m) {
      invalid.push(line);
      continue;
    }
    const symbol = m[1].toUpperCase(),
      direction = (m[2][0].toUpperCase() + m[2].slice(1).toLowerCase()) as Side;
    const n = m[3].replace(/^[+-]/, '');
    // Costs are shown as absolute numbers, keeping the decimals the desk supplied.
    rows.set(symbol + ':' + direction, { symbol, direction, cost: Number(n), display: n + '%' });
  }
  return { rows: [...rows.values()], invalid };
}

/** Pairs (symbol and side) currently held anywhere in the client book. */
async function heldPairs(q: Q): Promise<Set<string>> {
  const r = await q(
    'select distinct h.symbol,h.direction from live_holdings h join live_accounts a on a.id=h.account_id join live_clients c on c.id=a.client_id where h.active and a.active and c.active',
  );
  return new Set(r.map((x) => String(x.symbol) + ':' + String(x.direction)));
}

/** Stores one week of desk marks, keeping only stocks the book holds on that side. Re-sending a week replaces it. */
export async function importCosts(db: Db, markDate: string, text: string) {
  const { rows, invalid } = parseCostText(text);
  return db.asService(async (q) => {
    const held = await heldPairs(q);
    const keep = rows.filter((r) => held.has(r.symbol + ':' + r.direction));
    const skipped = rows
      .filter((r) => !held.has(r.symbol + ':' + r.direction))
      .map((r) => r.symbol + ' ' + r.direction);
    if (keep.length) {
      await q('delete from live_hedge_costs where mark_date=$1', [markDate]);
      await q(
        "insert into live_hedge_costs(symbol,direction,mark_date,cost,display,source) select symbol,direction,$2::date,cost,display,'Desk weekly hedge-cost file' from jsonb_to_recordset($1::jsonb) as x(symbol text,direction text,cost numeric,display text)",
        [JSON.stringify(keep), markDate],
      );
    }
    return { stored: keep.length, read: rows.length, skipped, invalid };
  });
}

// ---------- implied volatility ----------
const R = 0.04; // Annual risk-free rate; at a seven-day horizon its effect on implied volatility is negligible.
const ncdf = (x: number) => {
  // Abramowitz-Stegun approximation of the standard normal CDF (error < 7.5e-8).
  const t = 1 / (1 + 0.2316419 * Math.abs(x)),
    d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
};
export function bsPrice(call: boolean, S: number, K: number, T: number, sigma: number, r = R): number {
  const v = sigma * Math.sqrt(T),
    d1 = (Math.log(S / K) + (r + (sigma * sigma) / 2) * T) / v,
    d2 = d1 - v;
  return call ? S * ncdf(d1) - K * Math.exp(-r * T) * ncdf(d2) : K * Math.exp(-r * T) * ncdf(-d2) - S * ncdf(-d1);
}
/** Volatility that reproduces an option price (bisection); null when the price is outside no-arbitrage bounds. */
export function impliedVol(call: boolean, price: number, S: number, K: number, T: number): number | null {
  const intrinsic = Math.max(0, call ? S - K * Math.exp(-R * T) : K * Math.exp(-R * T) - S);
  if (!(price > intrinsic) || price >= (call ? S : K)) return null;
  let lo = 0.005,
    hi = 6;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (bsPrice(call, S, K, T, mid) > price) hi = mid;
    else lo = mid;
  }
  const v = (lo + hi) / 2;
  return v > 0.006 && v < 5.9 ? v : null;
}

export type ChainRow = { strike: number; cBid: number; cAsk: number; pBid: number; pAsk: number };
export type Chain = { symbol: string; spot: number; asOf: string; expiries: { date: string; rows: ChainRow[] }[] };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const longDate = (s: string) => {
  const m = /([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/.exec(s);
  const mi = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  return m && mi >= 0 ? m[3] + '-' + String(mi + 1).padStart(2, '0') + '-' + m[2].padStart(2, '0') : null;
};
const num = (x: unknown) => {
  const n = Number(String(x ?? '').replace(/[$,]/g, ''));
  return Number.isFinite(n) ? n : NaN;
};
/** Nasdaq option-chain JSON: last trade (price and date), then rows grouped under full-date expiry headers. */
export function parseNasdaqChain(text: string, symbol: string): Chain {
  const j = JSON.parse(text) as {
    data?: { lastTrade?: string; table?: { rows?: Record<string, unknown>[] } } | null;
  };
  const lt = j.data?.lastTrade ?? '';
  const spot = num(/\$([\d,.]+)/.exec(lt)?.[1]);
  const asOf = longDate(/AS OF ([A-Z]{3} \d{1,2}, \d{4})/i.exec(lt)?.[1] ?? '');
  if (!(spot > 0) || !asOf) throw new Error('SOURCE_SCHEMA');
  const expiries: Chain['expiries'] = [];
  for (const r of j.data?.table?.rows ?? []) {
    if (r.expirygroup) {
      const d = longDate(String(r.expirygroup));
      if (d) expiries.push({ date: d, rows: [] });
      continue;
    }
    const strike = num(r.strike);
    if (!expiries.length || !(strike > 0)) continue;
    expiries
      .at(-1)!
      .rows.push({ strike, cBid: num(r.c_Bid), cAsk: num(r.c_Ask), pBid: num(r.p_Bid), pAsk: num(r.p_Ask) });
  }
  if (!expiries.some((e) => e.rows.length)) throw new Error('SOURCE_SCHEMA');
  return { symbol, spot, asOf, expiries };
}

const days = (a: string, b: string) => (Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000;
const mid = (bid: number, ask: number) => (bid > 0 && ask >= bid && ask / bid < 3 ? (bid + ask) / 2 : NaN);
export type IvPoint = { expiry: string; days: number; strike: number; iv: number };
/** At-the-money IV of one expiry: call and put at the strike nearest spot, from bid/ask midpoints. */
export function expiryIv(chain: Chain, e: Chain['expiries'][number]): IvPoint | null {
  const T = days(chain.asOf, e.date);
  if (T < 2 || !e.rows.length) return null;
  const atm = e.rows.reduce((a, b) => (Math.abs(b.strike - chain.spot) < Math.abs(a.strike - chain.spot) ? b : a));
  const t = T / 365;
  const ivs = [
    impliedVol(true, mid(atm.cBid, atm.cAsk), chain.spot, atm.strike, t),
    impliedVol(false, mid(atm.pBid, atm.pAsk), chain.spot, atm.strike, t),
  ].filter((v): v is number => v != null);
  return ivs.length
    ? { expiry: e.date, days: T, strike: atm.strike, iv: ivs.reduce((a, b) => a + b, 0) / ivs.length }
    : null;
}
/**
 * Seven-day ATM IV: total variance interpolated between the expiries either side of seven days; the nearest expiry
 * alone when only one side is listed. Returned in percent.
 */
export function sevenDayIv(chain: Chain): { iv: number; used: IvPoint[] } | null {
  const pts = chain.expiries.map((e) => expiryIv(chain, e)).filter((p): p is IvPoint => !!p);
  if (!pts.length) return null;
  const below = pts.filter((p) => p.days <= 7).at(-1),
    above = pts.find((p) => p.days >= 7);
  if (below && above && above.days > below.days) {
    const w1 = below.iv ** 2 * below.days,
      w2 = above.iv ** 2 * above.days;
    const w = w1 + ((w2 - w1) * (7 - below.days)) / (above.days - below.days);
    return w > 0 ? { iv: Math.sqrt(w / 7) * 100, used: [below, above] } : null;
  }
  const one = above ?? below!;
  return { iv: one.iv * 100, used: [one] };
}

export const chainUrl = (symbol: string, from: string, to: string) =>
  'https://api.nasdaq.com/api/quote/' +
  encodeURIComponent(symbol) +
  '/option-chain?assetclass=stocks&limit=400&money=at&fromdate=' +
  from +
  '&todate=' +
  to;
const plusDays = (d: string, n: number) =>
  new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);

/** Fetches and stores today's seven-day ATM IV for every stock held in the book. Failures keep earlier values. */
export async function collectIv(db: Db, now = new Date(), signal = AbortSignal.timeout(45000)) {
  const symbols = await db.asService(async (q) =>
    [...new Set([...(await heldPairs(q))].map((p) => p.split(':')[0]))].sort(),
  );
  const today = now.toISOString().slice(0, 10);
  const results: { symbol: string; ok: boolean; detail: string }[] = [];
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < symbols.length; i += 6)
    await Promise.all(
      symbols.slice(i, i + 6).map(async (symbol) => {
        const url = chainUrl(symbol, plusDays(today, -3), plusDays(today, 40));
        try {
          const chain = parseNasdaqChain((await fetchSource(url, signal)).text, symbol);
          const v = sevenDayIv(chain);
          if (!v) throw new Error('SOURCE_NO_QUOTES');
          rows.push({
            symbol,
            trade_date: chain.asOf,
            iv: Number(v.iv.toFixed(2)),
            as_of: chain.asOf + 'T21:00:00Z',
            spot: chain.spot,
            detail: { used: v.used.map((p) => ({ ...p, iv: Number((p.iv * 100).toFixed(2)) })) },
            source_url: url,
          });
          results.push({ symbol, ok: true, detail: 'Option chain read.' });
        } catch (e) {
          results.push({
            symbol,
            ok: false,
            detail: e instanceof Error && /^SOURCE_/.test(e.message) ? e.message : 'SOURCE_UNAVAILABLE',
          });
        }
      }),
    );
  await db.asService(async (q) => {
    if (rows.length)
      await q(
        "insert into live_iv(symbol,trade_date,iv,as_of,spot,detail,source,source_url) select symbol,trade_date,iv,as_of,spot,detail,'Nasdaq option chain (delayed), ATM IV computed by Morning Brief',source_url from jsonb_to_recordset($1::jsonb) as x(symbol text,trade_date date,iv numeric,as_of timestamptz,spot numeric,detail jsonb,source_url text) on conflict(symbol,trade_date) do update set iv=excluded.iv,as_of=excluded.as_of,spot=excluded.spot,detail=excluded.detail,source_url=excluded.source_url,fetched_at=now()",
        [JSON.stringify(rows)],
      );
    for (const r of results)
      await q(
        'insert into live_source_checks(source_key,checked_at,succeeded,accepted,detail) values($1,now(),$2,$3,$4) on conflict(source_key) do update set checked_at=excluded.checked_at,succeeded=excluded.succeeded,accepted=excluded.accepted,detail=excluded.detail',
        ['iv:' + r.symbol, r.ok, r.ok ? 1 : 0, r.detail],
      );
  });
  return { ok: rows.length, failed: results.filter((r) => !r.ok).map((r) => r.symbol) };
}
/** Refresh-cycle entry: reads option chains at most once an hour. */
export async function prepareIv(db: Db, now = new Date()) {
  const [r] = await db.asService((q) => q('select max(fetched_at) at from live_iv'));
  if (r?.at && now.getTime() - new Date(String(r.at)).getTime() < 60 * 60000) return null;
  return collectIv(db, now);
}

// ---------- view ----------
export type Week = {
  date: string;
  cost: number | null;
  display: string | null;
  iv: number | null;
  ivDate: string | null;
};
export type HedgeRow = {
  symbol: string;
  direction: Side;
  clients: number;
  weeks: Week[];
  latestCost: { display: string; cost: number; date: string; uploadedAt: string } | null;
  latestIv: { iv: number; date: string; asOf: string; spot: number; source: string; url: string } | null;
  median: number | null;
};
export type HedgeView = { weeks: string[]; rows: HedgeRow[] };
const iso = (x: unknown) => (x instanceof Date ? x.toISOString() : String(x));
const day = (x: unknown) => iso(x).slice(0, 10);
export const median = (v: number[]) => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b),
    m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** IV paired with a weekly mark: the same date, or the last session before it when the mark falls on a closed day. */
export function pairIv(ivs: { date: string; iv: number }[], mark: string) {
  const hit = ivs.filter((x) => x.date <= mark && days(x.date, mark) <= 3).at(-1);
  return hit ? { iv: hit.iv, date: hit.date } : null;
}
/** Rows for the stocks this person's clients hold (read under their own access), with the last four weekly marks. */
export async function getHedgeView(db: Db, profileId: string): Promise<HedgeView> {
  const book = await getCoverage(db, profileId);
  const pairs = new Map<string, { symbol: string; direction: Side; clients: Set<string> }>();
  for (const h of book.holdings) {
    const k = h.symbol + ':' + h.direction;
    if (!pairs.has(k)) pairs.set(k, { symbol: h.symbol, direction: h.direction as Side, clients: new Set() });
    pairs.get(k)!.clients.add(h.clientId);
  }
  const symbols = [...new Set([...pairs.values()].map((p) => p.symbol))];
  const [costs, ivs] = await db.asService(async (q) => [
    await q(
      'select symbol,direction,mark_date,cost,display,uploaded_at from live_hedge_costs where symbol = any($1) order by mark_date',
      [symbols],
    ),
    await q(
      "select symbol,trade_date,iv,as_of,spot,source,source_url from live_iv where symbol = any($1) and trade_date >= current_date - interval '120 days' order by trade_date",
      [symbols],
    ),
  ]);
  const weeks = [...new Set(costs.map((c) => day(c.mark_date)))].sort().slice(-WEEKS);
  const rows: HedgeRow[] = [...pairs.values()]
    .map((p) => {
      const mine = costs.filter((c) => c.symbol === p.symbol && c.direction === p.direction);
      const iv = ivs
        .filter((x) => x.symbol === p.symbol)
        .map((x) => ({ date: day(x.trade_date), iv: Number(x.iv), r: x }));
      const w: Week[] = weeks.map((d) => {
        const c = mine.find((x) => day(x.mark_date) === d);
        const v = pairIv(iv, d);
        return {
          date: d,
          cost: c ? Number(c.cost) : null,
          display: c ? String(c.display) : null,
          iv: v?.iv ?? null,
          ivDate: v?.date ?? null,
        };
      });
      const lc = mine.at(-1),
        li = iv.at(-1);
      return {
        symbol: p.symbol,
        direction: p.direction,
        clients: p.clients.size,
        weeks: w,
        latestCost: lc
          ? {
              display: String(lc.display),
              cost: Number(lc.cost),
              date: day(lc.mark_date),
              uploadedAt: iso(lc.uploaded_at),
            }
          : null,
        latestIv: li
          ? {
              iv: li.iv,
              date: li.date,
              asOf: iso(li.r.as_of),
              spot: Number(li.r.spot),
              source: String(li.r.source),
              url: String(li.r.source_url),
            }
          : null,
        median: median(w.filter((x) => x.cost != null).map((x) => x.cost!)),
      };
    })
    .sort((a, b) => a.symbol.localeCompare(b.symbol) || a.direction.localeCompare(b.direction));
  return { weeks, rows };
}
export const validTicker = (s: string) => TICKER.test(s);
