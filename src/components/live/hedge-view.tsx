'use client';
import { useMemo, useState } from 'react';
import { ChevronDown, ExternalLink, Search, Upload } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/states';
import { cn } from '@/lib/cn';
import type { HedgeRow, HedgeView as View } from '@/lib/live/hedge';

const pct = (v: number, d = 1) => v.toFixed(d) + '%';
const md = (d: string) =>
  new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const full = (d: string) =>
  new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
const stamp = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/New_York',
    timeZoneName: 'short',
  });
/** Costs are shown as supplied; the median is derived, so it keeps the desk's one-decimal style where possible. */
const costText = (v: number) => (Number.isInteger(v * 10) ? v.toFixed(1) : v.toFixed(2)) + '%';
const key = (r: HedgeRow) => r.symbol + ':' + r.direction;

type Slot = {
  label: string;
  date: string | null;
  iv: number | null;
  ivDate: string | null;
  cost: string | null;
  costN: number | null;
};
function slots(row: HedgeRow, weeks: string[]): Slot[] {
  const s: Slot[] = row.weeks.map((w) => ({
    label: 'Week of ' + md(w.date),
    date: w.date,
    iv: w.iv,
    ivDate: w.ivDate,
    cost: w.display,
    costN: w.cost,
  }));
  // A separate "Latest" point when the IV feed is newer than the last desk mark (the two update at different times).
  const last = weeks.at(-1);
  if (row.latestIv && (!last || row.latestIv.date > last))
    s.push({
      label: 'Latest',
      date: row.latestIv.date,
      iv: row.latestIv.iv,
      ivDate: row.latestIv.date,
      cost: null,
      costN: null,
    });
  return s;
}

function Lines({
  data,
  hover,
  setHover,
  title,
  color,
  format,
  showAxis,
  gapNote,
}: {
  data: (number | null)[];
  hover: number | null;
  setHover: (i: number | null) => void;
  title: string;
  color: string;
  format: (v: number) => string;
  showAxis: string[] | null;
  gapNote?: string;
}) {
  const W = 1100,
    H = showAxis ? 150 : 120,
    padL = 60,
    padR = 90,
    padT = 26,
    padB = showAxis ? 30 : 8;
  const vals = data.filter((v): v is number => v != null);
  const lo0 = vals.length ? Math.min(...vals) : 0,
    hi0 = vals.length ? Math.max(...vals) : 1;
  const span = hi0 - lo0 || Math.max(hi0 * 0.2, 1);
  const lo = Math.max(0, lo0 - span * 0.25),
    hi = hi0 + span * 0.25;
  const x = (i: number) => padL + ((W - padL - padR) * (i + 0.5)) / data.length;
  const y = (v: number) => padT + ((hi - v) / (hi - lo)) * (H - padT - padB);
  const ticks = [0, 1, 2, 3].map((i) => lo + ((hi - lo) * i) / 3);
  const step = (hi - lo) / 3;
  const axis = (v: number) => v.toFixed(step < 0.1 ? 2 : step < 1 ? 1 : 0) + '%';
  // Consecutive recorded points are joined; a gap breaks the line instead of being drawn over.
  const segs: string[] = [];
  let cur = '';
  data.forEach((v, i) => {
    if (v == null) {
      if (cur) segs.push(cur);
      cur = '';
    } else cur += (cur ? ' L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1);
  });
  if (cur) segs.push(cur);
  const lastIdx = data
    .map((v, i) => (v == null ? -1 : i))
    .filter((i) => i >= 0)
    .at(-1);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none" role="img" aria-label={title}>
      <text x={padL - 44} y={14} fontSize={12} fontWeight={600} fill="currentColor">
        {title}
      </text>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity={0.08} />
          <text x={padL - 8} y={y(t) + 4} textAnchor="end" fontSize={10.5} fill="currentColor" fillOpacity={0.6}>
            {axis(t)}
          </text>
        </g>
      ))}
      {hover != null ? (
        <line
          x1={x(hover)}
          x2={x(hover)}
          y1={padT - 6}
          y2={H - padB}
          stroke="currentColor"
          strokeOpacity={0.25}
          strokeDasharray="3 3"
        />
      ) : null}
      {(() => {
        const lead = data.findIndex((v) => v != null);
        const n = lead < 0 ? data.length : lead;
        if (!gapNote || n < 1) return null;
        const cw = (W - padL - padR) / data.length;
        return (
          <g>
            <rect
              x={padL + 4}
              y={padT - 4}
              width={cw * n - 8}
              height={H - padT - padB + 4}
              rx={6}
              fill="currentColor"
              fillOpacity={0.04}
            />
            <text
              x={padL + (cw * n) / 2}
              y={(padT + H - padB) / 2 + 4}
              textAnchor="middle"
              fontSize={12}
              fill="currentColor"
              fillOpacity={0.6}
            >
              {gapNote}
            </text>
          </g>
        );
      })()}
      {segs.map((d) => (
        <path key={d} d={d} fill="none" stroke={color} strokeWidth={2.2} strokeLinejoin="round" />
      ))}
      {data.map((v, i) =>
        v == null ? (
          gapNote && data.slice(0, i + 1).every((x) => x == null) ? null : (
            <text
              key={i}
              x={x(i)}
              y={(padT + H - padB) / 2}
              textAnchor="middle"
              fontSize={10}
              fill="currentColor"
              fillOpacity={0.4}
            >
              —
            </text>
          )
        ) : (
          <circle
            key={i}
            cx={x(i)}
            cy={y(v)}
            r={hover === i ? 5.5 : 4}
            fill={i === lastIdx ? '#fff' : color}
            stroke={color}
            strokeWidth={2}
          />
        ),
      )}
      {lastIdx != null && data[lastIdx] != null ? (
        <text x={x(lastIdx) + 12} y={y(data[lastIdx]!) + 4} fontSize={13} fontWeight={700} fill={color} className="num">
          {format(data[lastIdx]!)}
        </text>
      ) : null}
      {showAxis?.map((l, i) => (
        <text
          key={l + i}
          x={x(i)}
          y={H - 9}
          textAnchor="middle"
          fontSize={11}
          fill="currentColor"
          fillOpacity={hover === i ? 1 : 0.65}
          fontWeight={hover === i ? 600 : 400}
        >
          {l}
        </text>
      ))}
      {data.map((_, i) => (
        <rect
          key={'h' + i}
          x={x(i) - (W - padL - padR) / data.length / 2}
          y={0}
          width={(W - padL - padR) / data.length}
          height={H}
          fill="transparent"
          onMouseEnter={() => setHover(i)}
          onTouchStart={() => setHover(i)}
        />
      ))}
    </svg>
  );
}

