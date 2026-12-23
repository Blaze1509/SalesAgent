import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, FAILED, showDay, showPhone, showTime } from './api';
import { Dialog, Problem } from './ui';

interface Template {
  name: string; language: string; status: string; header: 'IMAGE' | { text: string } | null; body: string; footer: string; buttons: string[];
  blanks: { key: string; label: string; example: string }[]; unsupported?: string;
}
interface Offer {
  id: number; title: string; templateName: string; language: string; template: Template; values: Record<string, string>; imageType: string | null;
  status: 'DRAFT' | 'SENDING' | 'PAUSED' | 'DONE'; pauseReason: string | null; createdAt: string; startedAt: string | null; createdBy: { name: string } | null;
  pending: number; sent: number; skipped: number;
}
interface Audience { contacts: { id: number; firms: { name: string; city: string | null; owner: { name: string } | null }[] }[]; dailyLimit: number; left: number; from: number; to: number }
interface Results { statuses: Record<string, number>; errors: { code: number | null; count: number }[]; replied: number; stopped: number }

const STATUS = { DRAFT: ['none', 'Draft'], SENDING: ['wait', 'Sending'], PAUSED: ['stop', 'Paused'], DONE: ['ok', 'Finished'] } as const;
/** Marketing message in India, with 18% GST. Meta can change it, so the page says "about". */
const RUPEES = 0.8631 * 1.18;
const people = (n: number) => `${n} ${n === 1 ? 'client' : 'clients'}`;
const hour = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;
const idOf = (t: { name: string; language: string }) => `${t.name}|${t.language}`;

export default function Offers() {
  const [offers, setOffers] = useState<Offer[] | null>(null);
  const [templates, setTemplates] = useState<{ connected: boolean; templates: Template[] } | null>(null);
  const [open, setOpen] = useState<number | 'new' | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setOffers(await api<Offer[]>('GET', '/offers')); setError(''); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); api<NonNullable<typeof templates>>('GET', '/offers/templates').then(setTemplates).catch((e: Error) => setError(e.message)); }, [load]);
  const sending = offers?.some((o) => o.status === 'SENDING');
  useEffect(() => {
    if (!sending) return;
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 10_000);
    return () => clearInterval(timer);
  }, [sending, load]);

  const current = offers?.find((o) => o.id === open);
  if (templates && (open === 'new' || current?.status === 'DRAFT')) {
    return <Editor key={open} offer={current ?? null} connected={templates.connected} templates={templates.templates}
      onSaved={async (id) => { await load(); setOpen(id); }} onClose={() => { setOpen(null); void load(); }} />;
  }
  if (current) return <Sent offer={current} onBack={() => setOpen(null)} onChanged={load} />;
  return (
    <div className="page narrow">
      <header className="page-head"><h1>Offers</h1><button className="primary" disabled={!templates} onClick={() => setOpen('new')}>New offer</button></header>
      {templates && !templates.connected && <p className="note">WhatsApp is not connected yet. You can write and preview offers now, and send them once it is connected and Meta has approved the templates.</p>}
      <Problem text={error} />
      {offers?.length === 0 && <p className="empty">No offers yet. Create one, check the preview, then choose who gets it.</p>}
      <ul className="lines">{offers?.map((o) => (
        <li key={o.id}><button className="offer-row" onClick={() => setOpen(o.id)}>
          <span><strong>{o.title}</strong><small>{o.status === 'DRAFT' ? `Created ${showDay(o.createdAt).toLowerCase()}` : `${o.sent} of ${people(o.pending + o.sent + o.skipped)} done`}{o.createdBy && ` · ${o.createdBy.name}`}</small></span>
          <span className={`state ${STATUS[o.status][0]}`}>{STATUS[o.status][1]}</span></button></li>))}</ul>
    </div>
  );
}

