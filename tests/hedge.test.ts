import { beforeAll, describe, expect, it } from 'vitest';
import { installTestDb, testDb } from './helpers/testdb';
import { signSession } from '../src/lib/auth/session';
import {
  bsPrice,
  expiryIv,
  getHedgeView,
  importCosts,
  impliedVol,
  median,
  pairIv,
  parseCostText,
  parseNasdaqChain,
  sevenDayIv,
  type Chain,
} from '../src/lib/live/hedge';

describe('desk cost files', () => {
  it('reads the pasted block, keeps the supplied decimals and drops the sign', () => {
    const { rows, invalid } = parseCostText(
      [
        'Week of 23rd Nov',
        'Ticker Direction Ann Cost',
        'AMD    Short     -0.8%   ',
        'AAPL   Long      -0.3%',
        'FIG    Long      12.5%   ',
        'UNH    Long      -0.4%   ]',
        'not a cost line',
      ].join('\n'),
    );
    expect(rows).toEqual([
      { symbol: 'AMD', direction: 'Short', cost: 0.8, display: '0.8%' },
      { symbol: 'AAPL', direction: 'Long', cost: 0.3, display: '0.3%' },
      { symbol: 'FIG', direction: 'Long', cost: 12.5, display: '12.5%' },
      { symbol: 'UNH', direction: 'Long', cost: 0.4, display: '0.4%' },
    ]);
    expect(invalid).toEqual(['not a cost line']);
  });
  it('keeps one value per stock and side, the last one supplied', () => {
    expect(parseCostText('TSLA Long -0.5%\nTSLA Long -0.7%\nTSLA Short -0.4%').rows).toHaveLength(2);
    expect(parseCostText('TSLA Long -0.5%\nTSLA Long -0.7%').rows[0].display).toBe('0.7%');
  });
  it('takes the median of the weekly marks', () => {
    expect(median([7.3, 12.3, 14.8, 4.5])).toBeCloseTo(9.8);
    expect(median([1, 3, 2])).toBe(2);
    expect(median([])).toBeNull();
  });
});

