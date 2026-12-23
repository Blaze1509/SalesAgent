import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import { normalizePhone } from '../src/phone.js';
import { setup } from './helper.js';

let t: Awaited<ReturnType<typeof setup>>;
type Client = Awaited<ReturnType<typeof t.login>>;
let host: Client, admin: Client, asha: Client, ravi: Client;
let ashaId: number;
before(async () => {
    t = await setup();
    await t.user('owner', 'HOST'); await t.user('manager', 'SALES_ADMIN');
    ashaId = (await t.user('asha', 'SALES')).id; await t.user('ravi', 'SALES');
    [host, admin, asha, ravi] = await Promise.all(['owner', 'manager', 'asha', 'ravi'].map(t.login)) as [Client, Client, Client, Client];
});
after(() => t.close());

async function book(rows: unknown[][], headers = ['Firm Name', 'GST Number', 'Contact Person 1 Name', 'Contact Person 1 Number', 'WhatsApp Number', 'City', 'Created By']) {
    const w = new ExcelJS.Workbook();
    w.addWorksheet('Sales Entries').addRows([headers, ...rows]);
    return Buffer.from(await w.xlsx.writeBuffer());
}

test('phone numbers', () => {
    for (const v of ['9876543210', '09876543210', '+91 98765-43210', '919876543210', '00919876543210']) assert.equal(normalizePhone(v), '919876543210', v);
    for (const v of ['', 'abc', '12345', '98765 43210 / 9123456780', null]) assert.equal(normalizePhone(v), null, String(v));
});

test('signing in: wrong password, missing session, forged request and lockout', async () => {
    assert.equal((await fetch(t.base + '/api/firms')).status, 401);
    assert.equal((await fetch(t.base + '/api/logout', { method: 'POST' })).status, 403);
    const attempt = () => fetch(t.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'app' }, body: JSON.stringify({ username: 'nobody', password: 'x' }) });
    for (let i = 0; i < 5; i++) assert.equal((await attempt()).status, 401);
    assert.equal((await attempt()).status, 429);
});

test('import: preview saves nothing, import saves, repeat updates', async () => {
    const file = await book([
        ['Alpha Computers', '24ABCDE1234F1Z5', 'Rajesh', '9000000001', '', 'Surat', 'asha'],
        ['Beta Systems', '24ABCDE1234F1Z6', 'Meena', '9000000002', 9000000003, 'Vapi', 'RAVI'],
        ['No Number', '', 'X', 'n/a', '', 'Surat', 'unknown'],
        ['', '24ABCDE1234F1Z7', '', '', '', '', ''],
        ['Alpha again', '24ABCDE1234F1Z5', '', '', '', '', ''],
        ['Bad GST', '123', '', '', '', '', ''],
    ]);
    const preview = await admin('POST', '/firms/import', file);
    assert.deepEqual([preview.body.created, preview.body.updated, preview.body.skipped, preview.body.withoutOwner], [3, 0, 3, 1]);
    assert.equal(await t.prisma.firm.count(), 0);
    assert.equal((await admin('POST', '/firms/import?commit=true&agreed=true', file)).body.created, 3);
    const beta = await t.prisma.firm.findUnique({ where: { gstNo: '24ABCDE1234F1Z6' }, include: { contact: true, owner: true } });
    assert.equal(beta?.contact?.phone, '919000000003');
    assert.equal(beta?.owner?.username, 'ravi');
    assert.ok(beta?.contact?.consentAt);
    const again = await admin('POST', '/firms/import?commit=true&agreed=true', file);
    assert.deepEqual([again.body.created, again.body.updated], [0, 3]);
    assert.equal(await t.prisma.firm.count(), 3);
});

test('import never undoes an opt-out', async () => {
    await t.prisma.contact.create({ data: { phone: '919000000009', optedOutAt: new Date() } });
    const r = await admin('POST', '/firms/import?commit=true&agreed=true', await book([['Gone', '', '', '9000000009', '', '', 'asha']]));
    assert.equal(r.body.optedOut, 1);
    const c = await t.prisma.contact.findUnique({ where: { phone: '919000000009' } });
    assert.ok(c?.optedOutAt);
    assert.equal(c?.consentAt, null);
});

