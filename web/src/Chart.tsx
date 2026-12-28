import { useEffect, useRef, useState } from 'react';
import { date, money, type Forecast } from './api.ts';

const H = 320;
const PAD = { top: 26, right: 16, bottom: 28, left: 58 };

export function ticks(min: number, max: number): number[] {
  const raw = (max - min || 1) / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v < max + step; v += step) out.push(v);
  return out;
}

const step = (pts: [number, number][]) => pts.map(([x, y], i) => (i ? `H${x.toFixed(1)}V${y.toFixed(1)}` : `M${x.toFixed(1)},${y.toFixed(1)}`)).join('');

export function Chart({ plan, whatIf, floor }: { plan: Forecast; whatIf: Forecast | null; floor: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setW(Math.max(280, e!.contentRect.width)));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);

  const cur = plan.currency;
  const main = whatIf ?? plan;
  const n = plan.days.length;
  const series = [
    { key: 'confirmed', name: 'Confirmed money only', color: 'var(--series-2)', vals: main.days.map((d) => d.confirmed) },
    ...(whatIf ? [{ key: 'plan', name: 'Your plan', color: 'var(--muted-line)', vals: plan.days.map((d) => d.balance) }] : []),
    { key: 'main', name: whatIf ? 'What-if' : 'Your plan', color: whatIf ? 'var(--series-3)' : 'var(--series-1)', vals: main.days.map((d) => d.balance) },
  ];
  const all = [...series.flatMap((s) => s.vals), floor, main.lowest.balance];
  const ys = ticks(Math.min(0, ...all), Math.max(...all));
  const [y0, y1] = [ys[0]!, ys.at(-1)!];
  const x = (i: number) => PAD.left + (i / (n - 1)) * (w - PAD.left - PAD.right);
  const y = (v: number) => PAD.top + (1 - (v - y0) / (y1 - y0)) * (H - PAD.top - PAD.bottom);
  const compact = new Intl.NumberFormat(undefined, { notation: Math.max(Math.abs(y0), y1) >= 1e6 ? 'compact' : 'standard', maximumFractionDigits: 1 });
  const low = main.days.findIndex((d) => d.day === main.lowest.day);
  const every = w < 520 ? 21 : 14;
  const lowX = x(low);
  const lowY = y(main.lowest.balance);
  const anchor = lowX > w - 150 ? 'end' : lowX < PAD.left + 80 ? 'start' : 'middle';
  const below = lowY < H - PAD.bottom - 26;

  const move = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    setHover(Math.min(n - 1, Math.max(0, Math.round(((clientX - r.left - PAD.left) / (w - PAD.left - PAD.right)) * (n - 1)))));
  };
  const day = hover === null ? null : main.days[hover]!;
  const dayLines = day ? main.lines.filter((l) => l.day === day.day) : [];

  return (
    <figure className="chart">
      <div className="legend">
        {series.toReversed().map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.name}</span>)}
      </div>
      <div ref={box} className="plot" tabIndex={0} role="group"
        aria-label={`Bank balance for the next 90 days. Lowest point ${money(main.lowest.balance, cur)} on ${date(main.lowest.day)}. Use the arrow keys to read each day.`}
        onPointerMove={(e) => move(e.clientX)} onPointerDown={(e) => move(e.clientX)} onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
        onKeyDown={(e) => {
          const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
          if (d) { e.preventDefault(); setHover((h) => Math.min(n - 1, Math.max(0, (h ?? (d > 0 ? -1 : n)) + d))); }
        }}>
        <svg width={w} height={H} aria-hidden="true">
          {ys.map((v) => (
            <g key={v}>
              <line x1={PAD.left} x2={w - PAD.right} y1={y(v)} y2={y(v)} className={v === 0 ? 'axis' : 'grid'} />
              <text x={PAD.left - 8} y={y(v) + 4} textAnchor="end">{compact.format(v / 100)}</text>
            </g>
          ))}
          {plan.days.map((d, i) => (i % every === 0 && x(i) < w - 30 ? <text key={d.day} x={x(i)} y={H - 8} textAnchor={i ? 'middle' : 'start'}>{i ? date(d.day) : 'Today'}</text> : null))}
          {floor !== 0 && <>
            <line x1={PAD.left} x2={w - PAD.right} y1={y(floor)} y2={y(floor)} className="floor" />
            <text x={w - PAD.right} y={y(floor) - 6} textAnchor="end">Your limit {money(floor, cur)}</text>
          </>}
          {series.map((s) => <path key={s.key} d={step(s.vals.map((v, i) => [x(i), y(v)]))} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />)}
          {day && <line x1={x(hover!)} x2={x(hover!)} y1={PAD.top} y2={H - PAD.bottom} className="cross" />}
          <circle cx={lowX} cy={lowY} r={5} fill={series.at(-1)!.color} className="dot" />
          <text x={lowX} y={below ? lowY + 24 : lowY - 12} textAnchor={anchor} className="low">Lowest {money(main.lowest.balance, cur)}, {date(main.lowest.day)}</text>
        </svg>
        {day && (
          <div className="tip" role="status" style={x(hover!) > w / 2 ? { right: w - x(hover!) + 12 } : { left: x(hover!) + 12 }}>
            <b>{date(day.day, true)}</b>
            {series.toReversed().map((s) => <div key={s.key}><i style={{ background: s.color }} />{s.name}<strong>{money(s.vals[hover!]!, cur)}</strong></div>)}
            {dayLines.length > 0 && <hr />}
            {dayLines.slice(0, 5).map((l, i) => <div key={i} className="ev">{l.label}<strong>{money(l.amount, cur)}</strong></div>)}
            {dayLines.length > 5 && <div className="ev">and {dayLines.length - 5} more</div>}
          </div>
        )}
      </div>
    </figure>
  );
}
