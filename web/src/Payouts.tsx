import { useEffect, useRef, useState } from 'react';
import { api, date, money, type Forecast, type Plan } from './api.ts';
import { ticks } from './Chart.tsx';
import { useSave } from './forms.tsx';

type Account = Plan['accounts'][number];
const H = 280;
const PAD = { top: 26, right: 12, bottom: 28, left: 58 };

/** Money reaching the bank, by week. */
export function PayoutChart({ f }: { f: Forecast }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setW(Math.max(280, e!.contentRect.width)));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  const weeks: { from: string; confirmed: number; expected: number; lines: Forecast['lines'] }[] = [];
  f.days.forEach((d, i) => { if (i % 7 === 0) weeks.push({ from: d.day, confirmed: 0, expected: 0, lines: [] }); });
  for (const l of f.lines) {
    if (l.kind !== 'payout') continue;
    const k = weeks.findLast((x) => x.from <= l.day);
    if (!k) continue;
    k.confirmed += l.amount - l.estimated; k.expected += l.estimated; k.lines.push(l);
  }
  const ys = ticks(0, Math.max(1, ...weeks.map((k) => k.confirmed + k.expected)));
  const top = ys.at(-1)!;
  const y = (v: number) => PAD.top + (1 - v / top) * (H - PAD.top - PAD.bottom);
  const band = (w - PAD.left - PAD.right) / weeks.length;
  const bar = Math.min(24, band * 0.6);
  const fmt = new Intl.NumberFormat(undefined, { notation: top >= 1e6 ? 'compact' : 'standard', maximumFractionDigits: 1 });
  const k = hover === null ? null : weeks[hover]!;
  const move = (x: number) => setHover(Math.min(weeks.length - 1, Math.max(0, Math.floor((x - box.current!.getBoundingClientRect().left - PAD.left) / band))));
  return (
    <figure className="chart">
      <div className="legend"><span><i style={{ background: 'var(--series-2)' }} />Confirmed</span><span><i style={{ background: 'var(--muted-line)' }} />From expected sales</span></div>
      <div ref={box} className="plot" tabIndex={0} role="group" aria-label="Amazon payouts by the week they reach your bank. Use the arrow keys to read each week."
        onPointerMove={(e) => move(e.clientX)} onPointerDown={(e) => move(e.clientX)} onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
        onKeyDown={(e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); setHover((h) => Math.min(weeks.length - 1, Math.max(0, (h ?? (d > 0 ? -1 : weeks.length)) + d))); } }}>
        <svg width={w} height={H} aria-hidden="true">
          {ys.map((v) => <g key={v}><line x1={PAD.left} x2={w - PAD.right} y1={y(v)} y2={y(v)} className={v === 0 ? 'axis' : 'grid'} /><text x={PAD.left - 8} y={y(v) + 4} textAnchor="end">{fmt.format(v / 100)}</text></g>)}
          {weeks.map((b, i) => {
            const x = PAD.left + band * i + (band - bar) / 2;
            const split = y(b.confirmed);
            const end = y(b.confirmed + b.expected);
            const cap = (from: number, to: number) => { const r = Math.min(4, from - to); return `M${x},${from}V${to + r}q0,${-r} ${r},${-r}h${bar - 2 * r}q${r},0 ${r},${r}V${from}Z`; };
            const gap = b.confirmed > 0 ? 2 : 0;
            return <g key={b.from} opacity={hover === null || hover === i ? 1 : 0.55}>
              {b.confirmed > 0 && (b.expected > 0 ? <rect x={x} width={bar} y={split} height={y(0) - split} fill="var(--series-2)" /> : <path d={cap(y(0), split)} fill="var(--series-2)" />)}
              {split - gap - end > 0 && b.expected > 0 && <path d={cap(split - gap, end)} fill="var(--muted-line)" />}
              {(w > 620 || i % 3 === 0) && i % (w > 620 ? 2 : 1) === 0 && <text x={x + bar / 2} y={H - 8} textAnchor="middle">{date(b.from)}</text>}
            </g>;
          })}
        </svg>
        {k && <div className="tip" role="status" style={hover! > weeks.length / 2 ? { right: w - PAD.left - band * hover! + 4 } : { left: PAD.left + band * (hover! + 1) + 4 }}>
          <b>Week from {date(k.from)}</b>
          <div><i style={{ background: 'var(--series-2)' }} />Confirmed<strong>{money(k.confirmed, f.currency)}</strong></div>
          <div><i style={{ background: 'var(--muted-line)' }} />From expected sales<strong>{money(k.expected, f.currency)}</strong></div>
          {k.lines.length > 0 && <hr />}
          {k.lines.slice(0, 5).map((l, i) => <div key={i} className="ev">{date(l.day)}, {l.label.replace('Amazon payout, ', '')}<strong>{money(l.amount, f.currency)}</strong></div>)}
          {k.lines.length > 5 && <div className="ev">and {k.lines.length - 5} more</div>}
        </div>}
      </div>
    </figure>
  );
}