/** Shows WhatsApp's *bold* and _italic_ marks the way the client will see them. */
const styled = (text: string): ReactNode[] => text.split(/(\*[^*\n]+\*|(?<!\w)_[^_\n]+_(?!\w))/).map((part, i) =>
  /^\*.+\*$/.test(part) ? <strong key={i}>{part.slice(1, -1)}</strong> : /^_.+_$/.test(part) ? <em key={i}>{part.slice(1, -1)}</em> : part);

function Preview({ template, values, image }: { template: Template; values: Record<string, string>; image: string | null }) {
  const filled = template.body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_all, key: string) => {
    const value = (values[key] ?? '').replaceAll('{contact}', 'Rajesh').replaceAll('{firm}', 'Alpha Computers').trim();
    return value || `[${template.blanks.find((b) => b.key === key)?.label ?? key}]`;
  });
  return (
    <div className="phone" aria-label="Preview">
      <div className="bubble">
        {template.header === 'IMAGE' && (image ? <img src={image} alt="Offer photo" /> : <div className="no-photo">Photo</div>)}
        {template.header && template.header !== 'IMAGE' && <strong>{template.header.text}</strong>}
        <p>{styled(filled)}</p>
        {template.footer && <small>{template.footer}</small>}
      </div>
      {template.buttons.map((b) => <div className="bubble-button" key={b}>{b}</div>)}
      <small className={filled.length > 1024 ? 'bad' : ''}>{filled.length} of 1,024 characters. Names are examples.</small>
    </div>
  );
}

/** Makes the photo small enough for WhatsApp and turns any format the browser can open into JPG. */
async function shrink(file: File): Promise<{ blob: Blob; url: string }> {
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error("This photo can't be opened. Choose a JPG or PNG."); }
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.85));
  if (!blob) throw new Error("This photo can't be used. Try another one.");
  return { blob, url: canvas.toDataURL('image/jpeg', 0.85) };
}

