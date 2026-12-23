import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ROLE_NAMES, showPhone, type User } from './api';
import { Dialog, Problem } from './ui';

interface Staff { phone: string; label: string }

export default function Team({ user }: { user: User }) {
  const [users, setUsers] = useState<User[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [error, setError] = useState('');
  const [form, setForm] = useState<'user' | User | null>(null);
  const load = useCallback(async () => {
    try { const [u, s] = await Promise.all([api<User[]>('GET', '/users'), api<Staff[]>('GET', '/staff-numbers')]); setUsers(u); setStaff(s); }
    catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const act = async (work: () => Promise<unknown>) => { try { await work(); setError(''); await load(); return true; } catch (e) { setError((e as Error).message); return false; } };
  const addStaff = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const target = event.currentTarget;
    if (await act(() => api('POST', '/staff-numbers', Object.fromEntries(new FormData(target))))) target.reset();
  };
  return (
    <div className="page narrow">
      <header className="page-head"><h1>Team</h1><button className="primary" onClick={() => setForm('user')}>Add person</button></header>
      <Problem text={error} />
      <ul className="lines">{users.map((u) => (
        <li key={u.id} className={u.active ? '' : 'off'}>
          <span><strong>{u.name}</strong><small>{u.username} · {ROLE_NAMES[u.role]}{!u.active && ' · Deactivated'}</small></span>
          <button className="quiet" aria-label={`Set password for ${u.name}`} onClick={() => setForm(u)}>Set password</button>
          {u.id !== user.id && <button className="quiet" aria-label={`${u.active ? 'Deactivate' : 'Activate'} ${u.name}`} onClick={() => act(() => api('POST', `/users/${u.id}/active`, { active: !u.active }))}>{u.active ? 'Deactivate' : 'Activate'}</button>}
        </li>))}</ul>
      <h2>CallFlow staff numbers</h2>
      <p className="muted">Messages from these numbers go to the CallFlow assistant and are not shown as client chats. Add every staff member who uses it.</p>
      <form className="inline" onSubmit={addStaff}>
        <label>Name<input name="label" required maxLength={100} /></label><label>WhatsApp number<input name="phone" type="tel" required /></label><button>Add number</button></form>
      <ul className="lines">{staff.map((s) => (
        <li key={s.phone}><span><strong>{s.label}</strong><small>{showPhone(s.phone)}</small></span>
          <button className="quiet" aria-label={`Remove ${s.label}`} onClick={() => act(() => api('DELETE', `/staff-numbers/${s.phone}`))}>Remove</button></li>))}</ul>
      {form && <PersonForm person={form === 'user' ? null : form} onClose={() => setForm(null)} onSaved={() => { setForm(null); void load(); }} />}
    </div>
  );
}

function PersonForm({ person, onClose, onSaved }: { person: User | null; onClose: () => void; onSaved: () => void }) {
  const [error, setError] = useState('');
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try { await api('POST', person ? `/users/${person.id}/password` : '/users', Object.fromEntries(new FormData(event.currentTarget))); onSaved(); }
    catch (e) { setError((e as Error).message); }
  };
  return (
    <Dialog title={person ? `New password for ${person.name}` : 'Add person'} onClose={onClose}>
      <form className="fields" onSubmit={save}>
        {!person && <><label>Full name<input name="name" required maxLength={100} /></label>
          <label>Username<input name="username" required autoCapitalize="none" pattern="[A-Za-z0-9._\-]{3,50}" title="3 to 50 letters, digits, dots, dashes or underscores" /></label>
          <label>Role<select name="role" defaultValue="SALES">{Object.entries(ROLE_NAMES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label></>}
        <label>Password<input name="password" type="password" required minLength={10} autoComplete="new-password" /><small>At least 10 characters</small></label>
        <Problem text={error} />
        <button className="primary">{person ? 'Set password' : 'Add person'}</button>
      </form>
    </Dialog>
  );
}