export function PayoutTable({ f, accounts }: { f: Forecast; accounts: Account[] }) {
  const [all, setAll] = useState(false);
  const store = (id?: string) => accounts.find((a) => a.id === id);
  const rows = f.lines.filter((l) => l.kind === 'payout');
  const recent = accounts.flatMap((a) => a.recentPayouts.map((p) => ({ ...p, a }))).filter((p) => p.paid).sort((x, y) => y.started.localeCompare(x.started));
  const name = (a?: Account) => <>{a?.marketplace}{a && a.accountType !== 'Standard orders' && <small>{a.accountType}</small>}</>;
  return (
    <div className="split even">
      <section className="card">
        <h2>Coming payouts</h2>
        {rows.length === 0 ? <p className="hint">Amazon is not expected to pay out in the next 90 days.</p> : <div className="scroll"><table>
          <thead><tr><th>In your bank</th><th>Leaves Amazon</th><th>Store</th><th className="num">Amount</th></tr></thead>
          <tbody>{(all ? rows : rows.slice(0, 10)).map((l, i) => <tr key={i}>
            <td>{date(l.day, true)}</td><td>{l.started && date(l.started)}<small>{l.note}</small></td><td>{name(store(l.accountId))}</td>
            <td className="num">{money(l.amount, f.currency)}{l.estimated > 0 && <small>{l.estimated >= l.amount ? 'all' : money(l.estimated, f.currency)} from expected sales</small>}</td>
          </tr>)}</tbody>
        </table></div>}
        {rows.length > 10 && <button className="link" onClick={() => setAll(!all)}>{all ? 'Show less' : `Show all ${rows.length}`}</button>}
      </section>
      <section className="card">
        <h2>Paid in the last 30 days</h2>
        {recent.length === 0 ? <p className="hint">No payouts reached your bank in the last 30 days.</p> : <div className="scroll"><table>
          <thead><tr><th>Left Amazon</th><th>Paid</th><th>Store</th><th className="num">Amount</th></tr></thead>
          <tbody>{recent.map((p) => <tr key={p.a.id + p.id}><td>{date(p.started)}</td><td>{date(p.paid!)}</td><td>{name(p.a)}</td><td className="num">{money(p.amount, f.currency)}</td></tr>)}</tbody>
        </table></div>}
      </section>
    </div>
  );
}

const WINDOWS = [['late', 'Past its date'], ['days3', 'In 3 days'], ['days7', 'In 4 to 7 days'], ['days14', 'In 8 to 14 days'], ['later', 'Later']] as const;

export function Releases({ accounts, currency }: { accounts: Account[]; currency: string }) {
  if (!accounts.some((a) => WINDOWS.some(([k]) => a.releases[k]))) return null;
  return (
    <section className="card">
      <h2>When Amazon releases deferred money</h2>
      <div className="scroll wide"><table>
        <thead><tr><th>Store</th>{WINDOWS.map(([k, label]) => <th key={k} className="num">{label}</th>)}</tr></thead>
        <tbody>
          {accounts.map((a) => <tr key={a.id}><td>{a.marketplace}</td>{WINDOWS.map(([k]) => <td key={k} className="num">{a.releases[k] ? money(a.releases[k], currency) : '–'}</td>)}</tr>)}
          {accounts.length > 1 && <tr className="total"><td>Total</td>{WINDOWS.map(([k]) => <td key={k} className="num">{money(accounts.reduce((s, a) => s + a.releases[k], 0), currency)}</td>)}</tr>}
        </tbody>
      </table></div>
      <p className="hint">Released money leaves with the next payout, then needs a few business days to reach your bank.</p>
    </section>
  );
}

export function BankDays({ a, reload }: { a: Account; reload: () => Promise<void> }) {
  const [value, setValue] = useState(String(a.bankDays));
  const { error, setError, busy, run } = useSave();
  useEffect(() => setValue(String(a.bankDays)), [a.bankDays]);
  const save = (days: number | null) => run(async () => { await api('PUT', '/api/bank-days', { accountId: a.id, days }); await reload(); });
  const commit = () => {
    const n = Number(value);
    if (value.trim() === '' || !Number.isInteger(n) || n < 0 || n > 30) return setError('Use a whole number from 0 to 30.');
    setError('');
    if (n !== a.bankDays) void save(n);
  };
  return (
    <div className="bankdays">
      <label className="inline"><input type="number" min={0} max={30} step={1} aria-label={`Business days for ${a.marketplace} payouts to reach your bank`} value={value} disabled={busy}
        onChange={(e) => setValue(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} /> business days</label>
      {error ? <small className="error" role="alert">{error}</small> : a.bankDaysSet ? <button className="link" disabled={busy} onClick={() => save(null)}>Use the automatic time</button> : <small>Automatic. Type your own to change it.</small>}
    </div>
  );
}