function Editor({ offer, connected, templates, onSaved, onClose }: { offer: Offer | null; connected: boolean; templates: Template[]; onSaved: (id: number) => Promise<void>; onClose: () => void }) {
  const [title, setTitle] = useState(offer?.title ?? '');
  const usable = templates.filter((t) => !t.unsupported);
  const [chosen, setChosen] = useState(() => {
    const saved = offer && usable.find((t) => t.name === offer.templateName && t.language === offer.language);
    return saved ? idOf(saved) : usable[0] ? idOf(usable[0]) : '';
  });
  const template = usable.find((t) => idOf(t) === chosen);
  const [values, setValues] = useState<Record<string, string>>(offer?.values ?? { 1: '{contact}' });
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [changed, setChanged] = useState(!offer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const image = photo?.url ?? (offer?.imageType ? `/api/offers/${offer.id}/image?v=${offer.imageType}` : null);
  const set = (key: string, value: string) => { setValues((v) => ({ ...v, [key]: value })); setChanged(true); };

  const save = async () => {
    setBusy(true); setError('');
    try {
      const body = { title, template: template!.name, language: template!.language, values };
      const saved = await api<Offer>(offer ? 'PUT' : 'POST', offer ? `/offers/${offer.id}` : '/offers', body);
      try { if (photo && template!.header === 'IMAGE') await api('PUT', `/offers/${saved.id}/image`, photo.blob); }
      catch (e) { if (!offer) await onSaved(saved.id); throw e; }
      setChanged(false);
      await onSaved(saved.id);
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const remove = async () => {
    if (!offer || !confirm('Delete this draft?')) return;
    try { await api('DELETE', `/offers/${offer.id}`); onClose(); } catch (e) { setError((e as Error).message); }
  };
  const missing = !template ? 'Choose a template.' : template.blanks.find((b) => !values[b.key]?.trim()) ? `Fill in "${template.blanks.find((b) => !values[b.key]?.trim())!.label}".`
    : template.header === 'IMAGE' && !image ? 'Add a photo.' : '';

  return (
    <div className="page">
      <header className="page-head"><button className="quiet" onClick={() => { if (!changed || (!offer && !title) || confirm('Leave without saving?')) onClose(); }}>Back</button><h1>{offer ? offer.title : 'New offer'}</h1>
        {offer && <button className="quiet" onClick={remove}>Delete draft</button>}</header>
      <div className="editor">
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label>Offer name (only your team sees it)<input required maxLength={100} value={title} onChange={(e) => { setTitle(e.target.value); setChanged(true); }} /></label>
          <label>Template<select value={chosen} onChange={(e) => { setChosen(e.target.value); setChanged(true); }}>
            {usable.map((t) => <option key={idOf(t)} value={idOf(t)}>{t.name.replaceAll('_', ' ')} ({t.language}){t.status === 'APPROVED' ? '' : t.status === 'SAMPLE' ? ' · not sent to Meta yet' : ` · ${t.status.toLowerCase()}`}</option>)}</select></label>
          {template?.header === 'IMAGE' && <label className="file">{image ? 'Change photo' : 'Photo'}<input type="file" accept="image/*" onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try { setPhoto(await shrink(file)); setChanged(true); setError(''); } catch (x) { setError((x as Error).message); }
          }} /></label>}
          {template?.blanks.map((b) => (
            <div className="blank" key={b.key}>
              <label>{b.label}<input maxLength={500} placeholder={b.example && `For example: ${b.example}`} value={values[b.key] ?? ''} onChange={(e) => set(b.key, e.target.value)} /></label>
              {b.label === 'Name' && <span><button type="button" className="quiet" onClick={() => set(b.key, '{contact}')}>Contact person</button><button type="button" className="quiet" onClick={() => set(b.key, '{firm}')}>Firm name</button></span>}
              {/\{(contact|firm)\}/.test(values[b.key] ?? '') && <small>{'{contact}'} and {'{firm}'} are replaced with each client's own name.</small>}
            </div>))}
          <Problem text={error} />
          <button className="primary" disabled={busy || !template || (!changed && !!offer)}>{changed || !offer ? 'Save draft' : 'Saved'}</button>
        </form>
        {template && <Preview template={template} values={values} image={image} />}
      </div>
      {offer && template?.status === 'SAMPLE' && connected && <Approval offer={offer} ready={!changed && (template.header !== 'IMAGE' || !!image)} onDone={() => { onClose(); }} />}
      {offer && <Send offer={offer} blocked={changed ? 'Save the draft first.' : missing || (!connected ? 'WhatsApp is not connected yet.' : template!.status !== 'APPROVED' ? 'Meta has not approved this template yet.' : '')}
        warnStop={!!template && ![...template.buttons, template.footer].some((x) => /stop/i.test(x))} onStarted={() => onSaved(offer.id)} />}
    </div>
  );
}

/** Sends a built-in text to Meta, which decides whether it may be used. */
function Approval({ offer, ready, onDone }: { offer: Offer; ready: boolean; onDone: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => { setAsking(false); setBusy(true); try { await api('POST', `/offers/${offer.id}/submit-template`); onDone(); } catch (e) { setError((e as Error).message); setBusy(false); } };
  return (
    <section className="send"><h2>Meta's approval</h2>
      <p className="muted">Meta must approve this text once. After that you can use it again and again with new products and photos.{!ready && ' Save the draft, with a photo if there is one, first.'}</p>
      <Problem text={error} /><div className="send-actions"><button disabled={!ready || busy} onClick={() => setAsking(true)}>{busy ? 'Sending' : 'Send text to Meta'}</button></div>
      {asking && <Dialog title="Send this text to Meta?" onClose={() => setAsking(false)}>
        <p>Check the company name in the preview. It becomes part of the approved text, and changing it later needs a new approval.</p>
        <div className="send-actions"><button onClick={() => setAsking(false)}>Cancel</button><button className="primary" onClick={() => void submit()}>Send to Meta</button></div>
      </Dialog>}
    </section>
  );
}

function Send({ offer, blocked, warnStop, onStarted }: { offer: Offer; blocked: string; warnStop: boolean; onStarted: () => Promise<void> }) {
  const [audience, setAudience] = useState<Audience | null>(null);
  const [staff, setStaff] = useState<{ phone: string; label: string }[]>([]);
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('');
  const [owner, setOwner] = useState('');
  const [off, setOff] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    api<Audience>('GET', '/offers/audience').then(setAudience).catch((e: Error) => setError(e.message));
    api<typeof staff>('GET', '/offers/test-numbers').then(setStaff).catch(() => {});
  }, []);
  const [cities, owners] = useMemo(() => {
    const firms = audience?.contacts.flatMap((c) => c.firms) ?? [];
    const list = (values: (string | null | undefined)[]) => [...new Set(values.filter((v): v is string => !!v))].sort();
    return [list(firms.map((f) => f.city)), list(firms.map((f) => f.owner?.name))];
  }, [audience]);
  const shown = audience?.contacts.filter((c) => c.firms.some((f) => (!city || f.city === city) && (!owner || f.owner?.name === owner))) ?? [];
  const chosen = shown.filter((c) => !off.has(c.id));
  const toggle = (id: number) => setOff((old) => { const next = new Set(old); if (!next.delete(id)) next.add(id); return next; });
  const act = async (work: () => Promise<void>) => { setBusy(true); setError(''); setDone(''); try { await work(); } catch (e) { setError((e as Error).message); } setBusy(false); };
  const start = () => {
    setAsking(false);
    void act(async () => { await api('POST', `/offers/${offer.id}/start`, { contactIds: chosen.map((c) => c.id) }); await onStarted(); });
  };
  if (!audience) return <Problem text={error} />;
  const days = Math.ceil(Math.max(0, chosen.length - audience.left) / audience.dailyLimit) + (audience.left > 0 ? 1 : 0);
  return (
    <section className="send">
      <h2>Who gets it</h2>
      {audience.contacts.length === 0 ? <p className="muted">No firm has agreed to receive offers yet. Record consent on the Firms page first.</p> : <>
        <p className="muted">Only firms that agreed and have not opted out are listed. A shared number gets one message.</p>
        <div className="tools row">
          <select aria-label="City" value={city} onChange={(e) => setCity(e.target.value)}><option value="">All cities</option>{cities.map((c) => <option key={c}>{c}</option>)}</select>
          <select aria-label="Salesperson" value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">All salespeople</option>{owners.map((o) => <option key={o}>{o}</option>)}</select>
          <button className="quiet" onClick={() => setOff((old) => new Set([...old, ...shown.map((c) => c.id)]))}>Clear all</button>
          <button className="quiet" onClick={() => setOff((old) => new Set([...old].filter((id) => !shown.some((c) => c.id === id))))}>Select all</button>
        </div>
        <ul className="lines pick">{shown.map((c) => <li key={c.id}><label className="check"><input type="checkbox" checked={!off.has(c.id)} onChange={() => toggle(c.id)} />
          <span>{c.firms.map((f) => f.name).join(', ')}<small>{[c.firms[0]?.city, c.firms[0]?.owner?.name].filter(Boolean).join(' · ')}</small></span></label></li>)}</ul>
        <p><b>{people(chosen.length)}</b>, about ₹{Math.ceil(chosen.length * RUPEES)} with GST.
          {' '}Sent between {hour(audience.from)} and {hour(audience.to)}, up to {audience.dailyLimit} a day{days > 1 && `, so this takes about ${days} days`}.</p>
      </>}
      {warnStop && <p className="note">This template gives clients no way to stop offers. Add a "Stop offers" button to it in Meta, so they don't block your number.</p>}
      {blocked && <p className="note">{blocked}</p>}
      <Problem text={error} />{done && <p role="status" className="state ok">{done}</p>}
      <div className="send-actions">
        {staff.length > 0 && <><select aria-label="Staff number for the test" value={phone} onChange={(e) => setPhone(e.target.value)}><option value="">Choose a staff number</option>{staff.map((s) => <option key={s.phone} value={s.phone}>{s.label} ({showPhone(s.phone)})</option>)}</select>
          <button disabled={busy || !!blocked || !phone} onClick={() => act(async () => { await api('POST', `/offers/${offer.id}/test`, { phone }); setDone('Test sent. Check the phone.'); })}>Send test</button></>}
        <button className="primary" disabled={busy || !!blocked || chosen.length === 0} onClick={() => setAsking(true)}>Send to {people(chosen.length)}</button>
      </div>
      {asking && <Dialog title={`Send to ${people(chosen.length)}?`} onClose={() => setAsking(false)}>
        <p>"{offer.title}" costs about ₹{Math.ceil(chosen.length * RUPEES)} with GST. You can pause it later, but messages already sent can't be taken back.</p>
        <div className="send-actions"><button onClick={() => setAsking(false)}>Cancel</button><button className="primary" onClick={start}>Send offer</button></div>
      </Dialog>}
    </section>
  );
}

function Sent({ offer, onBack, onChanged }: { offer: Offer; onBack: () => void; onChanged: () => Promise<void> }) {
  const [results, setResults] = useState<Results | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<Results>('GET', `/offers/${offer.id}/results`).then(setResults).catch((e: Error) => setError(e.message)); }, [offer]);
  const act = async (action: string) => { try { await api('POST', `/offers/${offer.id}/${action}`); setError(''); } catch (e) { setError((e as Error).message); } await onChanged(); };
  const s = results?.statuses ?? {};
  const read = s.read ?? 0, delivered = read + (s.delivered ?? 0), out = delivered + (s.sent ?? 0) + (s.accepted ?? 0) + (s.sending ?? 0);
  const rows: [string, number][] = [['Waiting to be sent', offer.pending], ['Sent', out], ['Delivered', delivered], ['Read', read], ['Replied', results?.replied ?? 0], ['Asked to stop', results?.stopped ?? 0],
    ['Not delivered', s.failed ?? 0], ['Unclear, not sent again', s.unknown ?? 0], ['Opted out before sending', offer.skipped]];
  return (
    <div className="page">
      <header className="page-head"><button className="quiet" onClick={onBack}>Back</button><h1>{offer.title}</h1>
        <span className={`state ${STATUS[offer.status][0]}`}>{STATUS[offer.status][1]}</span>
        {offer.status === 'SENDING' && <button onClick={() => act('pause')}>Pause</button>}
        {offer.status === 'PAUSED' && <button className="primary" onClick={() => act('resume')}>Continue</button>}</header>
      {offer.pauseReason && <p className="problem" role="alert">{offer.pauseReason}</p>}
      <Problem text={error} />
      <div className="editor">
        <div>
          <p className="muted">Started {offer.startedAt && `${showDay(offer.startedAt).toLowerCase()} at ${showTime(offer.startedAt)}`}{offer.createdBy && ` · written by ${offer.createdBy.name}`}</p>
          <dl className="results">{rows.filter(([label, n], i) => n > 0 || (i > 0 && i < 5)).map(([label, n]) => <div key={label}><dt>{label}</dt><dd>{n}</dd></div>)}</dl>
          {results && results.errors.length > 0 && <ul className="muted">{results.errors.map((e) => <li key={e.code}>{people(e.count)}: {FAILED[e.code ?? 0] ?? `refused by WhatsApp${e.code ? ` (${e.code})` : ''}`}</li>)}</ul>}
          <p className="muted">"Read" is lower than the real number, because clients can turn off read receipts. Replies count for 3 days.</p>
        </div>
        <Preview template={offer.template} values={offer.values} image={offer.imageType ? `/api/offers/${offer.id}/image` : null} />
      </div>
    </div>
  );
}
