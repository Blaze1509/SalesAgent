import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, TOPICS, type User } from './api';
import { Dialog, Problem } from './ui';

interface Answer { id: number; title: string; text: string; auto: boolean }
interface Data { connected: boolean; company: string; autoReply: boolean; minConfidence: number; answers: Answer[]; max: number; record: { safeUsed: number; safeDecided: number } }
interface Result { topic: string; summary: string; reason: string; draft: string | null; safe: boolean }

export default function Answers({ user }: { user: User }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Answer | 'new' | null>(null);
  const [turning, setTurning] = useState(false);
  const load = useCallback(async () => { try { setData(await api<Data>('GET', '/assistant')); setError(''); } catch (e) { setError((e as Error).message); } }, []);
  useEffect(() => { void load(); }, [load]);
  const settings = async (change: object) => {
    setTurning(false);
    try { await api('PUT', '/assistant/settings', { autoReply: data!.autoReply, minConfidence: data!.minConfidence, ...change }); await load(); } catch (e) { setError((e as Error).message); }
  };
  if (!data) return <div className="page narrow"><Problem text={error} /></div>;
  const { safeUsed, safeDecided } = data.record, host = user.role === 'HOST';
  const used = data.answers.reduce((n, a) => n + a.title.length + a.text.length, 0);
  const record = safeDecided ? `In the last 30 days your team sent ${safeUsed} of ${safeDecided} safe answers unchanged.` : 'Your team has not used a safe answer yet, so there is nothing to judge them by.';
  return (
    <div className="page narrow">
      <header className="page-head"><h1>Answers</h1><button className="primary" onClick={() => setEditing('new')}>Add answer</button></header>
      <p className="muted">This is everything the AI knows. Write only what any client may read: timings, address, brands, product details, warranty.</p>
      {!data.connected && <p className="note">The AI is not connected yet. Add the Groq key on the server to get drafts.</p>}
      <Problem text={error} />
      <section className="card">
        <div><h2>Automatic replies</h2><span className={`state ${data.autoReply ? 'ok' : 'none'}`}>{data.autoReply ? 'On' : 'Off'}</span>
          {host && <button disabled={!data.connected && !data.autoReply} onClick={() => data.autoReply ? void settings({ autoReply: false }) : setTurning(true)}>{data.autoReply ? 'Turn off' : 'Turn on'}</button>}</div>
        <p className="muted">When on, the app answers simple questions with the exact text of an answer marked "Automatic". Prices, orders, payments and complaints always wait for a person. {record}</p>
        {host && <label className="sure">How sure the AI must be<select value={data.minConfidence} onChange={(e) => void settings({ minConfidence: Number(e.target.value) })}>{[...new Set([80, 85, 90, 95, 100, data.minConfidence])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}%</option>)}</select></label>}
      </section>
      <ul className="lines">{data.answers.map((a) => (
        <li key={a.id}><button className="offer-row" onClick={() => setEditing(a)}><span><strong>{a.title}</strong><small>{a.text.replaceAll('{company}', data.company)}</small></span>
          <span className={`state ${a.auto ? 'ok' : 'none'}`}>{a.auto ? 'Automatic' : 'For the team'}</span></button></li>))}</ul>
      <p className="muted">{used.toLocaleString('en-IN')} of {data.max.toLocaleString('en-IN')} characters used.</p>
      <Try />
      {editing && <Edit answer={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await load(); }} />}
      {turning && <Dialog title="Turn on automatic replies?" onClose={() => setTurning(false)}>
        <p>Clients will get these answers without a person checking first. {record} We suggest at least 20 answers with 19 of them unchanged before you turn this on.</p>
        <div className="send-actions"><button onClick={() => setTurning(false)}>Cancel</button><button className="primary" onClick={() => void settings({ autoReply: true })}>Turn on</button></div>
      </Dialog>}
    </div>
  );
}

function Edit({ answer, onClose, onSaved }: { answer: Answer | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>) => { setBusy(true); try { await work(); await onSaved(); } catch (e) { setError((e as Error).message); setBusy(false); } };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(() => api(answer ? 'PUT' : 'POST', answer ? `/assistant/answers/${answer.id}` : '/assistant/answers', { title: form.get('title'), text: form.get('text'), auto: form.get('auto') === 'on' }));
  };
  return (
    <Dialog title={answer ? 'Edit answer' : 'Add answer'} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label>When to use it<input name="title" required maxLength={150} defaultValue={answer?.title} placeholder="For example: Client asks for shop timings" /></label>
        <label>Answer the client gets<textarea name="text" required maxLength={1500} rows={5} defaultValue={answer?.text} /></label>
        <small>{'{company}'} is replaced with your company name. For another language, add a second answer.</small>
        <label className="check"><input type="checkbox" name="auto" defaultChecked={answer?.auto} />May be sent automatically</label>
        <Problem text={error} />
        <div className="send-actions">{answer && <button type="button" className="quiet" disabled={busy} onClick={() => run(() => api('DELETE', `/assistant/answers/${answer.id}`))}>Delete</button>}<button className="primary" disabled={busy}>Save</button></div>
      </form>
    </Dialog>
  );
}

function Try() {
  const [text, setText] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(''); setResult(null);
    try { setResult(await api<Result>('POST', '/assistant/try', { text })); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  return (
    <section className="send">
      <h2>Try it</h2>
      <p className="muted">Write like a client, also with trick questions. Nothing is sent or saved.</p>
      <form className="inline" onSubmit={run}><label>Client message<input required maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} /></label><button disabled={busy || !text.trim()}>{busy ? 'Checking' : 'Check'}</button></form>
      <Problem text={error} />
      {result && <div className="card" role="status">
        <div><h2>{TOPICS[result.topic] ?? result.topic}</h2><span className={`state ${result.safe ? 'ok' : result.topic === 'probe' ? 'stop' : 'wait'}`}>{result.safe ? 'Can be automatic' : result.topic === 'probe' ? 'Fixed refusal' : 'Waits for a person'}</span></div>
        <p className="muted">{result.reason}</p>{result.draft && <p className="draft">{result.draft}</p>}
      </div>}
    </section>
  );
}
