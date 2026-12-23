import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createOfferSender, nextOpen } from '../src/offers.js';
import { fill, messageContent, parseTemplate, samples } from '../src/templates.js';
import { sign } from '../src/webhook.js';
import { graph, meta, setup } from './helper.js';

let t: Awaited<ReturnType<typeof setup>>;
type Client = Awaited<ReturnType<typeof t.login>>;
let host: Client, asha: Client;
let n = 0;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('picture')]);
const live = { name: 'deal', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [
    { type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Hello {{1}}, new from us.\nProcessor: {{2}}\nThanks.', example: { body_text: [['Raj', 'i5']] } },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Stop offers' }] }] };
const values = { 1: '{contact}', 2: 'Intel Core i5' };
let templates: object[] = [live];

/** A fake WhatsApp for templates, photos and messages. */
const wa = { uploads: 0, sent: [] as any[], answer: (_body: any): Response | Promise<Response> => Response.json({ messages: [{ id: `wamid.o${++n}` }] }) };
const accept = wa.answer;
const send = (async (url: string, init: RequestInit) => {
    if (url.includes('/message_templates')) return Response.json({ data: templates });
    if (url.endsWith('/media')) { wa.uploads++; return Response.json({ id: 'media-1' }); }
    const body = JSON.parse(String(init.body));
    wa.sent.push(body);
    return wa.answer(body);
}) as unknown as typeof fetch;
const run = (over: object = {}) => createOfferSender(t.prisma, meta, { send, dailyLimit: 1000, from: 0, to: 24, ...over }).drain();

before(async () => {
    graph.send = send;
    t = await setup();
    await t.user('owner', 'HOST'); await t.user('asha', 'SALES');
    [host, asha] = await Promise.all(['owner', 'asha'].map(t.login)) as [Client, Client];
});
after(() => t.close());

