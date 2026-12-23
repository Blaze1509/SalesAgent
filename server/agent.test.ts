import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { test } from 'node:test';
import { io } from 'socket.io-client';
import { maxAttachmentBytes } from '../shared/contracts.js';
import { createApp } from './app.js';
import { host, port } from './config.js';
import { MessageService } from './message-service.js';
import { MessageRepository } from './repository.js';
import { attachSocket } from './socket.js';
import { MockClient } from './test-fixtures.js';
import { normalizePhone } from './validators.js';
import { WhatsAppManager } from './whatsapp.js';

const recipient = '+919876543210';

function setup(path = ':memory:', factory?: () => MockClient) {
  const repo = new MessageRepository(path);
  const client = new MockClient();
  const whatsapp = new WhatsAppManager(factory ?? (() => client), repo.isRestricted());
  const messages = new MessageService(repo, whatsapp);
  return { repo, client, whatsapp, messages, async close() { await whatsapp.shutdown(); await messages.drain(); repo.close(); } };
}

test('updates expired QR codes, authenticates, disconnects, reconnects and logs out', async (t) => {
  const system = setup();
  t.after(() => system.close());
  const { whatsapp, client } = system;
  assert.equal((await whatsapp.connect()).status, 'starting');
  const qr = (value: string) => new Promise<string>((resolve) => {
    const listener = (state: ReturnType<typeof whatsapp.snapshot>) => {
      if (state.qr) { whatsapp.off('connection', listener); resolve(state.qr); }
    };
    whatsapp.on('connection', listener);
    client.emit('qr', value);
  });
  const first = await qr('mock-link-1');
  assert.match(first, /^data:image\/png;base64,/);
  assert.notEqual(await qr('mock-link-2'), first);
  client.emit('authenticated');
  assert.deepEqual(whatsapp.snapshot(), { status: 'authenticating' });
  client.emit('ready');
  assert.equal(whatsapp.snapshot().status, 'ready');
  client.emit('change_state', 'TIMEOUT');
  assert.equal(whatsapp.snapshot().status, 'authenticating');
  client.emit('change_state', 'CONNECTED');
  assert.equal(whatsapp.snapshot().status, 'ready');
  client.emit('disconnected', 'Max qrcode retries reached');
  assert.match(whatsapp.snapshot().detail!, /expired/);
  await whatsapp.connect(true);
  client.emit('auth_failure', 'private payload');
  assert.equal(whatsapp.snapshot().status, 'failed');
  assert.doesNotMatch(JSON.stringify(whatsapp.snapshot()), /private payload/);
  await whatsapp.connect(true);
  client.emit('ready');
  assert.equal((await whatsapp.logout()).status, 'offline');
  assert.equal(client.loggedOut, 1);
});

test('restores a mocked linked profile and SQLite history after restart', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'relay-test-'));
  const opened: { system?: ReturnType<typeof setup> } = {};
  t.after(async () => {
    await opened.system?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const db = join(directory, 'history.db');
  const session = join(directory, 'mock-profile');
  const first = setup(db);
  opened.system = first;
  await first.whatsapp.connect();
  first.client.emit('ready');
  const row = await first.messages.submit(randomUUID(), recipient, 'Persist this', null);
  const interruptedId = randomUUID();
  first.repo.claim(interruptedId, 'interrupted', recipient, 'Interrupted submission', null);
  await writeFile(session, 'linked');
  await first.close();
  opened.system = undefined;

  const resumed = new MockClient();
  resumed.initializeHook = async () => {
    if ((await readFile(session, 'utf8')) === 'linked') resumed.emit('ready');
  };
  const second = setup(db, () => resumed);
  opened.system = second;
  const ready = new Promise<void>((resolve) => second.whatsapp.on('connection', ({ status }) => { if (status === 'ready') resolve(); }));
  await second.whatsapp.connect();
  await ready;
  assert.deepEqual(second.repo.get(row.id), row);
  assert.equal(second.repo.get(interruptedId)?.status, 'unknown');
  assert.equal(resumed.sent.length, 0);
});

test('normalizes valid numbers and rejects invalid numbers and mixed content', () => {
  assert.equal(normalizePhone('+91 98765-43210'), recipient);
  assert.equal(normalizePhone('+1 (202) 555-0143'), '+12025550143');
  for (const value of ['9876543210', '+91123', '+1 000 555 0143', '+91 9876543210 ext 12', 'call +919876543210']) {
    assert.throws(() => normalizePhone(value), /valid international/);
  }
});

test('deduplicates concurrent and deleted submissions and preserves multiline content', async (t) => {
  const system = setup();
  t.after(() => system.close());
  const { whatsapp, client, messages } = system;
  const id = randomUUID();
  const content = 'Hello 👋\nhttps://example.com\n';
  await assert.rejects(messages.submit(id, recipient, content, null), /Connect WhatsApp/);
  await whatsapp.connect();
  client.emit('ready');
  const [one, two] = await Promise.all([messages.submit(id, recipient, content, null), messages.submit(id, recipient, content, null)]);
  assert.equal(one.id, two.id);
  assert.equal(client.sent.length, 1);
  assert.equal(client.sent[0].content, content);
  assert.equal(one.status, 'pending');
  await assert.rejects(messages.submit(randomUUID(), recipient, content, null), /identical/);
  await assert.rejects(messages.submit(id, recipient, 'different', null), /already used/);
  messages.delete(id);
  await assert.rejects(messages.submit(id, recipient, content, null), /history has been deleted/);
});

