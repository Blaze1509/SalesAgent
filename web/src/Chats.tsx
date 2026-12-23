import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { api, describe, readChanged, unusedFor, LATE_MS, showDay, showPhone, showStatus, showTime, TOPICS, waitedFor, type Chat, type Message, type Suggestion, type User } from './api';
import { Consent, Problem } from './ui';

const FILTERS = [['all', 'All'], ['waiting', 'Waiting'], ['unread', 'Unread'], ['unmatched', 'No firm']] as const;
const POLL = 5000;
const UNUSED = 10 * 60_000;
const title = (chat: Chat) => chat.firms.map((f) => f.name).join(', ') || chat.profileName || showPhone(chat.phone);

function usePolling(run: () => Promise<void>) {
  useEffect(() => {
    let timer: number, stopped = false;
    const tick = async () => {
      if (!document.hidden && unusedFor() < UNUSED) await run();
      if (!stopped) timer = window.setTimeout(tick, POLL);
    };
    void tick();
    return () => { stopped = true; clearTimeout(timer); };
  }, [run]);
}

const isLate = (chat: Chat) => !!chat.waitingSince && Date.now() - Date.parse(chat.waitingSince) > LATE_MS;

export default function Chats({ user, onChanged }: { user: User; onChanged: () => void }) {
  const [filter, setFilter] = useState<string>('all');
  const [q, setQ] = useState('');
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const latest = useRef(0);
  const version = useRef('');
  const [, redraw] = useState(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const list = `/chats?filter=${filter}&q=${encodeURIComponent(q)}`;
      const known = version.current.startsWith(list + ' ') ? version.current.slice(list.length + 1) : '';
      const result = await readChanged(list, known);
      if (request !== latest.current) return;
      if (result.data) { version.current = `${list} ${result.version}`; setChats(result.data); }
      setError('');
      redraw((n) => n + 1); // keeps "Waiting 5 min" right when nothing changed
    } catch (e) { if (request === latest.current) setError((e as Error).message); }
  }, [filter, q]);
  usePolling(load);
  const changed = useCallback(async () => { onChanged(); await load(); }, [load, onChanged]);
  // The open chat stays open when it no longer matches the filter, for example after it is read.
  const [kept, setKept] = useState<Chat | null>(null);
  const found = chats?.find((c) => c.id === openId);
  const open = found ?? (kept?.id === openId ? kept : null);
  useEffect(() => { if (found) setKept(found); }, [found]);

  return (
    <div className={`chats ${open ? 'has-open' : ''}`}>
      <section className="chat-list" aria-label="Chats">
        <div className="tools">
          <input type="search" aria-label="Search chats" placeholder="Search firm, name or number" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="tabs" role="group" aria-label="Filter chats">
            {FILTERS.filter(([id]) => id !== 'unmatched' || user.role !== 'SALES').map(([id, label]) =>
              <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}
          </div>
        </div>
        <Problem text={error} />
        {chats?.length === 0 && <p className="empty">{q || filter !== 'all' ? 'No chats match.' : 'No messages yet. Chats appear here when clients write to your WhatsApp number.'}</p>}
        <ul>{chats?.map((chat) => (
          <li key={chat.id}><button className="chat-row" aria-current={chat.id === openId} onClick={() => setOpenId(chat.id)}>
            <span className="who">{title(chat)}</span>
            <time dateTime={chat.lastMessageAt}>{showDay(chat.lastMessageAt) === 'Today' ? showTime(chat.lastMessageAt) : showDay(chat.lastMessageAt)}</time>
            <span className="snippet">{chat.last && (chat.last.direction === 'OUT' ? 'You: ' : '') + describe(chat.last)}</span>
            {chat.unread > 0 && <span className="count" aria-label={`${chat.unread} unread`}>{chat.unread}</span>}
            {chat.waitingSince && <span className={`wait ${isLate(chat) ? 'late' : ''}`}>Waiting {waitedFor(chat.waitingSince)}</span>}
          </button></li>))}</ul>
      </section>
      {open ? <Thread key={open.id} chat={open} version={chats} user={user} onBack={() => setOpenId(null)} onChanged={changed} />
        : <section className="thread blank"><p className="empty">Choose a chat to read it.</p></section>}
    </div>
  );
}

