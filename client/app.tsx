import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight, CheckCircle2, CircleAlert, Fingerprint, History as HistoryIcon, Laptop, Link2, LoaderCircle,
  LogOut, MessageCircle, Moon, QrCode, RefreshCw, Send, ShieldCheck, Smartphone, Sun, WifiOff, X,
} from 'lucide-react';
import { io } from 'socket.io-client';
import type { Connection } from '../shared/contracts.js';
import { api } from './api.js';
import { Composer } from './composer.js';
import { History } from './history.js';
import { ConnectionBadge, Modal } from './ui.js';

type Action = 'connect' | 'reconnect' | 'logout';
const waiting = ['starting', 'qr', 'authenticating'];

export function App() {
  const [view, setView] = useState<'compose' | 'history'>('compose');
  const [theme, setTheme] = useState(() => localStorage.getItem('relay-theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  const [connection, setConnection] = useState<Connection>();
  const [live, setLive] = useState<boolean>();
  const [version, setVersion] = useState(0);
  const [qrOpen, setQrOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [action, setAction] = useState<Action>();
  const [toast, setToast] = useState<{ text: string; kind: 'success' | 'error' }>();
  const connectionVersion = useRef(0);
  const busy = useRef(false);
  const toastTimer = useRef<number | undefined>(undefined);
  const refresh = useCallback(() => setVersion((version) => version + 1), []);
  const notify = useCallback((text: string, kind: 'error' | 'success' = 'success') => {
    window.clearTimeout(toastTimer.current);
    setToast({ text, kind });
    toastTimer.current = window.setTimeout(() => setToast(undefined), 6500);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('relay-theme', theme);
  }, [theme]);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  useEffect(() => {
    let mounted = true;
    const socket = io();
    socket.on('connect', () => { setLive(true); refresh(); });
    socket.on('disconnect', () => setLive(false));
    socket.on('connect_error', () => setLive(false));
    socket.on('connection:status', (state: Connection) => {
      connectionVersion.current++;
      setConnection(state);
      if (state.status === 'ready') setQrOpen(false);
    });
    socket.on('history:changed', refresh);
    socket.on('history:deleted', refresh);
    void api.status().then((state) => {
      if (mounted && connectionVersion.current === 0) setConnection(state);
    }).catch(() => { if (mounted && !socket.connected) setLive(false); });
    return () => { mounted = false; socket.disconnect(); };
  }, [refresh]);

  async function manage(next: Action) {
    if (busy.current) return;
    busy.current = true;
    setAction(next);
    if (next !== 'logout') setQrOpen(true);
    const revision = connectionVersion.current;
    try {
      const state = await api.connection(next);
      if (revision === connectionVersion.current) setConnection(state);
      if (next === 'logout') {
        setLogoutOpen(false);
        setQrOpen(false);
        notify('Logged out of Relay.');
      } else if (state.status === 'ready' || state.status === 'restricted') setQrOpen(false);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'The connection request failed.', 'error');
      if (next !== 'logout') setQrOpen(false);
    } finally { busy.current = false; setAction(undefined); }
  }

  const status = connection?.status ?? 'offline';
  const ready = status === 'ready' && live !== false;
  const inProgress = waiting.includes(status);
  const visibleStatus = live === false && status !== 'restricted' ? 'offline' : status;
  function navigate(next: 'compose' | 'history') {
    setView(next);
    window.scrollTo({ top: 0 });
  }

  return <div className="app-layout">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark"><MessageCircle size={23} /></span><div><strong>Relay</strong><span>WhatsApp workspace</span></div></div>
      <nav aria-label="Workspace">
        <button className={view === 'compose' ? 'nav-item selected' : 'nav-item'} aria-current={view === 'compose' ? 'page' : undefined} onClick={() => navigate('compose')}><Send size={18} />Compose</button>
        <button className={view === 'history' ? 'nav-item selected' : 'nav-item'} aria-current={view === 'history' ? 'page' : undefined} onClick={() => navigate('history')}><HistoryIcon size={18} />Message history</button>
      </nav>
      <div className="sidebar-footer">
        <button className="nav-item" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}<span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
        </button>
        <div className="local"><Laptop size={17} /><span>Runs on this device</span></div>
      </div>
    </aside>
    <main>
      <header className="topbar"><span>Workspace <span className="crumb-divider">/</span> <strong>{view === 'compose' ? 'Compose' : 'Message history'}</strong></span>
        <ConnectionBadge status={visibleStatus} />
      </header>
      <div className="workspace">
        <div className="page-heading">
          <h1>{view === 'compose' ? 'Messaging dashboard' : 'Message history'}</h1>
          <p>{view === 'compose' ? 'Link your WhatsApp account and send individual messages.' : 'Search and manage the messages saved on this device.'}</p>
        </div>
        {live === false && <div className="service-alert" role="status"><WifiOff size={17} />The live service is unavailable. Relay will reconnect automatically.</div>}
        <div hidden={view !== 'compose'}>
          <div className="dashboard-grid">
            <Composer ready={ready} notify={notify} refresh={refresh} />
            <div className="right-column">
              <section className="card connection-card" aria-labelledby="connection-title">
                <div className="card-heading"><span className="section-icon"><Smartphone size={20} /></span>
                  <div><h2 id="connection-title">WhatsApp connection</h2><p>Manage your linked device.</p></div></div>
                <div className="connection-graphic" aria-hidden="true"><div className="graphic-orbit"><span><QrCode size={31} strokeWidth={1.65} /></span></div></div>
                <div className="connection-summary">
                  <ConnectionBadge status={visibleStatus} />
                  {!connection && live !== false ? <div className="connection-skeleton" aria-label="Checking connection" role="status" />
                    : <p>{connection?.detail ?? (ready ? 'Your linked WhatsApp account is ready to send.'
                      : inProgress ? 'Complete linking to start sending messages.'
                      : 'Link WhatsApp or WhatsApp Business by scanning a QR code with your phone.')}</p>}
                </div>
                <div className="connection-actions">
                  {status !== 'restricted' && (ready ? <>
                    <button className="button subtle" disabled={Boolean(action)} onClick={() => void manage('reconnect')}><RefreshCw size={16} />Reconnect</button>
                    <button className="button subtle" disabled={Boolean(action)} onClick={() => setLogoutOpen(true)}><LogOut size={16} />Log out</button>
                  </> : <button className="button primary" disabled={Boolean(action) || live === false} onClick={() => {
                    if (inProgress) setQrOpen(true);
                    else void manage(status === 'failed' || connection?.detail ? 'reconnect' : 'connect');
                  }}>{action ? <LoaderCircle size={16} className="spin" /> : <Link2 size={16} />}
                    {inProgress ? 'Open linking dialog' : status === 'failed' || connection?.detail ? 'Reconnect WhatsApp' : 'Connect WhatsApp'}
                  </button>)}
                  {!ready && (status === 'failed' || status === 'restricted' || (status === 'offline' && connection?.detail)) &&
                    <button className="button subtle" disabled={Boolean(action) || live === false} onClick={() => setLogoutOpen(true)}><LogOut size={16} />Log out</button>}
                </div>
                <div className="connection-foot"><Fingerprint size={15} />Your session is stored on this device.</div>
              </section>
              <section className="notice"><ShieldCheck size={19} /><div><h3>Use with care</h3>
                <p>Relay uses the unofficial whatsapp-web.js library. WhatsApp may restrict accounts that use it. Send only to recipients who have agreed to hear from you.</p></div></section>
            </div>
          </div>
        </div>
        {view === 'compose' && <div className="history-link"><button className="text-button" onClick={() => navigate('history')}>View full history <ArrowRight size={16} /></button></div>}
        <History key={view} version={version} refresh={refresh} notify={notify} full={view === 'history'} />
      </div>
    </main>
    {qrOpen && <Modal title="Link WhatsApp" close={() => setQrOpen(false)}>
      <p className="modal-copy">On your phone, open WhatsApp or WhatsApp Business. Go to <strong>Linked devices</strong>, tap <strong>Link a device</strong>, and scan the code.</p>
      <div className="qr-area">
        {connection?.qr && status === 'qr' && live !== false ? <img src={connection.qr} alt="WhatsApp device linking QR code" width={240} height={240} />
          : status === 'failed' || status === 'restricted' ? <CircleAlert size={28} />
          : <div role="status" className="qr-wait"><LoaderCircle size={26} className="spin" />{status === 'authenticating' ? 'Finishing setup…' : 'Waiting for WhatsApp…'}</div>}
      </div>
      {connection?.detail && <p className="modal-copy">{connection.detail}</p>}
      <div className="modal-actions"><button className="button subtle" onClick={() => setQrOpen(false)}>Close</button>
        {status !== 'restricted' && <button className="button primary" disabled={Boolean(action) || live === false} onClick={() => void manage('reconnect')}><RefreshCw size={16} />Refresh connection</button>}</div>
    </Modal>}
    {logoutOpen && <Modal title="Log out of WhatsApp?" close={() => { if (!action) setLogoutOpen(false); }}>
      <p className="modal-copy">This clears the saved session. If WhatsApp is disconnected, remove Relay from Linked devices on your phone to finish unlinking.</p>
      <div className="modal-actions">
        <button className="button subtle" disabled={Boolean(action)} onClick={() => setLogoutOpen(false)}>Cancel</button>
        <button className="button danger" disabled={Boolean(action)} onClick={() => void manage('logout')}>{action ? 'Logging out…' : 'Log out'}</button>
      </div>
    </Modal>}
    {toast && <div className={`toast ${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
      {toast.kind === 'error' ? <CircleAlert size={19} /> : <CheckCircle2 size={19} />}<span>{toast.text}</span>
      <button className="icon-button" aria-label="Dismiss notification" onClick={() => setToast(undefined)}><X size={17} /></button>
    </div>}
  </div>;
}