test('applies acknowledgements in order and distinguishes failed from unconfirmed submission', async (t) => {
  const system = setup();
  t.after(() => system.close());
  const { whatsapp, client, repo, messages } = system;
  await whatsapp.connect();
  client.emit('ready');
  client.earlyAck = 2;
  const row = await messages.submit(randomUUID(), recipient, 'Early acknowledgement', null);
  assert.equal(row.status, 'delivered');
  client.emitAck(row.messageId!, 0);
  client.emitAck(row.messageId!, -1);
  client.emitAck(row.messageId!, 3, false);
  assert.equal(repo.get(row.id)?.status, 'delivered');
  client.emitAck(row.messageId!, 3);
  assert.equal(repo.get(row.id)?.status, 'read');
  client.earlyAck = undefined;
  client.ack = 1;
  const sent = await messages.submit(randomUUID(), recipient, 'Server acknowledgement', null);
  assert.equal(sent.status, 'sent');
  client.emitAck(sent.messageId!, -1);
  assert.equal(repo.get(sent.id)?.status, 'failed');
  client.registered = false;
  const rejected = await messages.submit(randomUUID(), recipient, 'Check availability', null);
  assert.equal(rejected.status, 'failed');
  assert.match(rejected.failureReason!, /not registered/);
  client.registered = true;
  client.errorOnSend = true;
  const unknown = await messages.submit(randomUUID(), recipient, 'Interrupted send', null);
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.messageId, null);
});

test('blocks opt-outs and records WhatsApp restrictions across manager restarts', async (t) => {
  const system = setup();
  t.after(() => system.close());
  const { whatsapp, client, repo, messages } = system;
  await whatsapp.connect();
  client.emit('ready');
  client.emit('message', { from: '12345@lid', body: ' STOP ' });
  await tick();
  await assert.rejects(messages.submit(randomUUID(), recipient, 'Opted out', null), /opted out/);
  client.emit('change_state', 'TOS_BLOCK');
  assert.equal(repo.isRestricted(), true);
  const restart = new WhatsAppManager(() => { throw new Error('should never instantiate'); }, repo.isRestricted());
  assert.equal((await restart.connect(true)).status, 'restricted');
  assert.throws(() => restart.readyClient(), /Connect WhatsApp/);
  assert.equal(client.sent.length, 0);
});

test('REST and Socket.IO integrate with validation, multipart uploads and local-only access', { timeout: 20_000 }, async (t) => {
  const system = setup();
  const { whatsapp, client, repo, messages } = system;
  const server = createServer(createApp(whatsapp, messages, repo));
  const sockets = attachSocket(server, whatsapp, messages);
  server.listen(port, host);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { 'X-Relay-Request': '1' };
  const socket = io(base, { transports: ['websocket'] });
  t.after(async () => {
    socket.disconnect();
    await sockets.close();
    await system.close();
  });
  const initial = await new Promise<{ status: string }>((resolve, reject) => {
    socket.once('connection:status', resolve);
    socket.once('connect_error', reject);
  });
  assert.equal(initial.status, 'offline');
  assert.equal((await fetch(base + '/api/health', { headers })).status, 200);
  assert.equal((await fetch(base + '/api/health', { headers: { ...headers, Origin: 'https://foreign.invalid' } })).status, 403);
  assert.equal((await fetch(base + '/api/connection/connect', { method: 'POST' })).status, 403);
  await fetch(base + '/api/connection/connect', { method: 'POST', headers });
  const state = new Promise<string>((resolve) => socket.on('connection:status', (state) => { if (state.status === 'ready') resolve(state.status); }));
  client.emit('ready');
  assert.equal(await state, 'ready');

  const post = (text: string, file?: File, consent = 'true', confirmed = 'true') => {
    const form = new FormData();
    for (const [key, value] of Object.entries({ id: randomUUID(), message: text, recipient, consent, confirmed })) form.set(key, value);
    if (file) form.set('attachment', file);
    return fetch(base + '/api/messages', { method: 'POST', body: form, headers });
  };
  assert.equal((await post(' ', undefined)).status, 400);
  assert.equal((await post('one', undefined, 'false')).status, 400);
  assert.equal((await post('two', undefined, 'true', 'false')).status, 400);
  assert.equal((await post('fake', new File(['not PDF'], 'example.pdf', { type: 'application/pdf' }))).status, 415);
  assert.equal((await post('large', new File([new Uint8Array(maxAttachmentBytes + 1)], 'notes.txt'))).status, 413);

  const changed = new Promise<string>((resolve) => socket.on('history:changed', (row) => { if (row.status === 'delivered') resolve(row.id); }));
  const response = await post('', new File(['Valid UTF-8 notes'], 'notes.txt'));
  assert.equal(response.status, 200);
  const row = await response.json();
  assert.equal(row.attachment.mime, 'text/plain');
  assert.equal(row.status, 'pending');
  client.emitAck(row.messageId, 2);
  assert.equal(await changed, row.id);
  const history = await fetch(base + '/api/messages?q=notes&status=delivered', { headers }).then((result) => result.json());
  assert.equal(history.total, 1);
  assert.equal(history.rows[0].id, row.id);
  assert.equal((await fetch(base + '/api/messages/' + row.id, { method: 'DELETE', headers })).status, 204);
  assert.equal(repo.get(row.id), undefined);
  assert.equal((await post('rate limited')).status, 429);
});