test('import rejects files it cannot use', async () => {
    assert.equal((await admin('POST', '/firms/import', Buffer.from('not excel'))).status, 400);
    assert.equal((await admin('POST', '/firms/import', await book([['x']], ['Something']))).status, 400);
    assert.equal((await asha('POST', '/firms/import', await book([['x']]))).status, 403);
});

test('a salesperson sees only their own firms and chats', async () => {
    const mine = await asha('GET', '/firms');
    assert.ok(mine.body.firms.length && mine.body.firms.every((f: any) => f.owner.id === ashaId));
    const alpha = (await t.prisma.contact.findUnique({ where: { phone: '919000000001' } }))!;
    const lone = await t.prisma.contact.create({ data: { phone: '919000000077', lastMessageAt: new Date() } });
    await t.prisma.contact.update({ where: { id: alpha.id }, data: { lastMessageAt: new Date(), unread: 2 } });
    assert.deepEqual((await asha('GET', '/chats')).body.map((c: any) => c.id), [alpha.id]);
    assert.deepEqual((await ravi('GET', '/chats')).body, []);
    assert.equal((await admin('GET', '/chats')).body.length, 2);
    assert.deepEqual((await admin('GET', '/chats?filter=unmatched')).body.map((c: any) => c.id), [lone.id]);
    for (const [method, path] of [['GET', `/chats/${alpha.id}/messages`], ['POST', `/chats/${alpha.id}/read`], ['POST', `/contacts/${alpha.id}/opt-out`]] as const) {
        assert.equal((await ravi(method, path)).status, 404, path);
    }
    assert.equal((await asha('POST', `/contacts/${alpha.id}/opt-out`)).status, 204);
    assert.equal((await asha('POST', `/contacts/${alpha.id}/consent`, { source: 'phone' })).status, 403);
    assert.equal((await admin('POST', `/contacts/${alpha.id}/consent`, {})).status, 400);
    assert.equal((await admin('POST', `/contacts/${alpha.id}/consent`, { source: 'Agreed by phone' })).status, 204);
});

test('team management is for the host only, and deactivating ends the session', async () => {
    for (const [method, path] of [['POST', '/users'], ['GET', '/staff-numbers'], ['POST', `/users/${ashaId}/active`]] as const) assert.equal((await admin(method, path)).status, 403, path);
    assert.equal((await asha('GET', '/users')).status, 403);
    assert.equal((await host('POST', '/users', { name: 'N', username: 'new.one', role: 'SALES', password: 'short' })).status, 400);
    assert.equal((await host('POST', '/users', { name: 'N', username: 'new.one', role: 'SALES', password: 'long enough 1' })).status, 201);
    assert.equal((await host('POST', '/users', { name: 'N', username: 'new.one', role: 'SALES', password: 'long enough 1' })).status, 409);
    assert.ok(!JSON.stringify((await host('GET', '/users')).body).includes('passwordHash'));
    await host('POST', `/users/${ashaId}/active`, { active: false });
    assert.equal((await asha('GET', '/me')).status, 401);
});

test('messages page backwards without gaps', async () => {
    const c = await t.prisma.contact.create({ data: { phone: '919000000088' } });
    const sentAt = new Date();
    await t.prisma.message.createMany({ data: Array.from({ length: 120 }, (_, i) => ({ waId: `p${i}`, contactId: c.id, direction: 'IN', type: 'text', text: String(i), sentAt })) });
    const seen: string[] = [];
    let before = '';
    for (;;) {
        const { body } = await host('GET', `/chats/${c.id}/messages${before}`);
        seen.unshift(...body.messages.map((m: any) => m.text));
        if (!body.more) break;
        before = `?before=${body.messages[0].id}`;
    }
    assert.deepEqual(seen, Array.from({ length: 120 }, (_, i) => String(i)));
});
