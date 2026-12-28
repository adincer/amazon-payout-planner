import { StrictMode, useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiError, date, money, type Entry, type Forecast, type Plan, type Scenario } from './api.ts';
import { Chart } from './Chart.tsx';
import { Dialog, EntryForm, ImportForm, SettingsForm, useSave, type Draft } from './forms.tsx';
import { BankDays, PayoutChart, PayoutTable, Releases } from './Payouts.tsx';
import './style.css';

type Open = { kind: 'entry'; entry?: Entry } | { kind: 'settings' } | { kind: 'import' } | { kind: 'what-if' } | null;
const EMPTY: Scenario = { entries: [], delays: {}, salesChange: null };
const REPEAT = { once: 'Once', weekly: 'Every week', monthly: 'Every month', quarterly: 'Every 3 months', yearly: 'Every year' };

function Login({ done }: { done: () => void }) {
  const [password, setPassword] = useState('');
  const { error, busy, run } = useSave();
  return (
    <main className="login">
      <form className="card" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', '/api/login', { password }); done(); }); }}>
        <h1>Payout Planner</h1>
        <label>Password<input required autoFocus type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>Sign in</button>
      </form>
    </main>
  );
}

function Timeline({ f }: { f: Forecast }) {
  const [all, setAll] = useState(false);
  let balance = f.opening;
  const rows = f.lines.map((l) => ({ l, balance: (balance += l.amount) }));
  const shown = all ? rows : rows.slice(0, 12);
  return (
    <section className="card">
      <h2>What happens when</h2>
      {rows.length === 0 ? <p className="hint">Nothing is planned yet. Add a cost, or connect Amazon.</p> : (
        <div className="scroll"><table>
          <thead><tr><th>Date</th><th>What</th><th className="num">Amount</th><th className="num">Balance after</th></tr></thead>
          <tbody>{shown.map(({ l, balance: b }, i) => (
            <tr key={i} className={l.whatIf ? 'whatif' : ''}>
              <td>{date(l.day, true)}</td>
              <td>{l.label}{l.whatIf && <span className="tag">What-if</span>}
                {l.kind === 'payout' && <small>{l.note}{l.estimated > 0 && `. ${l.estimated >= l.amount ? 'All' : money(l.estimated, f.currency)} from expected sales`}</small>}</td>
              <td className="num">{l.amount > 0 ? '+' : ''}{money(l.amount, f.currency)}</td>
              <td className="num">{money(b, f.currency)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {rows.length > 12 && <button className="link" onClick={() => setAll(!all)}>{all ? 'Show less' : `Show all ${rows.length}`}</button>}
    </section>
  );
}

function WhatIf({ plan, cur, scenario, result, set, add, keep, error }: {
  plan: Plan; cur: string; scenario: Scenario; result: Forecast | null; set: (s: Scenario) => void; add: () => void; keep: (e: Entry) => void; error: string;
}) {
  const base = plan.forecasts.find((f) => f.currency === cur)!;
  const upcoming = new Set(base.lines.map((l) => l.entryId));
  const mine = plan.entries.filter((e) => e.currency === cur && upcoming.has(e.id));
  const sales = scenario.salesChange ?? plan.settings[cur]!.salesChange;
  const diff = result ? result.lowest.balance - base.lowest.balance : 0;
  const delayed = Object.keys(scenario.delays).filter((id) => mine.some((e) => e.id === id));
  return (
    <section className="card whatif-card">
      <h2>What if…</h2>
      <p className="hint">Try a change. Nothing is saved until you keep it.</p>
      <button onClick={add}>Add a purchase or income</button>
      {scenario.entries.filter((e) => e.currency === cur).map((e) => (
        <div className="item" key={e.id}><span>{e.name}<small>{money(e.direction === 'out' ? -e.amount : e.amount, cur)} on {date(e.date)}</small></span>
          <button className="link" onClick={() => keep(e)}>Keep</button>
          <button className="link" onClick={() => set({ ...scenario, entries: scenario.entries.filter((x) => x !== e) })}>Remove</button></div>
      ))}
      {plan.settings[cur]!.includeSales && (
        <label>Expected sales <output>{sales > 0 ? '+' : ''}{sales}%</output>
          <input type="range" min={-100} max={100} step={5} value={sales} onChange={(e) => set({ ...scenario, salesChange: Number(e.target.value) })} /></label>
      )}
      {mine.length > 0 && (
        <label>Delay the next payment of
          <select value="" onChange={(e) => { if (e.target.value) set({ ...scenario, delays: { ...scenario.delays, [e.target.value]: 14 } }); }}>
            <option value="">Choose…</option>
            {mine.filter((e) => !(e.id in scenario.delays)).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select></label>
      )}
      {delayed.map((id) => {
        const name = mine.find((e) => e.id === id)!.name;
        const drop = () => { const { [id]: _, ...rest } = scenario.delays; set({ ...scenario, delays: rest }); };
        return <div className="item" key={id}><span>{name}</span>
          <label className="inline"><input type="number" aria-label={`Days to delay ${name}`} min={0} max={365} value={scenario.delays[id]} onChange={(e) => set({ ...scenario, delays: { ...scenario.delays, [id]: Math.min(365, Math.max(0, Math.round(Number(e.target.value)))) } })} /> days</label>
          <button className="link" onClick={drop}>Remove</button></div>;
      })}
      {error && <p className="error" role="alert">{error}</p>}
      {result && (
        <div className="result" role="status">
          <span>Lowest point</span><b>{money(result.lowest.balance, cur)}</b>
          <small>on {date(result.lowest.day)}{diff ? `, ${money(Math.abs(diff), cur)} ${diff > 0 ? 'higher' : 'lower'} than your plan` : ', the same as your plan'}</small>
          <button className="link" onClick={() => set(EMPTY)}>Clear what-if</button>
        </div>
      )}
    </section>
  );
}

function App() {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [session, setSession] = useState<{ signedIn: boolean; needsPassword: boolean } | null>(null);
  const [cur, setCur] = useState('');
  const [open, setOpen] = useState<Open>(null);
  const [scenario, setScenario] = useState<Scenario>(EMPTY);
  const [result, setResult] = useState<Plan | null>(null);
  const [whatIfError, setWhatIfError] = useState('');
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);

  const load = useCallback(async () => {
    try {
      const s = await api<{ signedIn: boolean; needsPassword: boolean }>('GET', '/api/session');
      setSession(s);
      if (s.signedIn) setPlan(await api<Plan>('GET', '/api/plan'));
      setError('');
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const active = scenario.entries.length > 0 || Object.keys(scenario.delays).length > 0 || scenario.salesChange !== null;
  useEffect(() => {
    if (!active || !plan) { setResult(null); setWhatIfError(''); return; }
    let stale = false;
    const t = setTimeout(async () => {
      try { const r = await api<Plan>('POST', '/api/what-if', scenario); if (!stale) { setResult(r); setWhatIfError(''); } }
      catch (e) { if (stale) return; if ((e as ApiError).status === 401) void load(); setWhatIfError((e as Error).message); }
    }, 150);
    return () => { stale = true; clearTimeout(t); };
  }, [scenario, plan, active, load]);

  const currency = plan?.currencies.includes(cur) ? cur : (plan?.currencies.includes('USD') ? 'USD' : plan?.currencies[0]) ?? '';
  const f = useMemo(() => plan?.forecasts.find((x) => x.currency === currency), [plan, currency]);
  const w = active ? result?.whatIf?.find((x) => x.currency === currency) ?? null : null;

  if (session && !session.signedIn) return <Login done={load} />;
  if (!plan) return <main className="login">{error ? <div className="card"><p className="error" role="alert">{error}</p><button onClick={load}>Try again</button></div> : <p>Loading…</p>}</main>;

  const saved = async () => { setOpen(null); await load(); };
  const sync = async () => {
    setSyncing(true);
    try { await api('POST', '/api/sync', {}); await load(); } catch (e) { await load(); setError((e as Error).message); } finally { setSyncing(false); }
  };
  const blank: Draft = { name: '', direction: 'out', amount: 0, currency: currency || 'USD', date: plan.today, repeat: 'once', until: null };
  const settings = plan.settings[currency];
  const accounts = plan.accounts.filter((a) => a.currency === currency);
  const entries = plan.entries.filter((e) => e.currency === currency);
  const payoutsOnly = !settings?.bankDate;
  const first = f?.lines.find((l) => l.kind === 'payout');
  const costs = (
    <section className="card">
              <h2>Your costs and other income</h2>
              <div className="bar"><button className="primary" onClick={() => setOpen({ kind: 'entry' })}>Add</button><button onClick={() => setOpen({ kind: 'import' })}>Import CSV</button></div>
              {entries.length === 0 ? <p className="hint">Add supplier payments, ad bills, taxes and salaries to see your real balance.</p> : (
                <div className="scroll"><table>
                  <thead><tr><th>Name</th><th>When</th><th className="num">Amount</th></tr></thead>
                  <tbody>{entries.map((e) => <tr key={e.id}><td><button className="link" onClick={() => setOpen({ kind: 'entry', entry: e })}>{e.name}</button></td><td>{REPEAT[e.repeat]}<small>{e.repeat === 'once' ? '' : 'from '}{date(e.date)}</small></td><td className="num">{money(e.direction === 'out' ? -e.amount : e.amount, currency)}</td></tr>)}</tbody>
                </table></div>)}
            </section>
  );
  const next = <div className="tile"><span>Next Amazon payout</span><b>{first ? money(first.amount, currency) : 'None expected'}</b><small>{first ? `in your bank around ${date(first.day)}` : 'in the next 90 days'}</small></div>;
  const total = (k: 'available' | 'deferred' | 'reserve') => accounts.reduce((s, a) => s + (a[k] ?? 0), 0);

  return (
    <>
      <header>
        <h1>Payout Planner</h1>
        {plan.currencies.length > 1 && <nav className="seg" aria-label="Currency">{plan.currencies.map((c) => <button key={c} aria-pressed={c === currency} onClick={() => setCur(c)}>{c}</button>)}</nav>}
        <span className="grow" />
        {plan.demo ? <span className="hint">Demo store with invented data</span> : <>
          <span className="hint">{plan.syncedAt ? `Synced ${new Date(plan.syncedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'Not synced yet'}</span>
          <button onClick={sync} disabled={syncing}>{syncing ? 'Syncing…' : 'Sync'}</button></>}
        {session?.needsPassword && <button onClick={async () => { await api('POST', '/api/logout', {}); setPlan(null); await load(); }}>Sign out</button>}
      </header>
      <main>
        {error && <p className="error" role="alert">{error}</p>}
        {plan.alerts.length > 0 && <div className="alerts">{plan.alerts.map((a) => <div key={a.key} className={`alert ${a.level}`}><b>{a.level === 'critical' ? '⛔' : '⚠️'} {a.title}</b><span>{a.detail}</span></div>)}</div>}
        {!f || !settings ? (
          <section className="card"><h2>Start your plan</h2><p>{plan.syncedAt ? 'Amazon returned no balances for this account.' : 'The first Amazon sync can take a few minutes. You can add your costs now.'}</p><button className="primary" onClick={() => setOpen({ kind: 'entry' })}>Add a cost</button></section>
        ) : (
          <>
            {payoutsOnly ? <>
              <div className="tiles">
                {next}
                <div className="tile"><span>Available now</span><b>{money(total('available'), currency)}</b><small>ready for payout</small></div>
                <div className="tile"><span>Deferred</span><b>{money(total('deferred'), currency)}</b><small>waiting for release</small></div>
                <div className="tile"><span>Reserve</span><b>{money(total('reserve'), currency)}</b><small>kept back by Amazon</small></div>
              </div>
              <section className="card"><h2>Payouts reaching your bank, next 90 days</h2><PayoutChart f={f} /></section>
              <PayoutTable key={currency} f={f} accounts={accounts} />
              <section className="card">
                <h2>See your whole cash flow</h2>
                <p>Enter your bank balance to turn this into a 90-day balance forecast. You can then add costs and try changes before you make them.</p>
                <div className="bar"><button className="primary" onClick={() => setOpen({ kind: 'settings' })}>Enter bank balance</button><button onClick={() => setOpen({ kind: 'entry' })}>Add a cost</button><button onClick={() => setOpen({ kind: 'import' })}>Import CSV</button></div>
                {entries.length > 0 && <p className="hint">{entries.length} {entries.length === 1 ? 'item is' : 'items are'} saved and will count once you enter a balance.</p>}
              </section>
              {entries.length > 0 && costs}
            </> : <>
            <div className="tiles">
              <button className="tile" onClick={() => setOpen({ kind: 'settings' })}><span>Bank balance today</span><b>{money(f.opening, currency)}</b><small className="action">Update balance and limit</small></button>
              <div className="tile"><span>Lowest in 90 days</span><b>{money(f.lowest.balance, currency)}</b><small>on {date(f.lowest.day)}{f.belowFloor ? ', below your limit' : ''}</small></div>
              {next}
              <div className="tile"><span>Held by Amazon</span><b>{money(total('available') + total('deferred') + total('reserve'), currency)}</b><small>{money(total('deferred'), currency)} waiting for release</small></div>
            </div>
            <div className="split">
              <section className="card"><h2>Bank balance, next 90 days</h2><Chart plan={f} whatIf={w} floor={settings.floor} /><p className="hint">“Confirmed money only” leaves out payouts from sales you have not made yet.</p></section>
              <WhatIf plan={plan} cur={currency} scenario={scenario} result={w} set={setScenario} error={whatIfError} add={() => setOpen({ kind: 'what-if' })}
                keep={async (e) => { try { const { id: _, ...d } = e; await api('POST', '/api/entries', d); setScenario((s) => ({ ...s, entries: s.entries.filter((x) => x !== e) })); await load(); } catch (x) { setWhatIfError((x as Error).message); } }} />
            </div>
            <div className="split even">
              <Timeline key={currency} f={w ?? f} />
              {costs}
            </div>
            </>}
            <Releases accounts={accounts} currency={currency} />
            {accounts.length > 0 && (
              <section className="card">
                <h2>Your Amazon accounts</h2>
                <div className="scroll wide"><table>
                  <thead><tr><th>Store</th><th className="num">Available</th><th className="num">Waiting for release</th><th className="num">Reserve</th><th className="num">Sales per day</th><th>Payouts</th><th>Time to reach your bank</th></tr></thead>
                  <tbody>{accounts.map((a) => <tr key={a.id}>
                    <td>{a.marketplace}<small>{a.accountType}</small></td><td className="num">{a.available === null ? '–' : money(a.available, currency)}</td><td className="num">{money(a.deferred, currency)}</td><td className="num">{money(a.reserve, currency)}</td><td className="num">{money(a.salesPerDay, currency)}</td>
                    <td>{a.expected?.state === 'DISABLED' ? 'Payouts are disabled' : `Every ${a.cycle} days`}<small>{a.holdDays ? `Sales are held for about ${a.holdDays} days` : 'Sales are not held'}{a.undated ? `. ${money(a.undated, currency)} has no release date and is left out` : ''}</small></td>
                    <td><BankDays a={a} reload={load} /></td>
                  </tr>)}</tbody>
                </table></div>
                <p className="hint">Sales per day is after Amazon’s fees and refunds, averaged over four weeks. The reserve is never counted as money you will receive. Weekends are skipped in the time to your bank.</p>
              </section>
            )}
          </>
        )}
      </main>
      {open?.kind === 'settings' && settings && <Dialog title="Balance and limit" onClose={() => setOpen(null)}><SettingsForm currency={currency} start={settings} today={plan.today} onClose={() => setOpen(null)} onSave={async (s) => { await api('PUT', `/api/settings/${currency}`, s); await saved(); }} /></Dialog>}
      {open?.kind === 'import' && <Dialog title="Import costs" onClose={() => setOpen(null)}><ImportForm onClose={() => setOpen(null)} onSave={async (csv) => { await api('POST', '/api/entries/import', { csv }); await saved(); }} /></Dialog>}
      {open?.kind === 'entry' && (
        <Dialog title={open.entry ? 'Edit item' : 'Add a cost or income'} onClose={() => setOpen(null)}>
          <EntryForm start={open.entry ?? blank} submit="Save" onClose={() => setOpen(null)}
            onSave={async (d) => { await (open.entry ? api('PUT', `/api/entries/${open.entry.id}`, d) : api('POST', '/api/entries', d)); setCur(d.currency); await saved(); }}
            extra={open.entry && <button type="button" className="danger" onClick={async () => { try { await api('DELETE', `/api/entries/${open.entry!.id}`); } catch (e) { setError((e as Error).message); } await saved(); }}>Delete</button>} />
        </Dialog>)}
      {open?.kind === 'what-if' && (
        <Dialog title="Try a purchase or income" onClose={() => setOpen(null)}>
          <EntryForm start={blank} submit="Try it" onClose={() => setOpen(null)} onSave={async (d) => { setScenario({ ...scenario, entries: [...scenario.entries, { ...d, id: crypto.randomUUID?.() ?? String(Math.random()) }] }); setOpen(null); }} />
        </Dialog>)}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
