import { useEffect, useState } from 'react';
import { api, TOPICS, type User } from './api';
import { Problem } from './ui';

interface Data {
  offers: { sent: number; delivered: number; read: number; failed: number; replied: number };
  chats: { clients: number; received: number; people: number; auto: number; stopped: number; waiting: number };
  speed: { minutes: number | null; answered: number; late: number };
  ai: { auto: number; used: number; changed: number; ignored: number; tricks: number; leads: number };
  topics: { topic: string; clients: number }[]; team: { name: string; replies: number; clients: number }[];
  byDay: { day: string; received: number; replies: number; offers: number }[];
}
const day = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const share = (part: number, whole: number) => whole ? ` (${Math.round(part / whole * 100)}%)` : '';
const took = (minutes: number | null) => minutes === null ? 'No replies yet' : minutes < 1 ? 'Under 1 min' : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;

const List = ({ title, rows }: { title: string; rows: [string, string | number][] }) => (
  <section><h2>{title}</h2><dl className="results">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></section>
);

export default function Analytics({ user }: { user: User }) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    api<Data>('GET', `/analytics?days=${days}`).then((d) => { if (live) { setData(d); setError(''); } }).catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [days]);
  return (
    <div className="page">
      <header className="page-head"><h1>Analytics</h1><div className="tabs" role="group" aria-label="Period">{[7, 30, 90].map((n) => <button key={n} aria-pressed={days === n} onClick={() => setDays(n)}>{n} days</button>)}</div></header>
      {user.role === 'SALES' && <p className="muted">Numbers for your own firms.</p>}
      <Problem text={error} />
      {data && <>
        <div className="numbers">
          <List title="Clients" rows={[['Clients who wrote', data.chats.clients], ['Asked for a price, order or call', data.ai.leads], ['Waiting now', data.chats.waiting], ['Stopped offers', data.chats.stopped]]} />
          <List title="Replies" rows={[['Usual time to reply', took(data.speed.minutes)], ['Later than 2 hours', data.speed.late + share(data.speed.late, data.speed.answered)], ['Sent by the team', data.chats.people], ['Sent automatically', data.chats.auto]]} />
          <List title="Offers" rows={[['Sent', data.offers.sent], ['Delivered', data.offers.delivered + share(data.offers.delivered, data.offers.sent)], ['Read', data.offers.read + share(data.offers.read, data.offers.sent)], ['Replied in 3 days', data.offers.replied + share(data.offers.replied, data.offers.sent)], ['Not delivered', data.offers.failed]]} />
          <List title="AI drafts" rows={[['Sent unchanged', data.ai.used], ['Rewritten', data.ai.changed], ['No reply needed', data.ai.ignored], ['Trick questions stopped', data.ai.tricks]]} />
          {data.topics.length > 0 && <List title="What clients ask about" rows={data.topics.map((t) => [TOPICS[t.topic] ?? t.topic, t.clients])} />}
          {data.team.length > 0 && <List title="Replies by person" rows={data.team.map((t) => [t.name, `${t.replies} to ${t.clients} ${t.clients === 1 ? 'client' : 'clients'}`])} />}
        </div>
        <h2>By day</h2>
        {data.byDay.length === 0 ? <p className="muted">No messages in this period.</p> : <table className="days"><thead><tr><th>Day</th><th>Received</th><th>Replies</th><th>Offers</th></tr></thead>
          <tbody>{data.byDay.map((d) => <tr key={d.day}><td>{day.format(new Date(d.day))}</td><td>{d.received}</td><td>{d.replies}</td><td>{d.offers}</td></tr>)}</tbody></table>}
      </>}
    </div>
  );
}
