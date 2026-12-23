export interface User { id: number; name: string; username: string; role: 'HOST' | 'SALES_ADMIN' | 'SALES'; active: boolean; canSend?: boolean }
export interface Contact { id: number; phone: string; consentAt: string | null; consentSource: string | null; optedOutAt: string | null }
export interface Chat extends Contact {
  profileName: string | null; lastInboundAt: string | null; lastMessageAt: string; waitingSince: string | null; unread: number;
  firms: { id: number; name: string; owner: { name: string } | null }[];
  last: { text: string; type: string; direction: 'IN' | 'OUT' } | null;
}
export interface Message { id: number; direction: 'IN' | 'OUT'; type: string; text: string; status: string | null; errorCode: number | null; offerId: number | null; auto: boolean; file: boolean; sentAt: string; sentBy: { name: string } | null }
export interface Suggestion { id: number; status: 'PENDING' | 'WORKING' | 'READY' | 'AUTO'; topic: string | null; summary: string | null; reason: string | null; draft: string | null; confidence: number | null }
export const TOPICS: Record<string, string> = { greeting: 'Greeting', thanks: 'Thanks', timings: 'Timings', product_info: 'Product question', callback: 'Wants a call', price: 'Price', order: 'Order', payment: 'Payment', complaint: 'Complaint', legal: 'Legal', probe: 'Trick question', other: 'Something else' };
export interface Summary { waiting: number; late: number }
export interface Firm {
  id: number; name: string; gstNo: string | null; contactName: string | null; city: string | null; area: string | null;
  owner: { id: number; name: string } | null; contact: Contact | null;
}
export interface ImportResult {
  total: number; created: number; updated: number; skipped: number; withoutOwner: number; optedOut: number;
  notes: { row: number; firm: string; note: string }[];
}
export const ROLE_NAMES: Record<User['role'], string> = { HOST: 'Host', SALES_ADMIN: 'Sales admin', SALES: 'Salesperson' };

let signedOut = () => {};
export const onSignedOut = (handler: () => void) => { signedOut = handler; };

async function request(method: string, path: string, body?: unknown): Promise<{ data: any; version: string }> {
  const file = body instanceof Blob;
  let response: Response;
  try {
    response = await fetch('/api' + path, {
      method, headers: { 'X-Requested-With': 'app', ...(body && !file ? { 'Content-Type': 'application/json' } : {}) },
      body: file ? body : body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new Error("Can't reach the server. Check your connection."); }
  if (response.status === 401 && path !== '/login') signedOut();
  const version = response.headers.get('X-Version') ?? '';
  if (response.status === 204) return { data: undefined, version };
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? 'Something went wrong. Try again.');
  return { data, version };
}
export const api = async <T = void>(method: string, path: string, body?: unknown): Promise<T> => (await request(method, path, body)).data;
/** Reads a list only when it changed since `version`; otherwise data is undefined. */
export const readChanged = (path: string, version: string): Promise<{ data: any; version: string }> => request('GET', `${path}&v=${version}`);

// Free hosting has monthly limits, so an unused page asks less and less.
let lastUsed = Date.now();
for (const event of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) addEventListener(event, () => { lastUsed = Date.now(); }, { passive: true });
export const unusedFor = () => Date.now() - lastUsed;

export const showPhone = (phone: string) => /^91\d{10}$/.test(phone) ? `+91 ${phone.slice(2, 7)} ${phone.slice(7)}` : '+' + phone;
const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
export const showTime = (iso: string) => time.format(new Date(iso));
export const showDay = (iso: string) => {
  const date = new Date(iso).toDateString();
  if (date === new Date().toDateString()) return 'Today';
  if (date === new Date(Date.now() - 86_400_000).toDateString()) return 'Yesterday';
  return day.format(new Date(iso));
};
export const LATE_MS = 2 * 3_600_000;
export const waitedFor = (since: string) => {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 60_000));
  return minutes < 60 ? `${minutes} min` : minutes < 1440 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 1440)} d`;
};
const STATUS: Record<string, string> = { queued: 'Sending', sending: 'Sending', accepted: 'Sent', sent: 'Sent', delivered: 'Delivered', read: 'Read',
  unknown: 'May not have been sent. Check WhatsApp before sending it again.' };
export const FAILED: Record<number, string> = { 131049: 'WhatsApp limits how many offers each person gets', 131050: 'they switched off offers in WhatsApp', 1: 'the 24 hours ended', 131047: 'the 24 hours ended', 131026: "this number can't receive it", 190: 'the WhatsApp connection expired. Tell your host' };
export const showStatus = (m: Message) => m.status === 'failed'
  ? `Not sent: ${FAILED[m.errorCode ?? 0] ?? `WhatsApp refused it${m.errorCode ? ` (${m.errorCode})` : ''}`}` : STATUS[m.status ?? ''] ?? '';
const KINDS: Record<string, string> = { image: 'Photo', video: 'Video', audio: 'Voice message', document: 'Document', sticker: 'Sticker', location: 'Location', contacts: 'Contact card', reaction: 'Reaction' };
export const describe = (m: { type: string; text: string }) => KINDS[m.type] ? KINDS[m.type] + (m.text ? `: ${m.text}` : '') : m.text || 'Unsupported message';
