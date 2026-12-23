import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, showPhone, type Firm, type ImportResult, type User } from './api';
import { Consent, Dialog, Problem } from './ui';

const STATUS = [['', 'All firms'], ['agreed', 'Agreed'], ['no-consent', 'Not asked'], ['opted-out', 'Opted out'], ['no-number', 'No number']] as const;
interface Page { total: number; page: number; pages: number; firms: Firm[] }

export default function Firms({ user }: { user: User }) {
  const admin = user.role !== 'SALES';
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Firm | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const result = await api<Page>('GET', `/firms?page=${page}&status=${status}&q=${encodeURIComponent(q)}`);
      if (request === latest.current) { setData(result); setError(''); }
    } catch (e) { if (request === latest.current) setError((e as Error).message); }
  }, [page, status, q]);
  useEffect(() => { const timer = setTimeout(load, 200); return () => clearTimeout(timer); }, [load]);

  const agreed = (firm: Firm) => !!firm.contact?.consentAt && !firm.contact.optedOutAt;
  const changeOffers = async (firm: Firm) => {
    const stop = agreed(firm);
    const source = stop ? null : prompt(`How did ${firm.name} agree to receive offers? For example: by phone on 23 December`)?.trim();
    if (stop ? !confirm(`Stop all offers to ${firm.name}?`) : !source) return;
    try { await api('POST', `/contacts/${firm.contact!.id}/${stop ? 'opt-out' : 'consent'}`, stop ? undefined : { source }); await load(); }
    catch (e) { setError((e as Error).message); }
  };

  return (
    <div className="page">
      <header className="page-head"><h1>Firms</h1>
        {admin && <><button onClick={() => setEditing('new')}>Add firm</button><button className="primary" onClick={() => setImporting(true)}>Import from Excel</button></>}</header>
      <div className="tools row">
        <input type="search" aria-label="Search firms" placeholder="Search name, city, GST or number" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <select aria-label="Filter by consent" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          {STATUS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        {data && <span className="muted">{data.total} {data.total === 1 ? 'firm' : 'firms'}</span>}
      </div>
      <Problem text={error} />
      {data && (data.firms.length === 0
        ? <p className="empty">{q || status ? 'No firms match.' : admin ? 'No firms yet. In CallFlow, open the sales dashboard, export to Excel, then import that file here.' : 'No firms are assigned to you yet.'}</p>
        : <table>
          <thead><tr><th>Firm</th><th>City</th><th>WhatsApp</th><th>Salesperson</th><th>Offers</th>{admin && <th><span className="sr">Actions</span></th>}</tr></thead>
          <tbody>{data.firms.map((firm) => (
            <tr key={firm.id}>
              <td><strong>{firm.name}</strong><small>{[firm.contactName, firm.gstNo].filter(Boolean).join(' · ')}</small></td>
              <td data-label="City">{[firm.area, firm.city].filter(Boolean).join(', ') || '–'}</td>
              <td data-label="WhatsApp" className="number">{firm.contact ? showPhone(firm.contact.phone) : '–'}</td>
              <td data-label="Salesperson">{firm.owner?.name ?? <span className="muted">Not assigned</span>}</td>
              <td data-label="Offers" title={firm.contact?.consentSource ?? undefined}><Consent contact={firm.contact} /></td>
              {admin && <td>{firm.contact && <button className="quiet" onClick={() => changeOffers(firm)}
                aria-label={`${agreed(firm) ? 'Stop offers' : 'Record consent'} for ${firm.name}`}>{agreed(firm) ? 'Stop offers' : 'Record consent'}</button>} <button className="quiet" aria-label={`Edit ${firm.name}`} onClick={() => setEditing(firm)}>Edit</button></td>}
            </tr>))}</tbody>
        </table>)}
      {data && data.pages > 1 && <nav className="pager" aria-label="Pages">
        <button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {data.page} of {data.pages}</span>
        <button disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next</button></nav>}
      {editing && <FirmForm firm={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
      {importing && <Import onClose={() => { setImporting(false); void load(); }} />}
    </div>
  );
}

function FirmForm({ firm, onClose, onSaved }: { firm: Firm | null; onClose: () => void; onSaved: () => void }) {
  const [users, setUsers] = useState<User[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<User[]>('GET', '/users').then(setUsers).catch((e: Error) => setError(e.message)); }, []);
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try { await api(firm ? 'PUT' : 'POST', firm ? `/firms/${firm.id}` : '/firms', Object.fromEntries(new FormData(event.currentTarget))); onSaved(); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return (
    <Dialog title={firm ? 'Edit firm' : 'Add firm'} onClose={onClose}>
      {users || error ? <form onSubmit={save} className="fields">
        <label className="wide">Firm name<input name="name" required maxLength={255} defaultValue={firm?.name} /></label>
        <label>WhatsApp number<input name="phone" type="tel" defaultValue={firm?.contact ? '+' + firm.contact.phone : ''} /></label>
        <label>Contact person<input name="contactName" maxLength={100} defaultValue={firm?.contactName ?? ''} /></label>
        <label>City<input name="city" maxLength={100} defaultValue={firm?.city ?? ''} /></label>
        <label>Area<input name="area" maxLength={100} defaultValue={firm?.area ?? ''} /></label>
        <label>GST number<input name="gstNo" maxLength={20} defaultValue={firm?.gstNo ?? ''} /></label>
        <label>Salesperson<select name="ownerId" defaultValue={firm?.owner?.id ?? ''}><option value="">Not assigned</option>
          {users?.filter((u) => u.active || u.id === firm?.owner?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <Problem text={error} />
        <button className="primary" disabled={busy || !users}>Save firm</button>
      </form> : <p className="empty">Loading</p>}
    </Dialog>
  );
}

function Import({ onClose }: { onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [done, setDone] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (chosen: File, commit: boolean) => {
    setBusy(true); setError('');
    try { setPreview(await api<ImportResult>('POST', `/firms/import?commit=${commit}&agreed=${agreed}`, chosen)); setDone(commit); }
    catch (e) { setError((e as Error).message); if (!commit) setPreview(null); }
    setBusy(false);
  };
  return (
    <Dialog title="Import firms" onClose={onClose}>
      {!done && <label className="file">Excel file exported from CallFlow (.xlsx)
        <input type="file" accept=".xlsx" disabled={busy} onChange={(e) => { const chosen = e.target.files?.[0] ?? null; setFile(chosen); setPreview(null); if (chosen) void run(chosen, false); }} /></label>}
      <Problem text={error} />
      {busy && <p className="muted">Working on it</p>}
      {preview && <>
        <p className="summary" role="status">{done ? 'Import finished: ' : 'This file has '}<b>{preview.created}</b> new, <b>{preview.updated}</b> already here{done ? ' and updated' : ''}, <b>{preview.skipped}</b> skipped.</p>
        {preview.withoutOwner > 0 && <p className="muted">Firms with no salesperson here: {preview.withoutOwner}. To match them automatically, first add team members with the same usernames as in CallFlow.</p>}
        {preview.optedOut > 0 && <p className="muted">Numbers that opted out and stay opted out: {preview.optedOut}.</p>}
        {preview.notes.length > 0 && <details open={preview.notes.length < 6}><summary>Rows that need a look: {preview.notes.length}</summary>
          <ul>{preview.notes.slice(0, 200).map((n) => <li key={n.row + n.note}>Row {n.row}{n.firm && `, ${n.firm}`}: {n.note}</li>)}</ul></details>}
        {!done && <>
          <label className="check"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> These firms have agreed to receive offers on WhatsApp</label>
          <button className="primary" disabled={busy || !file || preview.created + preview.updated === 0} onClick={() => run(file!, true)}>Import {preview.created + preview.updated} firms</button></>}
        {done && <button className="primary" onClick={onClose}>Done</button>}
      </>}
    </Dialog>
  );
}