describe('implied volatility', () => {
  it('recovers the volatility used to price an option', () => {
    for (const [call, sigma] of [
      [true, 0.25],
      [false, 0.8],
      [true, 1.6],
    ] as const) {
      const p = bsPrice(call, 100, 101, 7 / 365, sigma);
      expect(impliedVol(call, p, 100, 101, 7 / 365)).toBeCloseTo(sigma, 4);
    }
  });
  it('rejects prices outside no-arbitrage bounds', () => {
    expect(impliedVol(true, 0, 100, 100, 0.02)).toBeNull();
    expect(impliedVol(true, 150, 100, 100, 0.02)).toBeNull();
    expect(impliedVol(false, Number.NaN, 100, 100, 0.02)).toBeNull();
  });

  // A chain priced at 40% for the 5-day expiry and 50% for the 12-day expiry.
  const S = 100;
  const priced = (date: string, d: number, sigma: number) => ({
    date,
    rows: [95, 100, 105].map((K) => {
      const c = bsPrice(true, S, K, d / 365, sigma),
        p = bsPrice(false, S, K, d / 365, sigma);
      return { strike: K, cBid: c - 0.005, cAsk: c + 0.005, pBid: p - 0.005, pAsk: p + 0.005 };
    }),
  });
  const chain: Chain = {
    symbol: 'TEST',
    spot: S,
    asOf: '2026-12-04',
    expiries: [priced('2026-12-05', 1, 0.9), priced('2026-12-09', 5, 0.4), priced('2026-12-16', 12, 0.5)],
  };
  it('uses the call and put nearest the money and skips expiries under two days', () => {
    expect(expiryIv(chain, chain.expiries[0])).toBeNull();
    const p = expiryIv(chain, chain.expiries[1])!;
    expect(p.strike).toBe(100);
    expect(p.iv).toBeCloseTo(0.4, 3);
  });
  it('interpolates total variance to exactly seven days', () => {
    const v = sevenDayIv(chain)!;
    const w = 0.4 ** 2 * 5 + ((0.5 ** 2 * 12 - 0.4 ** 2 * 5) * (7 - 5)) / (12 - 5);
    expect(v.iv).toBeCloseTo(Math.sqrt(w / 7) * 100, 1);
    expect(v.used.map((u) => u.expiry)).toEqual(['2026-12-09', '2026-12-16']);
  });
  it('uses a seven-day expiry directly when one is listed', () => {
    const v = sevenDayIv({ ...chain, expiries: [priced('2026-12-11', 7, 0.6)] })!;
    expect(v.iv).toBeCloseTo(60, 1);
  });
  it('reads the Nasdaq option-chain format', () => {
    const json = JSON.stringify({
      data: {
        lastTrade: 'LAST TRADE: $138.63 (AS OF DEC 4, 2026)',
        table: {
          rows: [
            { expirygroup: 'December 11, 2026', strike: null },
            { expirygroup: '', strike: '138.00', c_Bid: '4.10', c_Ask: '4.30', p_Bid: '3.40', p_Ask: '3.60' },
            { expirygroup: '', strike: '139.00', c_Bid: '3.60', c_Ask: '3.80', p_Bid: '3.90', p_Ask: '4.10' },
          ],
        },
      },
    });
    const c = parseNasdaqChain(json, 'NVDA');
    expect(c.spot).toBe(138.63);
    expect(c.asOf).toBe('2026-12-04');
    expect(c.expiries).toEqual([{ date: '2026-12-11', rows: expect.any(Array) }]);
    expect(c.expiries[0].rows[1]).toEqual({ strike: 139, cBid: 3.6, cAsk: 3.8, pBid: 3.9, pAsk: 4.1 });
    const v = sevenDayIv(c)!;
    expect(v.iv).toBeGreaterThan(20);
    expect(v.iv).toBeLessThan(150);
    expect(() => parseNasdaqChain('{"data":null}', 'X')).toThrow('SOURCE_SCHEMA');
  });
  it('pairs IV with a mark on the same date, or the last session before a closed day', () => {
    const ivs = [
      { date: '2026-12-04', iv: 50 },
      { date: '2026-12-07', iv: 55 },
    ];
    expect(pairIv(ivs, '2026-12-07')).toEqual({ iv: 55, date: '2026-12-07' });
    expect(pairIv(ivs, '2026-12-06')).toEqual({ iv: 50, date: '2026-12-04' });
    expect(pairIv(ivs, '2026-12-01')).toBeNull();
    expect(pairIv(ivs, '2026-12-12')).toBeNull();
  });
});

