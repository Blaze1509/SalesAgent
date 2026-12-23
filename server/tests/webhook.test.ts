import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createForwarder, sign, validSignature } from '../src/webhook.js';
import { meta, setup } from './helper.js';

let t: Awaited<ReturnType<typeof setup>>;
before(async () => { t = await setup(); });
after(() => t.close());

let n = 0;
const now = Math.floor(Date.now() / 1000);
const text = (from: string, body: string, ago = 0, id = `m${++n}`) => ({ from, id, timestamp: String(now - ago), type: 'text', text: { body } });
const event = (value: object, over: { waba?: string; phone?: string } = {}) => ({ object: 'whatsapp_business_account', entry: [{ id: over.waba ?? '222', changes: [{ field: 'messages',
    value: { messaging_product: 'whatsapp', metadata: { phone_number_id: over.phone ?? '111' }, ...value } }] }] });
const post = (payload: unknown, signature?: string) => {
    const raw = JSON.stringify(payload);
    return fetch(t.base + '/webhook', { method: 'POST', body: raw, headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signature ?? sign(raw, meta.appSecret) } });
};
const send = async (...messages: object[]) => assert.equal((await post(event({ messages }))).status, 200);
const contact = (phone: string) => t.prisma.contact.findUnique({ where: { phone }, include: { messages: true } });

test('verification handshake needs the right token', async () => {
    const url = (token: string) => `${t.base}/webhook?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=123`;
    const good = await fetch(url('test-verify'));
    assert.equal(await good.text(), '123');
    assert.equal((await fetch(url('wrong'))).status, 403);
});

test('rejects unsigned events and ignores other accounts and numbers', async () => {
    const e = event({ messages: [text('919000000001', 'hi')] });
    assert.equal((await post(e, 'sha256=bad')).status, 403);
    assert.equal((await post(event({ messages: [text('919000000001', 'hi')] }, { waba: '999' }))).status, 200);
    assert.equal((await post(event({ messages: [text('919000000001', 'hi')] }, { phone: '999' }))).status, 200);
    assert.equal(await contact('919000000001'), null);
});

test('saves a message once, even when delivered many times at once', async () => {
    const m = text('919000000002', 'price?');
    const e = event({ contacts: [{ wa_id: m.from, profile: { name: 'Rajesh' } }], messages: [m] });
    const results = await Promise.all(Array.from({ length: 8 }, () => post(e)));
    assert.ok(results.some((r) => r.status === 200));
    assert.equal((await post(e)).status, 200);
    const c = await contact(m.from);
    assert.equal(c?.messages.length, 1);
    assert.equal(c?.unread, 1);
    assert.equal(c?.profileName, 'Rajesh');
});

test('an older message arriving late does not move the 24-hour window back', async () => {
    await send(text('919000000003', 'new'));
    await send(text('919000000003', 'old', 5000));
    assert.equal(Math.floor((await contact('919000000003'))!.lastInboundAt!.getTime() / 1000), now);
});

test('STOP opts out in any form; ordinary sentences do not', async () => {
    const words = ['STOP', 'stop.', ' Stop Offers ', 'Unsubscribe', 'opt out', 'बंद करो', 'બંધ કરો'];
    for (const [i, word] of words.entries()) {
        await send(text(`91910000000${i}`, word));
        assert.ok((await contact(`91910000000${i}`))!.optedOutAt, word);
    }
    await send({ from: '919100000008', id: 'btn', timestamp: String(now), type: 'button', button: { text: 'Stop offers', payload: 'x' } });
    assert.ok((await contact('919100000008'))!.optedOutAt);
    await send(text('919100000009', 'please stop by our shop tomorrow'));
    assert.equal((await contact('919100000009'))!.optedOutAt, null);
});

test('the latest STOP or START wins, whatever order they arrive in', async () => {
    await send(text('919200000001', 'STOP', 30), text('919200000001', 'START', 20));
    assert.equal((await contact('919200000001'))!.optedOutAt, null);
    await send(text('919200000002', 'START', 20), text('919200000002', 'STOP', 30));
    assert.equal((await contact('919200000002'))!.optedOutAt, null);
    await send(text('919200000003', 'STOP', 30), text('919200000003', 'STOP', 10), text('919200000003', 'START', 20));
    assert.ok((await contact('919200000003'))!.optedOutAt);
});

test('a STOP sent before an import still counts', async () => {
    await t.prisma.contact.create({ data: { phone: '919200000004', consentAt: new Date(), consentSource: 'Confirmed by the team at import' } });
    await send(text('919200000004', 'STOP', 60));
    assert.ok((await contact('919200000004'))!.optedOutAt);
});

test('staff messages go to the CallFlow agent and are never stored as chats', async () => {
    await t.prisma.staffNumber.create({ data: { phone: '919300000001', label: 'Engineer' } });
    const staff = text('919300000001', 'my calls'), client = text('919300000002', 'hello'), link = text('919300000003', 'LINK aaa.bbb.ccc'), notLink = text('919300000004', 'link please');
    await send(staff, client, link, notLink);
    await send(staff);
    assert.equal(await contact(staff.from), null);
    assert.equal(await contact(link.from), null);
    assert.ok(await contact(client.from));
    assert.ok(await contact(notLink.from));

    const calls: { body: string; signature: string }[] = [];
    let ok = false;
    const forwarder = createForwarder(t.prisma, meta, (async (_url: string, init: any) => {
        calls.push({ body: init.body, signature: init.headers['X-Hub-Signature-256'] });
        return new Response(null, { status: ok ? 200 : 503 });
    }) as unknown as typeof fetch);
    await forwarder.drain();
    assert.equal(calls.length, 2);
    assert.equal(await t.prisma.forwardJob.count({ where: { status: 'PENDING' } }), 2);
    ok = true;
    await t.prisma.forwardJob.updateMany({ data: { nextAttemptAt: new Date() } });
    await forwarder.drain();
    await forwarder.drain();
    assert.equal(calls.length, 4);
    assert.equal(await t.prisma.forwardJob.count({ where: { status: 'DONE', payload: null } }), 2);
    for (const call of calls) {
        assert.ok(validSignature(Buffer.from(call.body), call.signature, meta.appSecret));
        assert.ok(!call.body.includes(client.from), 'client data must not reach the staff agent');
    }
});

test('delivery status only moves forward', async () => {
    const c = await t.prisma.contact.create({ data: { phone: '919400000001' } });
    await t.prisma.message.create({ data: { waId: 'out1', contactId: c.id, direction: 'OUT', type: 'text', text: 'x', sentAt: new Date() } });
    const status = async (value: string) => { await post(event({ statuses: [{ id: 'out1', status: value }] })); return (await t.prisma.message.findUnique({ where: { waId: 'out1' } }))!.status; };
    assert.equal(await status('sent'), 'sent');
    assert.equal(await status('read'), 'read');
    assert.equal(await status('delivered'), 'read');
    assert.equal(await status('failed'), 'read');
});

test('odd input is ignored without failing', async () => {
    for (const e of [{}, null, [], event({ messages: [null, {}, { from: 'x', id: 'y', type: 'text' }] }), event({ messages: [{ from: '919500000001', id: 'nul', type: 'text', text: { body: 'a\0b' } }] })]) {
        assert.equal((await post(e)).status, 200);
    }
    assert.equal((await contact('919500000001'))!.messages[0]!.text, 'ab');
});
