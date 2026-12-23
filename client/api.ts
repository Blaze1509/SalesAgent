import type { Connection, MessageRecord, MessageStatus } from '../shared/contracts.js';

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch('/api' + path, {
    ...options,
    headers: { 'X-Relay-Request': '1', ...options.headers },
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new ApiError(result.error ?? 'The local service is unavailable.', response.status);
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}

export const api = {
  connection: (action: 'connect' | 'reconnect' | 'logout') => request<Connection>('/connection/' + action, { method: 'POST' }),
  status: () => request<Connection>('/connection'),
  send: (body: FormData) => request<MessageRecord>('/messages', { method: 'POST', body }),
  history: (search: string, status: MessageStatus | '', limit: number, offset: number, signal: AbortSignal) => {
    const params = new URLSearchParams({ q: search, limit: String(limit), offset: String(offset) });
    if (status) params.set('status', status);
    return request<{ rows: MessageRecord[]; total: number }>('/messages?' + params, { signal });
  },
  remove: (id: string) => request<void>('/messages/' + id, { method: 'DELETE' }),
  optOut: (recipient: string) => request<void>('/opt-outs', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipient }),
  }),
};