function History({ row, weeks }: { row: HedgeRow; weeks: string[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const s = slots(row, weeks);
  const h = hover == null ? null : s[hover];
  const missingIv = s.filter((x) => x.label !== 'Latest' && x.iv == null).length;
  return (
    <Card className="overflow-hidden">
      {/* Header carries both latest values with their own timestamps, so the charts sit right under the table. */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 bg-navy px-5 py-3 text-white">
        <div>
          <p className="text-[17px] font-semibold tracking-tight">
            {row.symbol} <span className="font-normal text-white/70">{row.direction}</span> · {weeks.length}-week
            history
          </p>
          <p className="text-[12px] text-white/70">IV and hedge cost paired on each desk mark date</p>
        </div>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-[12px]">
          <div>
            <dt className="text-white/60">Latest 7-day ATM IV</dt>
            <dd>
              {row.latestIv ? (
                <>
                  <span className="num text-[16px] font-semibold">{pct(row.latestIv.iv)}</span>{' '}
                  <a href={row.latestIv.url} target="_blank" rel="noreferrer" className="text-white/70 hover:underline">
                    {md(row.latestIv.date)} close <ExternalLink size={10} className="inline" />
                  </a>
                </>
              ) : (
                <span className="text-white/70">Not recorded yet</span>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-white/60">Latest hedge cost</dt>
            <dd>
              {row.latestCost ? (
                <>
                  <span className="num text-[16px] font-semibold text-[#5fe0bd]">{row.latestCost.display}</span>{' '}
                  <span className="text-white/70" title={'Loaded ' + stamp(row.latestCost.uploadedAt)}>
                    week of {md(row.latestCost.date)}
                  </span>
                </>
              ) : (
                <span className="text-white/70">Not supplied</span>
              )}
            </dd>
          </div>
        </dl>
      </div>
      <CardBody className="space-y-1 pb-3 pt-3">
        <div className="relative text-ink" onMouseLeave={() => setHover(null)}>
          <Lines
            data={s.map((x) => x.iv)}
            hover={hover}
            setHover={setHover}
            title="7-day ATM implied volatility (%)"
            gapNote={
              s.some((x) => x.iv != null)
                ? 'IV not recorded for these weeks: recording began with the latest close, and no free source publishes past option prices'
                : 'IV not recorded yet'
            }
            color="#1f3a5f"
            format={(v) => pct(v, 1)}
            showAxis={null}
          />
          <Lines
            data={s.map((x) => x.costN)}
            hover={hover}
            setHover={setHover}
            title="Annualized hedge cost (%)"
            color="#0e8f74"
            format={costText}
            showAxis={s.map((x) => (x.label === 'Latest' ? 'Latest' : md(x.date!)))}
          />
          {h ? (
            <div
              role="status"
              className="pointer-events-none absolute top-8 z-10 min-w-[220px] rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-card"
              style={
                hover! / s.length > 0.55
                  ? { right: 100 - ((hover! + 0.5) / s.length) * 88 + '%' }
                  : { left: ((hover! + 0.5) / s.length) * 88 + 8 + '%' }
              }
            >
              <p className="mb-1.5 font-semibold text-ink">
                {h.label === 'Latest' ? 'Latest · ' + full(h.date!) : h.label}
              </p>
              <div className="flex justify-between gap-6">
                <span className="text-ink-2">7-day ATM IV</span>
                <span className="num font-semibold text-ink">{h.iv != null ? pct(h.iv) : 'Not recorded'}</span>
              </div>
              {h.iv != null && h.ivDate && h.ivDate !== h.date ? (
                <p className="text-[10.5px] text-muted">from the {md(h.ivDate)} close</p>
              ) : null}
              <div className="mt-1 flex justify-between gap-6">
                <span className="text-ink-2">Hedge cost</span>
                <span className="num font-semibold text-ink">
                  {h.cost ?? (h.label === 'Latest' ? 'No newer mark' : 'Not supplied')}
                </span>
              </div>
            </div>
          ) : null}
        </div>
        <p className="text-xs text-muted">
          Hover a week to see its date and both values.
          {missingIv
            ? ' IV is recorded from public option prices each trading day; weeks before recording began show no IV rather than an estimate.'
            : ''}
        </p>
      </CardBody>
    </Card>
  );
}

function FeedSlot() {
  return (
    <div
      aria-disabled="true"
      className="flex cursor-not-allowed items-center justify-between gap-3 rounded-xl border border-dashed border-line bg-surface/60 px-5 py-4 opacity-70"
    >
      <span className="flex items-center gap-2.5">
        <Upload size={16} className="text-muted" />
        <span>
          <span className="block text-[15px] font-semibold text-ink-2">Hedge-cost feed</span>
          <span className="block text-xs text-muted">Weekly desk marks</span>
        </span>
      </span>
      <Badge tone="neutral">Not connected</Badge>
    </div>
  );
}

/** One box for both: type to filter, or open the list and scroll to pick a ticker. */
function TickerPicker({
  symbols,
  value,
  query,
  onQuery,
  onPick,
}: {
  symbols: string[];
  value: string;
  query: string;
  onQuery: (v: string) => void;
  onPick: (s: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const options = ['all', ...symbols.filter((s) => !query.trim() || s.includes(query.trim().toUpperCase()))];
  const pick = (s: string) => {
    onPick(s);
    setOpen(false);
  };
  return (
    <div className="relative" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <Search size={15} className="pointer-events-none absolute left-3 top-2.5 text-muted" />
      <input
        role="combobox"
        aria-expanded={open}
        aria-controls="ticker-list"
        aria-label="Ticker"
        value={query}
        placeholder={value === 'all' ? 'All tickers · type or pick' : value}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setActive((i) => Math.min(i + 1, options.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === 'Enter' && open) {
            e.preventDefault();
            pick(options[Math.min(active, options.length - 1)] ?? 'all');
          } else if (e.key === 'Escape') setOpen(false);
        }}
        className={cn(
          'w-full rounded-lg border border-line bg-surface py-2 pl-9 pr-9 text-sm text-ink shadow-card',
          value !== 'all' && 'placeholder:font-semibold placeholder:text-ink',
        )}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label="Show tickers"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((o) => !o)}
        className="absolute right-2 top-1.5 rounded p-1 text-muted hover:text-ink"
      >
        <ChevronDown size={16} className={cn('transition-transform', open && 'rotate-180')} />
      </button>
      {open ? (
        <ul
          id="ticker-list"
          role="listbox"
          className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-lg border border-line bg-surface py-1 shadow-card"
        >
          {options.map((s, i) => (
            <li
              key={s}
              role="option"
              aria-selected={s === value}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(s)}
              onMouseEnter={() => setActive(i)}
              className={cn(
                'mono flex cursor-pointer items-center justify-between px-3 py-1.5 text-sm',
                i === active ? 'bg-sunken' : '',
                s === value ? 'font-semibold text-brand' : 'text-ink',
              )}
            >
              {s === 'all' ? <span className="font-sans">All tickers</span> : s}
            </li>
          ))}
          {options.length === 1 ? <li className="px-3 py-1.5 text-sm text-muted">No held ticker matches</li> : null}
        </ul>
      ) : null}
    </div>
  );
}

export function HedgeView({ view }: { view: View }) {
  const [ticker, setTicker] = useState('all');
  const [q, setQ] = useState('');
  const withData = view.rows;
  const [sel, setSel] = useState<string | null>(() => {
    const first = withData.find((r) => r.latestCost) ?? withData[0];
    return first ? key(first) : null;
  });
  const shown = useMemo(
    () =>
      withData.filter(
        (r) => (ticker === 'all' || r.symbol === ticker) && (!q.trim() || r.symbol.includes(q.trim().toUpperCase())),
      ),
    [withData, ticker, q],
  );
  const symbols = [...new Set(withData.map((r) => r.symbol))];
  const selected = shown.find((r) => key(r) === sel) ?? shown[0] ?? null;
  const last = view.weeks.at(-1);
  if (!withData.length)
    return (
      <Card>
        <EmptyState title="No holdings in your coverage" body="Hedge costs appear for the stocks your clients hold." />
      </Card>
    );
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,640px)_auto]">
        <TickerPicker
          symbols={symbols}
          value={ticker}
          query={q}
          onQuery={(v) => {
            setQ(v);
            setTicker('all');
          }}
          onPick={(s) => {
            setTicker(s);
            setQ('');
          }}
        />
        <span className="flex items-center justify-self-start rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-card">
          {view.weeks.length} weeks{view.weeks.length ? ` · ${md(view.weeks[0])} – ${md(last!)}` : ''}
        </span>
      </div>
      <Card className="overflow-hidden">
        <div className="bg-navy px-5 py-3 text-white">
          <p className="text-[17px] font-semibold tracking-tight">{ticker === 'all' ? 'All tickers' : ticker}</p>
        </div>
        <div className="max-h-[236px] overflow-auto">
          <table className="w-full min-w-[720px] text-[13px]">
            <caption className="sr-only">Latest implied volatility and hedge cost for each held stock</caption>
            <thead className="sticky top-0 z-10 bg-surface shadow-[0_1px_0_var(--color-line)]">
              <tr className="border-b border-line text-[11px] uppercase tracking-wide text-muted">
                <th scope="col" className="px-5 py-2 text-left font-semibold">
                  Ticker
                </th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">
                  Latest 7-day ATM IV
                </th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">
                  Latest annualized hedge cost
                </th>
                <th scope="col" className="px-5 py-2 text-right font-semibold">
                  {view.weeks.length}-week median hedge cost
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((r) => {
                const on = selected && key(r) === key(selected);
                return (
                  <tr
                    key={key(r)}
                    onClick={() => setSel(key(r))}
                    className={cn('cursor-pointer', on ? 'bg-up-50' : 'hover:bg-sunken/50')}
                    aria-selected={!!on}
                  >
                    <td className="px-5 py-1.5">
                      <button
                        type="button"
                        className="flex items-center gap-2 text-left"
                        onClick={() => setSel(key(r))}
                      >
                        <span className={cn('mono font-semibold', on ? 'text-up' : 'text-ink')}>{r.symbol}</span>
                        <Badge tone={r.direction === 'Long' ? 'up' : 'down'}>{r.direction}</Badge>
                        <span className="text-[11px] text-muted">
                          {r.clients} client{r.clients === 1 ? '' : 's'}
                        </span>
                      </button>
                    </td>
                    <td className="num px-4 text-right text-ink">
                      {r.latestIv ? pct(r.latestIv.iv) : <span className="text-muted">—</span>}
                    </td>
                    <td className="num px-4 text-right font-semibold text-ink">
                      {r.latestCost ? (
                        r.latestCost.display
                      ) : (
                        <span className="font-normal text-muted">Not supplied</span>
                      )}
                    </td>
                    <td className="num px-5 text-right text-ink">
                      {r.median != null ? costText(r.median) : <span className="text-muted">—</span>}
                    </td>
                  </tr>
                );
              })}
              {!shown.length ? (
                <tr>
                  <td colSpan={4} className="px-5 py-8 text-center text-sm text-muted">
                    No held ticker matches “{q}”.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>

      {selected ? <History key={key(selected)} row={selected} weeks={view.weeks} /> : null}

      <FeedSlot />

      <p className="text-xs leading-relaxed text-muted">
        Hedge costs are the desk&apos;s weekly annualized marks, shown as supplied without the sign. Seven-day
        at-the-money implied volatility is computed by Morning Brief from Nasdaq&apos;s delayed option prices: the call
        and put nearest the money in the expiries either side of seven days, interpolated to seven days. Each series
        shows its own date because the two update at different times.
      </p>
    </div>
  );
}
