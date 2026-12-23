import { useEffect, useRef, type ReactNode } from 'react';
import type { Contact } from './api';

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header><h2>{title}</h2><button type="button" className="quiet" onClick={onClose}>Close</button></header>
      {children}
    </dialog>
  );
}

export function Consent({ contact }: { contact: Contact | null }) {
  const [kind, label] = !contact ? ['none', 'No number'] : contact.optedOutAt ? ['stop', 'Opted out'] : contact.consentAt ? ['ok', 'Agreed'] : ['wait', 'Not asked'];
  return <span className={`state ${kind}`}>{label}</span>;
}
export const Problem = ({ text }: { text: string }) => text ? <p className="problem" role="alert">{text}</p> : null;
