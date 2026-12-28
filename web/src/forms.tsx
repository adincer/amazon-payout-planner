import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ApiError, toCents, type CurrencySettings, type Entry, type Repeat } from './api.ts';

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => { ref.current!.showModal(); }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose} onPointerDown={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="dialog"><h2 id={id}>{title}</h2>{children}</div>
    </dialog>
  );
}

/** Runs a save, shows why it failed, and blocks double clicks. */
export function useSave() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof ApiError || e instanceof Error ? e.message : 'That did not work.'); } finally { setBusy(false); }
  };
  return { error, setError, busy, run };
}

export type Draft = Omit<Entry, 'id'>;

export function EntryForm({ start, submit, onSave, onClose, extra }: { start: Draft; submit: string; onSave: (d: Draft) => Promise<unknown>; onClose: () => void; extra?: ReactNode }) {
  const [d, setD] = useState(start);
  const [amount, setAmount] = useState(start.amount ? String(start.amount / 100) : '');
  const { error, setError, busy, run } = useSave();
  const set = (p: Partial<Draft>) => setD({ ...d, ...p });
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      const c = toCents(amount);
      if (!c || c < 0) return setError('Write the amount like 1234.50.');
      void run(() => onSave({ ...d, amount: c, until: d.repeat === 'once' ? null : d.until }));
    }}>
      <div className="seg" role="radiogroup" aria-label="Direction">
        {(['out', 'in'] as const).map((v) => <label key={v}><input type="radio" name="dir" checked={d.direction === v} onChange={() => set({ direction: v })} /><span>{v === 'out' ? 'Money out' : 'Money in'}</span></label>)}
      </div>
      <label>Name<input required autoFocus maxLength={120} value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="Supplier deposit" /></label>
      <div className="row">
        <label>Amount<input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></label>
        <label>Currency<input required pattern="[A-Za-z]{3}" title="A three-letter code such as USD" maxLength={3} value={d.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} /></label>
      </div>
      <div className="row">
        <label>{d.repeat === 'once' ? 'Date' : 'First date'}<input required type="date" value={d.date} onChange={(e) => set({ date: e.target.value })} /></label>
        <label>Repeats<select value={d.repeat} onChange={(e) => set({ repeat: e.target.value as Repeat })}>
          <option value="once">Once</option><option value="weekly">Every week</option><option value="monthly">Every month</option><option value="quarterly">Every 3 months</option><option value="yearly">Every year</option>
        </select></label>
      </div>
      {d.repeat !== 'once' && <label>Ends (optional)<input type="date" min={d.date} value={d.until ?? ''} onChange={(e) => set({ until: e.target.value || null })} /></label>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">{extra}<span /><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{submit}</button></div>
    </form>
  );
}

export function SettingsForm({ currency, start, today, onSave, onClose }: { currency: string; start: CurrencySettings; today: string; onSave: (s: CurrencySettings) => Promise<unknown>; onClose: () => void }) {
  const [balance, setBalance] = useState(start.bankDate ? String(start.bankBalance / 100) : '');
  const [day, setDay] = useState(start.bankDate ?? today);
  const [floor, setFloor] = useState(String(start.floor / 100));
  const [sales, setSales] = useState(start.includeSales);
  const [change, setChange] = useState(String(start.salesChange));
  const { error, setError, busy, run } = useSave();
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      const b = toCents(balance);
      const f = toCents(floor || '0');
      if (b === null || f === null) return setError('Write amounts like 1234.50.');
      void run(() => onSave({ bankBalance: b, bankDate: day, floor: f, includeSales: sales, salesChange: Math.round(Number(change) || 0) }));
    }}>
      <div className="row">
        <label>Bank balance ({currency})<input required autoFocus inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="0.00" /></label>
        <label>At the end of<input required type="date" max={today} value={day} onChange={(e) => setDay(e.target.value)} /></label>
      </div>
      <p className="hint">Payments up to and including this day should already be in the balance.</p>
      <label>Warn me when it goes below<input inputMode="decimal" value={floor} onChange={(e) => setFloor(e.target.value)} /></label>
      <label className="check"><input type="checkbox" checked={sales} onChange={(e) => setSales(e.target.checked)} />Include expected sales, based on the last four weeks</label>
      {sales && <label>Change expected sales by (%)<input type="number" min={-100} max={500} step={1} value={change} onChange={(e) => setChange(e.target.value)} /></label>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions"><span /><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save</button></div>
    </form>
  );
}

export function ImportForm({ onSave, onClose }: { onSave: (csv: string) => Promise<unknown>; onClose: () => void }) {
  const [csv, setCsv] = useState('');
  const { error, busy, run } = useSave();
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(() => onSave(csv)); }}>
      <p>The first line must name the columns. <b>name</b>, <b>amount</b>, <b>currency</b> and <b>date</b> are needed; <b>repeat</b>, <b>until</b> and <b>direction</b> are optional.</p>
      <pre>{'name,amount,currency,date,repeat\nRent,900.00,USD,2027-02-01,monthly'}</pre>
      <label>CSV file<input required type="file" accept=".csv,text/csv" onChange={async (e) => setCsv((await e.target.files?.[0]?.text()) ?? '')} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions"><span /><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !csv}>Import</button></div>
    </form>
  );
}