describe('stored weeks and the page view', () => {
  let profile: string;
  beforeAll(async () => {
    installTestDb();
    const db = await testDb();
    const [r] = await db.asService((q) =>
      q(
        "select c.profile_id from live_coverage c join live_holdings h on true join live_accounts a on a.id=h.account_id and a.client_id=c.client_id where h.symbol='TSLA' and h.direction='Short' limit 1",
      ),
    );
    profile = String(r.profile_id);
  }, 60_000);

  it('the four supplied weeks are stored only for stocks held, on the side held', async () => {
    const db = await testDb();
    const weeks = await db.asService((q) =>
      q('select mark_date::text d, count(*)::int n from live_hedge_costs group by 1 order by 1'),
    );
    expect(weeks.map((w) => w.d)).toEqual(['2026-11-09', '2026-11-16', '2026-11-23', '2026-12-01']);
    const stray = await db.asService((q) =>
      q(
        'select c.symbol,c.direction from live_hedge_costs c where not exists(select 1 from live_holdings h where h.active and h.symbol=c.symbol and h.direction=c.direction)',
      ),
    );
    expect(stray).toEqual([]);
    const [tsla] = await db.asService((q) =>
      q(
        "select display,cost from live_hedge_costs where symbol='TSLA' and direction='Short' and mark_date='2026-11-09'",
      ),
    );
    expect(tsla).toMatchObject({ display: '0.4%' });
    expect(Number(tsla.cost)).toBe(0.4);
    // FIG is in every file but held by no client.
    expect(await db.asService((q) => q("select 1 from live_hedge_costs where symbol='FIG'"))).toEqual([]);
  });

  it('builds rows for the covered book with four weeks, latest values and a median', async () => {
    const db = await testDb();
    await db.asService((q) =>
      q(
        "insert into live_iv(symbol,trade_date,iv,as_of,spot,source,source_url) values('TSLA','2026-12-04',48.4,'2026-12-04T21:00:00Z',410.5,'Nasdaq option chain','https://api.nasdaq.com/x'),('TSLA','2026-11-27',51.2,'2026-11-27T21:00:00Z',400,'Nasdaq option chain','https://api.nasdaq.com/x') on conflict do nothing",
      ),
    );
    const view = await getHedgeView(db, profile);
    expect(view.weeks).toEqual(['2026-11-09', '2026-11-16', '2026-11-23', '2026-12-01']);
    const short = view.rows.find((r) => r.symbol === 'TSLA' && r.direction === 'Short')!;
    expect(short.weeks.map((w) => w.display)).toEqual(['0.4%', '0.5%', '0.5%', '0.5%']);
    expect(short.median).toBe(0.5);
    expect(short.latestCost).toMatchObject({ display: '0.5%', date: '2026-12-01' });
    expect(short.latestIv).toMatchObject({ iv: 48.4, date: '2026-12-04' });
    // Dec 1 pairs with no IV (the Nov 27 close is more than three days earlier); nothing is estimated.
    expect(short.weeks[3].iv).toBeNull();
    const held = view.rows.find((r) => !r.latestCost);
    if (held) expect(held.weeks.every((w) => w.cost == null)).toBe(true);
  });

  it('a new week replaces that week only, and skips stocks not held', async () => {
    const db = await testDb();
    const r = await importCosts(db, '2026-12-08', 'TSLA Long -0.9%\nTSLA Short -0.6%\nFIG Long -3.0%\nbad line');
    expect(r).toMatchObject({ stored: 2, read: 3, skipped: ['FIG Long'], invalid: ['bad line'] });
    const again = await importCosts(db, '2026-12-08', 'TSLA Long -1.1%');
    expect(again.stored).toBe(1);
    const rows = await db.asService((q) =>
      q("select symbol,direction,display from live_hedge_costs where mark_date='2026-12-08'"),
    );
    expect(rows).toEqual([{ symbol: 'TSLA', direction: 'Long', display: '1.1%' }]);
    const view = await getHedgeView(db, profile);
    expect(view.weeks).toEqual(['2026-11-16', '2026-11-23', '2026-12-01', '2026-12-08']);
    await db.asService((q) => q("delete from live_hedge_costs where mark_date='2026-12-08'"));
  });

  it('POST /api/live/hedge-costs refuses other sites, checks input, previews without saving, then saves', async () => {
    const route = await import('../src/app/api/live/hedge-costs/route');
    const call = (body: unknown, signed = true) =>
      route.POST(
        new Request('http://x/api/live/hedge-costs', {
          method: 'POST',
          body: JSON.stringify(body),
          headers: signed ? { cookie: 'mb_session=' + signSession(profile) } : { origin: 'https://elsewhere.example' },
        }),
      );
    // A request from another site is refused before anything is read.
    expect((await call({ weekOf: '2026-12-15', text: 'TSLA Long -1%' }, false)).status).toBe(403);
    expect((await call({ weekOf: 'soon', text: 'TSLA Long -1%' })).status).toBe(400);
    expect((await call({ weekOf: '2026-12-15', text: 'nothing here' })).status).toBe(400);
    const db = await testDb();
    const preview = await (
      await call({ weekOf: '2026-12-15', text: 'TSLA Long -1.2%\nFIG Long -2%', preview: true })
    ).json();
    expect(preview).toMatchObject({ preview: true, read: 2, stored: 1 });
    expect(await db.asService((q) => q("select 1 from live_hedge_costs where mark_date='2026-12-15'"))).toEqual([]);
    const saved = await call({ weekOf: '2026-12-15', text: 'TSLA Long -1.2%\nFIG Long -2%' });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ ok: true, stored: 1, skipped: 1 });
    await db.asService((q) => q("delete from live_hedge_costs where mark_date='2026-12-15'"));
  });
});
