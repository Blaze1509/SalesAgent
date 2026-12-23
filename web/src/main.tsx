import { StrictMode, useCallback, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, NavLink, Route, Routes } from 'react-router-dom';
import { api, onSignedOut, unusedFor, ROLE_NAMES, type Summary, type User } from './api';
import Analytics from './Analytics';
import Answers from './Answers';
import Chats from './Chats';
import Firms from './Firms';
import Offers from './Offers';
import Setup from './Setup';
import Team from './Team';
import { Problem } from './ui';
import './styles.css';

function Login({ onUser }: { onUser: (user: User) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try { await api('POST', '/login', Object.fromEntries(new FormData(event.currentTarget))); onUser(await api<User>('GET', '/me')); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return (
    <main className="login"><form onSubmit={submit}>
      <h1>WhatsApp Sales</h1>
      <label>Username<input name="username" autoComplete="username" autoCapitalize="none" required autoFocus /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
      <Problem text={error} />
      <button className="primary" disabled={busy}>Sign in</button>
    </form></main>
  );
}

function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [error, setError] = useState('');
  useEffect(() => {
    onSignedOut(() => setUser(null));
    api<User>('GET', '/me').then(setUser).catch((e: Error) => setError(e.message));
  }, []);
  const [summary, setSummary] = useState<Summary>({ waiting: 0, late: 0 });
  const refresh = useCallback(() => { api<Summary>('GET', '/chats/summary').then(setSummary).catch(() => {}); }, []);
  useEffect(() => {
    if (!user) return setSummary({ waiting: 0, late: 0 });
    refresh();
    // Every 30 seconds while in use, every 2 minutes in the background, and not at all after 3 unused hours.
    let turn = 0;
    const timer = setInterval(() => {
      const unused = unusedFor();
      turn++;
      if ((!document.hidden && unused < 600_000) || (unused < 3 * 3_600_000 && turn % 4 === 0)) refresh();
    }, 30_000);
    const back = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', back); };
  }, [user, refresh]);
  // The count in the tab title shows even while another tab is open.
  useEffect(() => { document.title = (summary.late ? `(${summary.late} late) ` : '') + 'WhatsApp Sales'; }, [summary.late]);
  if (user === null) return <Login onUser={setUser} />;
  if (!user) return <main className="login"><Problem text={error} /></main>;
  const signOut = async () => { try { await api('POST', '/logout'); setUser(null); } catch (e) { alert((e as Error).message); } };
  return (
    <BrowserRouter>
      <nav className="bar" aria-label="Main">
        <span className="brand">WhatsApp Sales</span>
        <NavLink to="/chats">Chats{summary.waiting > 0 && <span className={`count ${summary.late ? 'late' : ''}`} title={`${summary.waiting} waiting for a reply, ${summary.late} for over 2 hours`}>{summary.waiting}</span>}</NavLink><NavLink to="/firms">Firms</NavLink>{user.role !== 'SALES' && <NavLink to="/offers">Offers</NavLink>}{user.role !== 'SALES' && <NavLink to="/answers">Answers</NavLink>}<NavLink to="/analytics">Analytics</NavLink>{user.role === 'HOST' && <><NavLink to="/team">Team</NavLink><NavLink to="/setup">Setup</NavLink></>}
        <span className="me">{user.name}<small>{ROLE_NAMES[user.role]}</small></span><button className="quiet" onClick={signOut}>Sign out</button>
      </nav>
      {summary.late > 0 && <p className="alert" role="status">{summary.late === 1 ? '1 client has' : `${summary.late} clients have`} waited over 2 hours for a reply.</p>}
      <main className="body"><Routes>
        <Route path="/chats" element={<Chats user={user} onChanged={refresh} />} />
        {user.role !== 'SALES' && <Route path="/offers" element={<Offers />} />}
        {user.role !== 'SALES' && <Route path="/answers" element={<Answers user={user} />} />}
        <Route path="/analytics" element={<Analytics user={user} />} />
        {user.role === 'HOST' && <Route path="/setup" element={<Setup />} />}
        <Route path="/firms" element={<Firms user={user} />} />
        {user.role === 'HOST' && <Route path="/team" element={<Team user={user} />} />}
        <Route path="*" element={<Navigate to="/chats" replace />} />
      </Routes></main>
    </BrowserRouter>
  );
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