function Thread({ chat, version, user, onBack, onChanged }: { chat: Chat; version: unknown; user: User; onBack: () => void; onChanged: () => Promise<void> }) {
  const admin = user.role !== 'SALES';
  const [messages, setMessages] = useState<Message[]>([]);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [more, setMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const keepFrom = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    api<{ messages: Message[]; more: boolean; suggestion: Suggestion | null }>('GET', `/chats/${chat.id}/messages`).then((page) => {
      if (!live) return;
      setSuggestion(page.suggestion);
      setMessages((old) => {
        const ids = new Set(page.messages.map((m) => m.id));
        return [...old.filter((m) => !ids.has(m.id)), ...page.messages].sort((a, b) => a.sentAt.localeCompare(b.sentAt) || a.id - b.id);
      });
      setLoaded((was) => { if (!was) setMore(page.more); return true; });
      setError('');
      if (chat.unread) void api('POST', `/chats/${chat.id}/read`).then(onChanged).catch(() => {});
    }).catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
    // The list reloads every few seconds, which also refreshes the ticks on sent messages.
  }, [chat.id, version, chat.unread, onChanged]);

  useLayoutEffect(() => {
    const el = box.current!;
    if (keepFrom.current !== null) { el.scrollTop = el.scrollHeight - keepFrom.current; keepFrom.current = null; }
    else if (atBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const older = async () => {
    try {
      const page = await api<{ messages: Message[]; more: boolean }>('GET', `/chats/${chat.id}/messages?before=${messages[0]!.id}`);
      keepFrom.current = box.current!.scrollHeight - box.current!.scrollTop;
      setMessages((old) => [...page.messages.filter((m) => !old.some((o) => o.id === m.id)), ...old]);
      setMore(page.more);
    } catch (e) { setError((e as Error).message); }
  };
  const change = async (path: string, body?: object) => {
    try { await api('POST', path, body); setError(''); await onChanged(); } catch (e) { setError((e as Error).message); }
  };
  const optOut = () => { if (confirm('Stop all offers to this number?')) void change(`/contacts/${chat.id}/opt-out`); };
  const optIn = () => {
    const source = prompt('How did the client agree to receive offers? For example: by phone on 23 December');
    if (source?.trim()) void change(`/contacts/${chat.id}/consent`, { source });
  };
  const until = chat.lastInboundAt ? new Date(Date.parse(chat.lastInboundAt) + 86_400_000) : null;
  const open = until && until.getTime() > Date.now();

  return (
    <section className="thread" aria-label={`Chat with ${title(chat)}`}>
      <header>
        <button className="quiet back" onClick={onBack}>Back</button>
        <div><h2>{title(chat)}</h2>
          <p>{showPhone(chat.phone)}{chat.firms.length > 0 && ` · ${[...new Set(chat.firms.map((f) => f.owner?.name ?? 'No salesperson'))].join(', ')}`}</p></div>
        <Consent contact={chat} />
        {chat.optedOutAt || !chat.consentAt ? admin && <button onClick={optIn}>Record consent</button> : <button onClick={optOut}>Stop offers</button>}
      </header>
      <Problem text={error} />
      <div className="messages" ref={box} tabIndex={0} aria-label="Messages" onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
        {more && <button className="quiet older" onClick={older}>Show older messages</button>}
        {!loaded && !error && <p className="empty">Loading messages</p>}
        {messages.map((m, i) => (
          <div key={m.id} className="slot">
            {(i === 0 || showDay(messages[i - 1]!.sentAt) !== showDay(m.sentAt)) && <p className="day">{showDay(m.sentAt)}</p>}
            <div className={`message ${m.direction === 'OUT' ? 'out' : 'in'}`}><p>{describe(m)}</p>
              {m.file && <ClientFile chatId={chat.id} message={m} />}
              <small className={m.status === 'failed' || m.status === 'unknown' ? 'bad' : ''}>{m.offerId ? 'Offer · ' : m.auto ? 'Automatic · ' : m.sentBy && `${m.sentBy.name} · `}{showTime(m.sentAt)}{showStatus(m) && ` · ${showStatus(m)}`}</small></div>
          </div>))}
      </div>
      <footer>
        {chat.waitingSince && <div className="waiting"><span className={isLate(chat) ? 'late' : ''}>Waiting {waitedFor(chat.waitingSince)} for a reply</span>
          <button className="quiet" onClick={() => change(`/chats/${chat.id}/done`)}>No reply needed</button></div>}
        {!open ? <p>The 24-hour free reply time has ended. You can reply again when the client writes.</p>
          : !user.canSend ? <p>Replies are off until WhatsApp is connected.</p>
          : <Reply chatId={chat.id} suggestion={suggestion} until={until} onSent={async () => { atBottom.current = true; await onChanged(); }} />}
      </footer>
    </section>
  );
}

/** Photos open here; anything else is downloaded. It loads only when asked, because WhatsApp files can be large. */
function ClientFile({ chatId, message }: { chatId: number; message: Message }) {
  const [shown, setShown] = useState(false);
  const [gone, setGone] = useState(false);
  const url = `/api/chats/${chatId}/files/${message.id}`;
  if (gone) return <small>WhatsApp no longer has this file.</small>;
  if (message.type !== 'image' && message.type !== 'sticker') return <a href={url} target="_blank" rel="noreferrer">Download</a>;
  return shown ? <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={message.text || 'Photo from the client'} onError={() => setGone(true)} /></a> : <button className="quiet" onClick={() => setShown(true)}>Show photo</button>;
}

function Hint({ suggestion: s, onUse }: { suggestion: Suggestion; onUse: (text: string) => void }) {
  if (s.status === 'PENDING' || s.status === 'WORKING') return <p className="hint" role="status">Preparing a draft</p>;
  return (
    <div className="hint">
      <p><strong>{TOPICS[s.topic ?? ''] ?? 'Message'}</strong>{s.summary && ` ${s.summary}`}</p>
      <p>{s.status === 'AUTO' ? 'An automatic reply was sent. A person should follow up.' : s.reason}</p>
      {s.status === 'READY' && s.draft && <><p className="draft">{s.draft}</p><button type="button" onClick={() => onUse(s.draft!)}>Use draft</button></>}
    </div>
  );
}

function Reply({ chatId, suggestion, until, onSent }: { chatId: number; suggestion: Suggestion | null; until: Date; onSent: () => Promise<void> }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  // Kept until the server has the message, so trying again after a lost connection can't send it twice.
  const attempt = useRef({ text: '', key: '' });
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const message = text.trim();
    if (!message || busy) return;
    if (attempt.current.text !== message) attempt.current = { text: message, key: crypto.randomUUID() };
    setBusy(true);
    try {
      await api('POST', `/chats/${chatId}/messages`, { text: message, clientKey: attempt.current.key });
      attempt.current = { text: '', key: '' };
      setText(''); setError('');
      await onSent();
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  return (
    <form className="reply" onSubmit={send}>
      {suggestion && <Hint suggestion={suggestion} onUse={(draft) => { setText(draft); box.current?.focus(); }} />}
      <Problem text={error} />
      <textarea ref={box} aria-label="Reply" placeholder="Write a reply" rows={2} maxLength={4096} value={text} readOnly={busy} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia('(hover: hover)').matches) { e.preventDefault(); void send(); } }} />
      <button className="primary" disabled={busy || !text.trim()}>Send</button>
      <small>Free until {showDay(until.toISOString()) === 'Today' ? '' : 'tomorrow '}{showTime(until.toISOString())}</small>
    </form>
  );
}
