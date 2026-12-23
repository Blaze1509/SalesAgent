import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createFirstHost } from '../src/auth.js';
import { createQueue } from '../src/queue.js';
import { createSender } from '../src/sender.js';
import { sign } from '../src/webhook.js';
import { meta, setup } from './helper.js';

let t: Awaited<ReturnType<typeof setup>>;
type Client = Awaited<ReturnType<typeof t.login>>;
let host: Client, asha: Client, ravi: Client;
let n = 0;
before(async () => {
    t = await setup();
    await t.user('owner', 'HOST'); await t.user('asha', 'SALES'); await t.user('ravi', 'SALES');
    [host, asha, ravi] = await Promise.all(['owner', 'asha', 'ravi'].map(t.login)) as [Client, Client, Client];
});
after(() => t.close());

const deliver = async (value: object) => {
    const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '222', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '111' }, ...value } }] }] });
    assert.equal((await fetch(t.base + '/webhook', { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': sign(raw, meta.appSecret) } })).status, 200);
};
const inbound = (phone: string, body: string, agoSeconds = 0) => deliver({ messages: [{ from: phone, id: `in${++n}`, timestamp: String(Math.floor(Date.now() / 1000) - agoSeconds), type: 'text', text: { body } }] });
const chat = async (hours = 0) => {
    const phone = `9198${String(++n).padStart(8, '0')}`;
    await inbound(phone, 'price?', hours * 3600 + 5);
    return t.prisma.contact.findUniqueOrThrow({ where: { phone } });
};
const contact = (id: number) => t.prisma.contact.findUniqueOrThrow({ where: { id } });
const last = (contactId: number) => t.prisma.message.findFirstOrThrow({ where: { contactId, direction: 'OUT' }, orderBy: { id: 'desc' } });
const key = () => `client-key-${String(++n).padStart(8, '0')}`;
const reply = (who: Client, id: number, text = 'Hello', clientKey = key()) => who('POST', `/chats/${id}/messages`, { text, clientKey });
/** A fake WhatsApp. It records each request and answers as told. */
const whatsapp = (answer: (body: any) => Response | Promise<Response> = () => Response.json({ messages: [{ id: `wamid.${++n}` }] })) => {
    const sent: { url: string; auth: string; body: any }[] = [];
    const send = (async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        sent.push({ url, auth: new Headers(init.headers).get('authorization')!, body });
        return answer(body);
    }) as unknown as typeof fetch;
    return { sent, drain: () => createSender(t.prisma, meta, send).drain() };
};

test('a reply is sent once, to the right number, and ends the wait', async () => {
    const c = await chat();
    assert.ok(c.waitingSince);
    const same = key();
    const results = await Promise.all(Array.from({ length: 5 }, () => reply(host, c.id, 'Best price: ₹85,000 😊', same)));
    assert.deepEqual(results.map((r) => r.status), [202, 202, 202, 202, 202]);
    assert.equal((await contact(c.id)).waitingSince, null);
    const wa = whatsapp();
    await Promise.all([wa.drain(), wa.drain()]);
    assert.equal(wa.sent.length, 1);
    assert.equal(wa.sent[0]!.url, 'https://graph.facebook.com/v27.0/111/messages');
    assert.equal(wa.sent[0]!.auth, 'Bearer test-token');
    assert.equal(wa.sent[0]!.body.to, c.phone);
    assert.equal(wa.sent[0]!.body.text.body, 'Best price: ₹85,000 😊');
    const message = await last(c.id);
    assert.equal(message.status, 'accepted');
    await deliver({ statuses: [{ id: message.waId, status: 'delivered' }] });
    const page = await host('GET', `/chats/${c.id}/messages`);
    assert.deepEqual([page.body.messages[1].status, page.body.messages[1].sentBy.name], ['delivered', 'owner']);
    await wa.drain();
    assert.equal(wa.sent.length, 1);
});

test('replies are refused after 24 hours, when empty or too long, and in other people\'s chats', async () => {
    const old = await chat(25), open = await chat();
    assert.equal((await reply(host, old.id)).status, 409);
    assert.equal((await reply(host, open.id, '  ')).status, 400);
    assert.equal((await reply(host, open.id, 'x'.repeat(4097))).status, 400);
    assert.equal((await reply(host, open.id, 'hi', 'short')).status, 400);
    const ashaUser = await t.prisma.user.findUniqueOrThrow({ where: { username: 'asha' } });
    await t.prisma.firm.create({ data: { name: 'Owned', ownerId: ashaUser.id, contactId: open.id } });
    assert.equal((await reply(ravi, open.id)).status, 404);
    assert.equal((await ravi('POST', `/chats/${open.id}/done`)).status, 404);
    assert.equal((await reply(asha, open.id)).status, 202);
    assert.equal(await t.prisma.message.count({ where: { contactId: { in: [old.id, open.id] }, direction: 'OUT' } }), 1);
    await whatsapp().drain();
});

test('a reply still queued when the 24 hours end is not sent', async () => {
    const c = await chat();
    await reply(host, c.id);
    await t.prisma.contact.update({ where: { id: c.id }, data: { lastInboundAt: new Date(Date.now() - 25 * 3_600_000) } });
    const wa = whatsapp();
    await wa.drain();
    assert.equal(wa.sent.length, 0);
    assert.deepEqual([(await last(c.id)).status, (await last(c.id)).errorCode], ['failed', 1]);
});

test('a refused reply puts the client back in the waiting list', async () => {
    const c = await chat();
    await reply(host, c.id);
    await whatsapp(() => Response.json({ error: { code: 131047 } }, { status: 400 })).drain();
    assert.deepEqual([(await last(c.id)).status, (await last(c.id)).errorCode], ['failed', 131047]);
    assert.ok((await contact(c.id)).waitingSince);
});

test('a reply that may have gone out is never sent again', async () => {
    for (const answer of [() => { throw new Error('timeout'); }, () => new Response('', { status: 503 }), () => Response.json({})]) {
        const c = await chat();
        await reply(host, c.id);
        await whatsapp(answer).drain();
        assert.equal((await last(c.id)).status, 'unknown');
        assert.ok((await contact(c.id)).waitingSince);
    }
    const c = await chat();
    await reply(host, c.id);
    await t.prisma.$executeRaw`update "Message" set status = 'sending', "updatedAt" = now() - interval '5 minutes' where "contactId" = ${c.id} and direction = 'OUT'`;
    const wa = whatsapp();
    await wa.drain();
    assert.equal(wa.sent.length, 0);
    assert.equal((await last(c.id)).status, 'unknown');
});

test('a reply refused for speed is tried again later', async () => {
    const c = await chat();
    await reply(host, c.id);
    await whatsapp(() => new Response('{}', { status: 429 })).drain();
    const wa = whatsapp();
    await wa.drain();
    assert.equal(wa.sent.length, 0);
    await t.prisma.message.updateMany({ where: { contactId: c.id }, data: { nextAttemptAt: new Date() } });
    await wa.drain();
    assert.equal(wa.sent.length, 1);
    assert.equal((await last(c.id)).status, 'accepted');
});

test('a delivery update that arrives before the send request returns is kept', async () => {
    const c = await chat();
    await reply(host, c.id);
    await whatsapp(async (body) => {
        await deliver({ statuses: [{ id: 'wamid.early', status: 'delivered', biz_opaque_callback_data: body.biz_opaque_callback_data }] });
        return Response.json({ messages: [{ id: 'wamid.early' }] });
    }).drain();
    assert.deepEqual([(await last(c.id)).status, (await last(c.id)).waId], ['delivered', 'wamid.early']);
});

test('waiting starts with the first unanswered message, is late after 2 hours and can be cleared', async () => {
    const start = (await host('GET', '/chats/summary')).body;
    const c = await chat(3);
    const since = (await contact(c.id)).waitingSince!.getTime();
    await inbound(c.phone, 'hello?');
    assert.equal((await contact(c.id)).waitingSince!.getTime(), since);
    const now = (await host('GET', '/chats/summary')).body;
    assert.deepEqual([now.waiting - start.waiting, now.late - start.late], [1, 1]);
    const waits = (await host('GET', '/chats?filter=waiting')).body.map((chat: any) => Date.parse(chat.waitingSince));
    assert.ok(waits.includes(since));
    assert.deepEqual(waits, waits.toSorted((a: number, b: number) => a - b));
    assert.equal((await ravi('GET', '/chats/summary')).body.waiting, 0);
    assert.equal((await host('POST', `/chats/${c.id}/done`)).status, 204);
    assert.equal((await contact(c.id)).waitingSince, null);
    await inbound(c.phone, 'STOP');
    assert.equal((await contact(c.id)).waitingSince, null);
});

test('an unchanged chat list is not read again, and any change shows', async () => {
    const list = async (who: string, v = '') => {
        const signIn = await fetch(t.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'app' }, body: JSON.stringify({ username: who, password: 'correct horse 1' }) });
        const cookie = signIn.headers.get('set-cookie')!.split(';')[0]!;
        return async (version = v) => { const r = await fetch(`${t.base}/api/chats?v=${version}`, { headers: { Cookie: cookie } }); return { status: r.status, version: r.headers.get('x-version') ?? '' }; };
    };
    const get = await list('owner');
    let seen = await get();
    assert.equal(seen.status, 200);
    assert.equal((await get(seen.version)).status, 204);
    const c = await chat();
    const after = await get(seen.version);
    assert.equal(after.status, 200);
    await reply(host, c.id);
    seen = await get(after.version);
    assert.equal(seen.status, 200);
    assert.equal((await fetch(`${t.base}/api/chats?v=${seen.version}`)).status, 401);
    await whatsapp().drain();
});

test('the queue runs again only when there is a reason to', async () => {
    let runs = 0;
    const next = [new Date(Date.now() + 150), null];
    const queue = createQueue('test', async () => next[runs++] ?? null);
    queue.start();
    await new Promise((ok) => setTimeout(ok, 600));
    assert.equal(runs, 2);
    await queue.drain();
    assert.equal(runs, 3);
    queue.stop();
});

test('the first login from settings is made only when there are no users', async () => {
    const before = await t.prisma.user.count();
    await createFirstHost(t.prisma, 'intruder', 'long enough 1');
    assert.equal(await t.prisma.user.count(), before);
});
