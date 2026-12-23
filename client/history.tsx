import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, FileText, History as HistoryIcon, Search, ShieldBan, Trash2 } from 'lucide-react';
import { messageStatuses, type MessageRecord, type MessageStatus } from '../shared/contracts.js';
import { api } from './api.js';
import { DeliveryBadge, labels, Modal, sizeLabel } from './ui.js';

const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function History({ version, refresh, notify, full }: {
  version: number; refresh: () => void; notify: (text: string, kind?: 'error' | 'success') => void; full: boolean;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<MessageStatus | ''>('');
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<{ rows: MessageRecord[]; total: number }>();
  const [error, setError] = useState(false);
  const [deleting, setDeleting] = useState<MessageRecord>();
  const [optOut, setOptOut] = useState<string>();
  const [busy, setBusy] = useState(false);
  const limit = full ? 12 : 5;

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      void api.history(search, filter, limit, page * limit, controller.signal).then((result) => {
        if (controller.signal.aborted) return;
        if (page > 0 && result.rows.length === 0) setPage(Math.max(0, Math.ceil(result.total / limit) - 1));
        else setResult(result);
        setError(false);
      }).catch(() => { if (!controller.signal.aborted) setError(true); });
    }, 150);
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [search, filter, page, limit, version]);

  async function action() {
    if (busy) return;
    setBusy(true);
    try {
      if (deleting) {
        await api.remove(deleting.id);
        notify('History entry deleted.', 'success');
      } else if (optOut !== undefined) {
        await api.optOut(optOut.trim());
        notify('Recipient opt-out recorded.', 'success');
      }
      setDeleting(undefined);
      setOptOut(undefined);
      refresh();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not complete the action.', 'error');
    } finally { setBusy(false); }
  }

  return <section className="card history" aria-labelledby="history-title">
    <div className="card-heading history-heading">
      <span className="section-icon"><HistoryIcon size={19} /></span>
      <div><h2 id="history-title">{full ? 'Message history' : 'Recent messages'}</h2><p>Review submissions and WhatsApp delivery updates.</p></div>
      {full && <button className="button subtle small" onClick={() => setOptOut('')}><ShieldBan size={15} />Record opt-out</button>}
    </div>
    <div className="history-controls">
      <label className="search"><Search size={17} /><input aria-label="Search history" placeholder="Search number or message" maxLength={200}
        value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} /></label>
      <select aria-label="Filter by delivery status" value={filter} onChange={(event) => { setFilter(event.target.value as MessageStatus | ''); setPage(0); }}>
        <option value="">All statuses</option>{messageStatuses.map((status) => <option key={status} value={status}>{labels[status]}</option>)}
      </select>
    </div>
    {error ? <div className="empty-history"><p>Message history is unavailable.</p><button className="button subtle small" onClick={refresh}>Retry</button></div>
      : !result ? <div className="history-loading" aria-label="Loading history" role="status"><span /><span /><span /></div>
      : result.rows.length === 0 ? <div className="empty-history">
        <span className="section-icon"><HistoryIcon size={20} /></span>
        <strong>{search || filter ? 'No matching messages' : 'No messages yet'}</strong>
        <p>{search || filter ? 'Try another search or status.' : 'Messages you submit will appear here.'}</p>
      </div> : <>
        <div className="table-scroll"><table>
          <thead><tr><th>Recipient</th><th>Message</th><th>Submitted</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{result.rows.map((row) => <tr key={row.id}>
            <td className="recipient">{row.recipient}</td>
            <td className="history-message">{row.content && <details><summary>{row.content}</summary><p>{row.content}</p></details>}
              {row.attachment && <span className="listed-file"><FileText size={14} />{row.attachment.name} · {sizeLabel(row.attachment.size)}</span>}
              {full && row.messageId && <small className="message-id">ID {row.messageId}</small>}
            </td>
            <td><time dateTime={row.submittedAt}>{timestamp.format(new Date(row.submittedAt))}</time></td>
            <td><DeliveryBadge status={row.status} />{row.failureReason && <small className="reason">{row.failureReason}</small>}</td>
            <td><div className="row-actions">
              <button className="icon-button" title="Record recipient opt-out" aria-label={`Record opt-out for ${row.recipient}`} onClick={() => setOptOut(row.recipient)}><ShieldBan size={15} /></button>
              <button className="icon-button" title="Delete local history entry" aria-label={`Delete entry for ${row.recipient}`} disabled={row.status === 'submitting'}
                onClick={() => setDeleting(row)}><Trash2 size={15} /></button>
            </div></td>
          </tr>)}</tbody>
        </table></div>
        <div className="pagination"><span>{page * limit + 1}–{Math.min((page + 1) * limit, result.total)} of {result.total}</span>
          <button className="icon-button" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={18} /></button>
          <button className="icon-button" aria-label="Next page" disabled={(page + 1) * limit >= result.total} onClick={() => setPage(page + 1)}><ChevronRight size={18} /></button>
        </div>
      </>}
    {deleting && <Modal title="Delete history entry?" close={() => { if (!busy) setDeleting(undefined); }}>
      <p className="modal-copy">Remove the local record for <strong>{deleting.recipient}</strong>. The WhatsApp conversation keeps its own copy.</p>
      <div className="modal-actions"><button className="button subtle" disabled={busy} onClick={() => setDeleting(undefined)}>Cancel</button>
        <button className="button danger" disabled={busy} onClick={() => void action()}>Delete entry</button></div>
    </Modal>}
    {optOut !== undefined && <Modal title="Record recipient opt-out" close={() => { if (!busy) setOptOut(undefined); }}>
      <form onSubmit={(event) => { event.preventDefault(); void action(); }}>
        <p className="modal-copy">Relay will block future messages to this number.</p>
        <label htmlFor="opt-out-number">International phone number</label>
        <input id="opt-out-number" type="tel" placeholder="+91 98765 43210" required maxLength={40} value={optOut}
          onChange={(event) => setOptOut(event.target.value)} disabled={busy} />
        <div className="modal-actions"><button className="button subtle" type="button" disabled={busy} onClick={() => setOptOut(undefined)}>Cancel</button>
          <button className="button primary" disabled={busy}>Record opt-out</button></div>
      </form>
    </Modal>}
  </section>;
}