const client = async (name = `Firm ${++n}`, agreed = true) => {
    const c = await t.prisma.contact.create({ data: { phone: `9197${String(++n).padStart(8, '0')}`, consentAt: agreed ? new Date() : null } });
    await t.prisma.firm.create({ data: { name, contactName: `Person ${name}`, contactId: c.id } });
    return c;
};
const draft = async () => {
    const r = await host('POST', '/offers', { title: 'Test', template: 'deal', language: 'en', values });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await host('PUT', `/offers/${r.body.id}/image`, PNG)).status, 204);
    return r.body.id as number;
};
const start = async (contacts: { id: number }[]) => {
    const id = await draft();
    const r = await host('POST', `/offers/${id}/start`, { contactIds: contacts.map((c) => c.id) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    wa.sent.length = 0;
    return id;
};
const offer = (id: number) => t.prisma.offer.findUniqueOrThrow({ where: { id } });
const statuses = async (id: number) => (await t.prisma.offerRecipient.findMany({ where: { offerId: id }, orderBy: { contactId: 'asc' } })).map((r) => r.status);
const event = async (value: object) => {
    const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '222', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '111' }, ...value } }] }] });
    assert.equal((await fetch(t.base + '/webhook', { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': sign(raw, meta.appSecret) } })).status, 200);
};

test('templates: labels, named blanks, names and unsupported kinds', () => {
    assert.deepEqual(parseTemplate(live).blanks, [{ key: '1', label: 'Name', example: 'Raj' }, { key: '2', label: 'Processor', example: 'i5' }]);
    const named = parseTemplate({ name: 'x', parameter_format: 'NAMED', components: [{ type: 'BODY', text: 'Hi {{first_name}}' }] });
    assert.equal(named.blanks[0]!.label, 'First name');
    assert.deepEqual(messageContent(named, { first_name: '{firm}' }, { firm: 'Alpha', contact: 'Raj' }, null).template.components, [{ type: 'body', parameters: [{ type: 'text', parameter_name: 'first_name', text: 'Alpha' }] }]);
    assert.equal(fill('a\n b\t {contact}', { firm: 'F', contact: 'Raj' }), 'a b Raj');
    assert.ok(parseTemplate({ components: [{ type: 'HEADER', format: 'VIDEO' }, { type: 'BODY', text: 'x' }] }).unsupported);
    for (const s of samples('whatsapp_sales')) assert.ok(!s.unsupported && s.body.includes('whatsapp_sales') && s.buttons.includes('Stop offers') && s.body.length < 1024, s.name);
});

test('sending hours follow Indian time', () => {
    const at = (iso: string) => nextOpen(new Date(iso), 10, 19).toISOString();
    assert.equal(at('2026-12-23T04:30:00.000Z'), '2026-12-23T04:30:00.000Z'); // 10:00
    assert.equal(at('2026-12-23T04:29:00.000Z'), '2026-12-23T04:30:00.000Z'); // 09:59
    assert.equal(at('2026-12-23T13:30:00.000Z'), '2026-12-24T04:30:00.000Z'); // 19:00
    assert.equal(at('2026-12-23T19:00:00.000Z'), '2026-12-24T04:30:00.000Z'); // 00:30 the next day
});

test('an offer goes once to each chosen client, with their name and one photo upload', async () => {
    const [a, b] = [await client('Alpha'), await client('Beta')];
    const id = await start([a, b]);
    wa.uploads = 0;
    await Promise.all([run(), run()]);
    await run();
    assert.equal(wa.uploads <= 2, true);
    assert.deepEqual(wa.sent.map((m) => m.to).sort(), [a.phone, b.phone].sort());
    const first = wa.sent.find((m) => m.to === a.phone);
    assert.deepEqual(first.template, { name: 'deal', language: { code: 'en' }, components: [
        { type: 'header', parameters: [{ type: 'image', image: { id: 'media-1' } }] },
        { type: 'body', parameters: [{ type: 'text', text: 'Person Alpha' }, { type: 'text', text: 'Intel Core i5' }] }] });
    assert.equal((await offer(id)).status, 'DONE');
    const message = await t.prisma.message.findFirstOrThrow({ where: { offerId: id, contactId: a.id } });
    assert.ok(message.text.startsWith('Hello Person Alpha'));
    await event({ statuses: [{ id: message.waId, status: 'read' }] });
    await event({ messages: [{ from: a.phone, id: `r${++n}`, timestamp: String(Math.floor(Date.now() / 1000)), type: 'button', button: { text: 'Get best price' } }] });
    await event({ messages: [{ from: b.phone, id: `r${++n}`, timestamp: String(Math.floor(Date.now() / 1000)), type: 'button', button: { text: 'Stop offers' } }] });
    assert.ok((await t.prisma.contact.findUniqueOrThrow({ where: { id: b.id } })).optedOutAt);
    assert.ok((await t.prisma.contact.findUniqueOrThrow({ where: { id: a.id } })).waitingSince);
    const results = (await host('GET', `/offers/${id}/results`)).body;
    assert.deepEqual([results.statuses.read, results.replied, results.stopped], [1, 2, 1]);
});

test('an offer never counts as an answer to a waiting client', async () => {
    const c = await client();
    await start([c]);
    const seconds = Math.floor(Date.now() / 1000);
    await run();
    await event({ messages: [{ from: c.phone, id: `late${++n}`, timestamp: String(seconds - 30), type: 'text', text: { body: 'Any stock?' } }] });
    assert.ok((await t.prisma.contact.findUniqueOrThrow({ where: { id: c.id } })).waitingSince);
});

test('someone who opts out after the start gets nothing', async () => {
    const [a, b] = [await client(), await client()];
    const id = await start([a, b]);
    await event({ messages: [{ from: a.phone, id: `s${++n}`, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'STOP' } }] });
    await run();
    assert.deepEqual(wa.sent.map((m) => m.to), [b.phone]);
    assert.deepEqual(await statuses(id), ['SKIPPED', 'SENT']);
});

test('STOP counts even when consent without a source was saved a moment later', async () => {
    const c = await client();
    await event({ messages: [{ from: c.phone, id: `s${++n}`, timestamp: String(Math.floor(Date.now() / 1000) - 5), type: 'text', text: { body: 'STOP' } }] });
    assert.ok((await t.prisma.contact.findUniqueOrThrow({ where: { id: c.id } })).optedOutAt);
});

test('the daily limit and the sending hours hold the rest back', async () => {
    const people = [await client(), await client(), await client()];
    const id = await start(people);
    const [{ used }] = await t.prisma.$queryRaw<[{ used: number }]>`SELECT count(DISTINCT "contactId")::int AS used FROM "Message" WHERE "offerId" IS NOT NULL AND status <> 'failed'`;
    const hour = Math.floor(((Date.now() + 5.5 * 3_600_000) % 86_400_000) / 3_600_000);
    await run(hour < 12 ? { from: 22, to: 24 } : { from: 0, to: 1 });
    assert.equal(wa.sent.length, 0);
    await run({ dailyLimit: used + 2 });
    assert.equal(wa.sent.length, 2);
    await run({ dailyLimit: used + 2 });
    assert.equal(wa.sent.length, 2);
    assert.equal((await offer(id)).status, 'SENDING');
    await run();
    assert.equal(wa.sent.length, 3);
});

test('account problems pause the offer and lose nobody', async () => {
    const people = [await client(), await client()];
    const id = await start(people);
    wa.answer = () => Response.json({ error: { code: 131042 } }, { status: 400 });
    await run();
    assert.equal(wa.sent.length, 1);
    assert.equal((await offer(id)).status, 'PAUSED');
    assert.match((await offer(id)).pauseReason!, /payment/);
    assert.deepEqual(await statuses(id), ['PENDING', 'PENDING']);
    wa.answer = accept;
    assert.equal((await host('POST', `/offers/${id}/resume`)).status, 204);
    await run();
    assert.equal((await offer(id)).status, 'DONE');
    // The same problem can also arrive later, as a delivery update.
    const later = await start([await client(), await client()]);
    await run({ dailyLimit: 1000 });
    await t.prisma.offer.update({ where: { id: later }, data: { status: 'SENDING' } });
    const message = await t.prisma.message.findFirstOrThrow({ where: { offerId: later } });
    await event({ statuses: [{ id: message.waId, status: 'failed', errors: [{ code: 131048 }] }] });
    assert.equal((await offer(later)).status, 'PAUSED');
});

test('a lost connection is never sent twice, and a speed limit is tried again', async () => {
    const id = await start([await client()]);
    wa.answer = () => { throw new Error('timeout'); };
    await run();
    wa.answer = accept;
    await run();
    assert.equal(wa.sent.length, 1);
    assert.equal((await t.prisma.message.findFirstOrThrow({ where: { offerId: id } })).status, 'unknown');
    const next = await start([await client()]);
    wa.answer = () => Response.json({ error: { code: 130429 } }, { status: 400 });
    await run();
    assert.deepEqual(await statuses(next), ['PENDING']);
    wa.answer = accept;
    await run();
    assert.deepEqual(await statuses(next), ['SENT']);
    assert.equal(await t.prisma.message.count({ where: { offerId: next } }), 1);
});

test('a client who switched off marketing in WhatsApp is opted out; five refusals pause the offer', async () => {
    const people = await Promise.all(Array.from({ length: 7 }, () => client()));
    const id = await start(people);
    wa.answer = () => Response.json({ error: { code: 131050 } }, { status: 400 });
    await run();
    wa.answer = accept;
    assert.equal(wa.sent.length, 5);
    assert.equal((await offer(id)).status, 'PAUSED');
    assert.equal(await t.prisma.contact.count({ where: { id: { in: people.map((p) => p.id) }, optedOutAt: { not: null } } }), 5);
});

test('starting is refused for salespeople, missing consent, empty blanks, unapproved templates and a second start', async () => {
    assert.equal((await asha('GET', '/offers')).status, 403);
    assert.equal((await asha('GET', '/offers/audience')).status, 403);
    const yes = await client(), no = await client('No consent', false);
    const id = await draft();
    const go = (ids: number[]) => host('POST', `/offers/${id}/start`, { contactIds: ids });
    assert.equal((await go([])).status, 400);
    assert.equal((await go([yes.id, no.id])).status, 400);
    assert.ok(!(await host('GET', '/offers/audience')).body.contacts.some((c: any) => c.id === no.id));
    templates = [{ ...live, status: 'PENDING' }];
    assert.match((await go([yes.id])).body.error, /not approved/);
    templates = [live];
    await host('PUT', `/offers/${id}`, { title: 'Test', template: 'deal', language: 'en', values: { 1: 'x' } });
    assert.match((await go([yes.id])).body.error, /Processor/);
    await host('PUT', `/offers/${id}`, { title: 'Test', template: 'deal', language: 'en', values });
    assert.deepEqual((await Promise.all([go([yes.id]), go([yes.id])])).map((r) => r.status).sort(), [200, 400]);
    assert.equal((await host('PUT', `/offers/${id}`, { title: 'Changed', template: 'deal', language: 'en', values })).status, 400);
    assert.equal((await host('PUT', `/offers/${id}/image`, Buffer.from('<svg onload=alert(1)>'))).status, 400);
    assert.equal((await host('POST', `/offers/${id}/pause`)).status, 204);
    await run();
});

test('a test goes only to a staff number', async () => {
    const id = await draft();
    await host('POST', '/staff-numbers', { phone: '9333333333', label: 'Me' });
    wa.sent.length = 0;
    assert.equal((await host('POST', `/offers/${id}/test`, { phone: '919444444444' })).status, 400);
    assert.equal((await host('POST', `/offers/${id}/test`, { phone: '919333333333' })).status, 204);
    assert.deepEqual(wa.sent.map((m) => m.to), ['919333333333']);
    assert.equal((await host('DELETE', `/offers/${id}`)).status, 204);
});
