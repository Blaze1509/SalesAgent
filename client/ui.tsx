import { useEffect, useRef, type ReactNode } from 'react';
import { Check, CheckCheck, CircleAlert, Clock3, LoaderCircle, X } from 'lucide-react';
import type { ConnectionStatus, MessageStatus } from '../shared/contracts.js';

const states = {
  offline: 'Disconnected', starting: 'Starting', qr: 'Awaiting scan', authenticating: 'Linking account',
  ready: 'Connected', failed: 'Connection failed', restricted: 'Restricted',
};
export const labels: Record<MessageStatus, string> = {
  submitting: 'Submitting', pending: 'Awaiting WhatsApp', sent: 'Sent', delivered: 'Delivered',
  read: 'Read', failed: 'Failed', unknown: 'Unconfirmed',
};
export function ConnectionBadge({ status }: { status: ConnectionStatus }) {
  return <span className={`badge connection-badge ${status}`}><span className="status-dot" />{states[status]}</span>;
}
export function DeliveryBadge({ status }: { status: MessageStatus }) {
  const Icon = status === 'submitting' ? LoaderCircle : status === 'sent' ? Check :
    status === 'read' || status === 'delivered' ? CheckCheck : status === 'failed' || status === 'unknown' ? CircleAlert : Clock3;
  return <span className={`badge delivery ${status}`}><Icon size={13} className={status === 'submitting' ? 'spin' : ''} />{labels[status]}</span>;
}
export function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} className="modal" aria-label={title} onCancel={(event) => { event.preventDefault(); close(); }}>
    <div className="modal-heading"><h2>{title}</h2><button className="icon-button" type="button" aria-label="Close" onClick={close}><X size={19} /></button></div>
    {children}
  </dialog>;
}

export function sizeLabel(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
