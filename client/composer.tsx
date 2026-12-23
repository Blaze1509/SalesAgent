import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, FileText, LoaderCircle, MessageCircle, Paperclip, Send, X } from 'lucide-react';
import { getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/max';
import { attachmentExtensions, maxAttachmentBytes, maxMessageLength, type MessageRecord } from '../shared/contracts.js';
import { api, ApiError } from './api.js';
import { Modal, sizeLabel } from './ui.js';

const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const countries = getCountries().map((code) => ({ code, label: regions.of(code) ?? code, dialing: getCountryCallingCode(code) }))
  .sort((a, b) => a.label.localeCompare(b.label));
const extensions = attachmentExtensions.replaceAll('.', '').split(',');

function Preview({ message, file }: { message: string; file: File | null }) {
  const [image, setImage] = useState<string>();
  useEffect(() => {
    if (!file || !/^image\/(jpeg|png|webp|gif)$/.test(file.type)) return;
    const url = URL.createObjectURL(file);
    setImage(url);
    return () => { URL.revokeObjectURL(url); setImage(undefined); };
  }, [file]);
  return <div className="preview-surface">
    {message.trim() || file ? <div className="bubble">
      {file && <div className="bubble-file">{image ? <img src={image} alt={file.name} /> : <><FileText size={16} /><span>{file.name}</span></>}</div>}
      {message.trim() && <p>{message}</p>}
    </div> : <div className="empty-preview"><span><MessageCircle size={19} /></span>Your message preview appears here</div>}
  </div>;
}

export function Composer({ ready, notify, refresh }: {
  ready: boolean; notify: (text: string, kind?: 'error' | 'success') => void; refresh: () => void;
}) {
  const [country, setCountry] = useState<CountryCode>('IN');
  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [confirmation, setConfirmation] = useState<string>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const submissionId = useRef<string | undefined>(undefined);
  const fileInput = useRef<HTMLInputElement>(null);
  const selected = countries.find(({ code }) => code === country)!;

  function edit() {
    submissionId.current = undefined;
    setError('');
  }

  function pickFile(incoming?: File) {
    if (!incoming) return;
    const extension = incoming.name.split('.').pop()?.toLowerCase() ?? '';
    edit();
    if (!extensions.includes(extension) || incoming.size < 1 || incoming.size > maxAttachmentBytes) {
      setError('Choose a supported attachment between 1 byte and 16 MB.');
      return;
    }
    setFile(incoming);
  }

  function review(event: FormEvent) {
    event.preventDefault();
    if (!ready || !consent || inFlight.current) return;
    const value = phone.trim();
    const parsed = /^[\d ()-]+$/.test(value) && parsePhoneNumberFromString(value, { defaultCountry: country, extract: false });
    if (!parsed || !parsed.isValid() || parsed.countryCallingCode !== selected.dialing) {
      setError('Enter a valid phone number for the selected country code.');
      return;
    }
    if (!message.trim() && !file) {
      setError('Enter a message or attach a file.');
      return;
    }
    setError('');
    setConfirmation(parsed.number);
  }

  async function send() {
    if (!confirmation || !ready || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError('');
    const body = new FormData();
    submissionId.current ??= crypto.randomUUID();
    for (const [key, value] of Object.entries({
      id: submissionId.current, recipient: confirmation, message, consent: 'true', confirmed: 'true',
    })) body.append(key, value);
    if (file) body.append('attachment', file);
    try {
      const row: MessageRecord = await api.send(body);
      if (row.failureReason) {
        setError(row.failureReason);
        notify(row.failureReason, 'error');
        if (row.status === 'failed') submissionId.current = undefined;
      } else {
        setPhone('');
        setMessage('');
        setFile(null);
        setConsent(false);
        submissionId.current = undefined;
        notify(row.status === 'submitting' ? 'Message submission is already in progress.' : 'Message submitted. Track its status in history.', 'success');
      }
    } catch (error) {
      const detail = error instanceof ApiError ? error.message : 'The service did not respond. Check history before attempting to send again.';
      setError(detail);
      notify(detail, 'error');
    } finally {
      setConfirmation(undefined);
      setSending(false);
      inFlight.current = false;
      refresh();
    }
  }

  return <section className="card composer" aria-labelledby="composer-title">
    <div className="card-heading">
      <span className="section-icon"><Send size={19} /></span>
      <div><h2 id="composer-title">New message</h2><p>Send a message from your linked account.</p></div>
    </div>
    <form onSubmit={review}>
      <fieldset disabled={sending}>
        <label htmlFor="phone">Recipient phone number</label>
        <div className="number-group">
          <select aria-label="Country calling code" value={country} onChange={(event) => { edit(); setCountry(event.target.value as CountryCode); setConsent(false); }}>
            {countries.map(({ code, label, dialing }) => <option key={code} value={code}>{code} +{dialing} · {label}</option>)}
          </select>
          <input id="phone" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="Enter phone number" maxLength={32}
            value={phone} onChange={(event) => { edit(); setPhone(event.target.value); setConsent(false); }} />
        </div>
        <div className="message-label"><label htmlFor="message">Message</label><span>{message.length.toLocaleString()} / {maxMessageLength.toLocaleString()}</span></div>
        <textarea id="message" placeholder="Write a message…" rows={4} maxLength={maxMessageLength} value={message}
          onChange={(event) => { edit(); setMessage(event.target.value); }} />
        <input type="file" hidden ref={fileInput} accept={attachmentExtensions} onChange={(event) => {
          pickFile(event.target.files?.[0]); event.target.value = '';
        }} />
        <div className="attachment-row">
          <button type="button" className="button subtle small" onClick={() => fileInput.current?.click()}><Paperclip size={15} />{file ? 'Replace file' : 'Attach file'}</button>
          {file ? <div className="file-chip"><FileText size={15} /><span>{file.name} · {sizeLabel(file.size)}</span>
            <button type="button" className="icon-button" aria-label="Remove attachment" onClick={() => { edit(); setFile(null); }}><X size={15} /></button>
          </div> : <span className="hint">Images, videos, documents or audio · 16 MB max</span>}
        </div>
        <div className="preview-label">Message preview</div>
        <Preview message={message} file={file} />
        <label className="consent"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
          <span>I confirm this recipient has agreed to receive this message.</span>
        </label>
        {error && <p className="inline-error" role="alert">{error}</p>}
        <div className="form-footer">
          <span className="hint">{!ready ? 'Connect WhatsApp to enable sending.' : ''}</span>
          <button type="submit" className="button primary" disabled={!ready || !consent}>
            {sending ? <LoaderCircle size={17} className="spin" /> : <ArrowUpRight size={17} />}Send message
          </button>
        </div>
      </fieldset>
    </form>
    {confirmation && <Modal title="Confirm message" close={() => { if (!sending) setConfirmation(undefined); }}>
      <p className="modal-copy">Send this message to <strong>{confirmation}</strong>?</p>
      <Preview message={message} file={file} />
      {!ready && <p className="inline-error">WhatsApp disconnected. Reconnect before sending.</p>}
      <div className="modal-actions">
        <button className="button subtle" disabled={sending} onClick={() => setConfirmation(undefined)}>Cancel</button>
        <button className="button primary" disabled={sending || !ready} onClick={() => void send()}>
          {sending ? <LoaderCircle size={17} className="spin" /> : <Send size={17} />}{sending ? 'Submitting…' : 'Confirm and send'}
        </button>
      </div>
    </Modal>}
  </section>;
}
