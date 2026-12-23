import { existsSync } from 'node:fs';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { Prisma, type PrismaClient, type User } from '@prisma/client';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { Ask } from './ai.js';
import { analytics } from './analytics.js';
import { closeSuggestion } from './assistant.js';
import { assistantRoutes } from './assistantRoutes.js';
import { allow, createAuth, hashPassword, MIN_PASSWORD, publicUser, ROLES } from './auth.js';
import { download } from './graph.js';
import { ImportError, importFirms, parseWorkbook } from './importFirms.js';
import { offerRoutes, type OfferSettings } from './offerRoutes.js';
import { normalizePhone } from './phone.js';
import { createChanges } from './queue.js';
import { WINDOW_MS } from './sender.js';
import { setupRoutes } from './setupRoutes.js';
import { receive, validSignature, type MetaConfig } from './webhook.js';

const PAGE = 50;
/** After this long without an answer a chat counts as late. */
const LATE_MS = 2 * 3_600_000;
class BadRequest extends Error {}
const optional = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max) || null;
const idParam = (req: Request) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) throw new BadRequest('Invalid id.');
    return id;
};
/** HOST and SALES_ADMIN see every chat and firm. A salesperson sees only the firms they own. */
export const contactScope = (user: User): Prisma.ContactWhereInput => user.role === 'SALES' ? { firms: { some: { ownerId: user.id } } } : {};
export const firmScope = (user: User): Prisma.FirmWhereInput => user.role === 'SALES' ? { ownerId: user.id } : {};

export function createApp(prisma: PrismaClient, meta: MetaConfig, options: { production: boolean; trustProxy: number; webDir?: string; changes?: ReturnType<typeof createChanges>; onWork?: () => void; send?: typeof fetch; offers?: OfferSettings; ask?: Ask | null; publicUrl?: string }) {
    const app = express();
    app.disable('x-powered-by');
    app.set('trust proxy', options.trustProxy);
    app.use((_req, res, next) => {
        res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'" });
        next();
    });
    const route = (handler: (req: Request, res: Response) => Promise<unknown>): RequestHandler => (req, res, next) => { handler(req, res).catch(next); };

    const changes = options.changes ?? createChanges();
    /** Answers 204 when the page already has the current version. Otherwise the reply carries the version it was read at. */
    const unchanged = (req: Request, res: Response) => {
        const version = changes.version();
        if (req.query.v === version) { res.sendStatus(204); return true; }
        res.set('X-Version', version);
        return false;
    };

    // For the hosting service: only shows that the server runs, so it does not wake the database.
    app.get('/live', (_req, res) => { res.json({ ok: true }); });
    app.get('/health', route(async (_req, res) => { await prisma.$queryRaw`SELECT 1`; res.json({ ok: true }); }));

    app.get('/webhook', (req, res) => {
        const token = Buffer.from(String(req.query['hub.verify_token'] ?? '')), expected = Buffer.from(meta.verifyToken);
        const challenge = String(req.query['hub.challenge'] ?? '');
        if (req.query['hub.mode'] !== 'subscribe' || !expected.length || token.length !== expected.length ||
            !timingSafeEqual(token, expected) || !/^\d{1,100}$/.test(challenge)) return res.sendStatus(403);
        return res.type('text/plain').send(challenge);
    });
    app.post('/webhook', express.raw({ type: () => true, limit: '1mb' }), route(async (req, res) => {
        if (!Buffer.isBuffer(req.body) || !validSignature(req.body, req.get('X-Hub-Signature-256'), meta.appSecret)) return res.sendStatus(403);
        let payload: unknown;
        try { payload = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
        // On a database error this answers 500, and Meta delivers the event again later.
        // Part of an event can be saved before an error, so the pages are told either way.
        try { await receive(prisma, payload, meta); } finally { changes.bump(); options.onWork?.(); }
        return res.sendStatus(200);
    }));

    const api = express.Router();
    app.use('/api', api);
    api.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        // Browsers cannot add this header from another site without permission, which blocks forged requests.
        if (req.method !== 'GET' && req.get('X-Requested-With') !== 'app') return res.status(403).json({ error: 'Request blocked.' });
        if (req.method !== 'GET') res.on('finish', () => changes.bump());
        next();
    });
    const auth = createAuth(prisma, options.production);
    const json = express.json({ limit: '100kb' });
    const admins = allow('HOST', 'SALES_ADMIN');
    const host = allow('HOST');
    const audit = (req: Request, action: string, detail: Prisma.InputJsonObject) => prisma.auditLog.create({ data: { userId: req.user!.id, action, detail } });

    api.post('/login', json, route(auth.login));
    api.post('/logout', route(auth.logout));
    api.use((req, res, next) => { auth.required(req, res, next).catch(next); });
    api.get('/me', (req, res) => { res.json({ ...publicUser(req.user!), canSend: !!meta.accessToken }); });

    // Chats
    api.get('/chats', route(async (req, res) => {
        if (unchanged(req, res)) return;
        const q = String(req.query.q ?? '').trim().slice(0, 100);
        const digits = q.replace(/\D/g, '');
        const filter = String(req.query.filter ?? 'all');
        const where: Prisma.ContactWhereInput = { AND: [
            contactScope(req.user!), { lastMessageAt: { not: null } },
            ...(filter === 'unread' ? [{ unread: { gt: 0 } }] : filter === 'waiting' ? [{ waitingSince: { not: null } }] : filter === 'unmatched' ? [{ firms: { none: {} } }] : []),
            ...(q ? [{ OR: [
                { firms: { some: { name: { contains: q, mode: 'insensitive' as const } } } },
                { profileName: { contains: q, mode: 'insensitive' as const } },
                ...(digits.length > 2 ? [{ phone: { contains: digits } }] : []),
            ] }] : []),
        ] };
        const chats = await prisma.contact.findMany({
            where, take: 100,
            // Waiting chats show the longest wait first.
            orderBy: filter === 'waiting' ? [{ waitingSince: 'asc' }, { id: 'asc' }] : [{ lastMessageAt: 'desc' }, { id: 'desc' }],
            include: { firms: { where: firmScope(req.user!), select: { id: true, name: true, owner: { select: { name: true } } } },
                messages: { orderBy: [{ sentAt: 'desc' }, { id: 'desc' }], take: 1, select: { text: true, type: true, direction: true } } },
        });
        res.json(chats.map(({ messages, ...chat }) => ({ ...chat, last: messages[0] ?? null })));
    }));
    api.get('/chats/summary', route(async (req, res) => {
        const scope = contactScope(req.user!);
        const [waiting, late] = await Promise.all([
            prisma.contact.count({ where: { AND: [scope, { waitingSince: { not: null } }] } }),
            prisma.contact.count({ where: { AND: [scope, { waitingSince: { lt: new Date(Date.now() - LATE_MS) } }] } }),
        ]);
        res.json({ waiting, late });
    }));
    const visibleContact = async (req: Request, res: Response) => {
        const contact = await prisma.contact.findFirst({ where: { AND: [{ id: idParam(req) }, contactScope(req.user!)] } });
        if (!contact) res.status(404).json({ error: 'Chat not found.' });
        return contact;
    };
    api.get('/chats/:id/messages', route(async (req, res) => {
        const contact = await visibleContact(req, res);
        if (!contact) return;
        const before = Number(req.query.before);
        const cursor = Number.isSafeInteger(before) && before > 0
            ? await prisma.message.findFirst({ where: { id: before, contactId: contact.id } }) : null;
        const messages = await prisma.message.findMany({
            where: { contactId: contact.id, ...(cursor && { OR: [{ sentAt: { lt: cursor.sentAt } }, { sentAt: cursor.sentAt, id: { lt: cursor.id } }] }) },
            orderBy: [{ sentAt: 'desc' }, { id: 'desc' }], take: PAGE,
            select: { id: true, direction: true, type: true, text: true, mediaId: true, auto: true, status: true, errorCode: true, offerId: true, sentAt: true, sentBy: { select: { name: true } } },
        });
        const latest = contact.waitingSince && await prisma.suggestion.findFirst({ where: { contactId: contact.id }, orderBy: { id: 'desc' }, select: { id: true, status: true, topic: true, summary: true, reason: true, draft: true, confidence: true } });
        const suggestion = latest && ['PENDING', 'WORKING', 'READY', 'AUTO'].includes(latest.status) ? latest : null;
        res.json({ messages: messages.reverse().map(({ mediaId, ...m }) => ({ ...m, file: !!mediaId })), more: messages.length === PAGE, suggestion });
    }));
    api.get('/chats/:id/files/:messageId', route(async (req, res) => {
        const contact = await visibleContact(req, res);
        if (!contact) return;
        const messageId = Number(req.params.messageId);
        const message = Number.isSafeInteger(messageId) && messageId > 0 && messageId <= 2_147_483_647 ? await prisma.message.findFirst({ where: { id: messageId, contactId: contact.id, mediaId: { not: null } } }) : null;
        const file = message && meta.accessToken ? await download(meta, options.send ?? fetch, message.mediaId!) : null;
        if (!file) return res.status(404).json({ error: 'WhatsApp no longer has this file.' });
        // Only plain pictures open in the page. Anything else is saved, so a file can never run here.
        const picture = ['image/jpeg', 'image/png', 'image/webp'].includes(file.type);
        res.set('Content-Security-Policy', "default-src 'none'; sandbox");
        if (!picture) res.attachment((message!.type === 'document' && message!.text) || `${message!.type}-${messageId}`);
        return res.type(picture ? file.type : 'application/octet-stream').send(file.bytes);
    }));
    api.post('/chats/:id/messages', json, route(async (req, res) => {
        const contact = await visibleContact(req, res);
        if (!contact) return;
        const text = typeof req.body?.text === 'string' ? req.body.text.replaceAll('\0', '').trim() : '';
        const clientKey = String(req.body?.clientKey ?? '');
        if (!text) throw new BadRequest('Write a message first.');
        if (text.length > 4096) throw new BadRequest('A message can have at most 4,096 characters.');
        if (!/^[\w-]{16,64}$/.test(clientKey)) throw new BadRequest('The message could not be read.');
        if (!meta.accessToken) return res.status(409).json({ error: 'WhatsApp sending is not set up yet.' });
        const now = new Date();
        if (!contact.lastInboundAt || contact.lastInboundAt.getTime() + WINDOW_MS <= now.getTime()) {
            return res.status(409).json({ error: 'The 24-hour free reply time has ended. The client has to write first.' });
        }
        // The same key again, from a double click or a retried request, never creates a second message.
        const added = await prisma.$transaction(async (tx) => {
            const { count } = await tx.message.createMany({ skipDuplicates: true, data: [{ waId: `local:${clientKey}`, clientKey, contactId: contact.id,
                direction: 'OUT', type: 'text', text, status: 'queued', sentAt: now, sentById: req.user!.id }] });
            if (count) {
                await tx.contact.update({ where: { id: contact.id }, data: { lastMessageAt: now, waitingSince: null, unread: 0 } });
                await closeSuggestion(tx, contact.id, text);
            }
            return count;
        });
        if (added) options.onWork?.();
        return res.sendStatus(202);
    }));
    api.post('/chats/:id/done', route(async (req, res) => {
        const contact = await visibleContact(req, res);
        if (!contact) return;
        await prisma.$transaction(async (tx) => {
            await tx.contact.update({ where: { id: contact.id }, data: { waitingSince: null, unread: 0 } });
            await closeSuggestion(tx, contact.id, null);
        });
        await audit(req, 'no_reply_needed', { contactId: contact.id });
        res.sendStatus(204);
    }));
    api.post('/chats/:id/read', route(async (req, res) => {
        const contact = await visibleContact(req, res);
        if (!contact) return;
        await prisma.contact.update({ where: { id: contact.id }, data: { unread: 0 } });
        res.sendStatus(204);
    }));
    api.post('/contacts/:id/opt-out', route(async (req, res) => {
        const contact = await visibleContact(req, res);
        if (!contact) return;
        await prisma.contact.updateMany({ where: { id: contact.id, optedOutAt: null }, data: { optedOutAt: new Date() } });
        await audit(req, 'opt_out', { contactId: contact.id });
        res.sendStatus(204);
    }));
    api.post('/contacts/:id/consent', admins, json, route(async (req, res) => {
        const contact = await visibleContact(req, res);
        if (!contact) return;
        const source = optional(req.body?.source, 200);
        if (!source) throw new BadRequest('Write how the client agreed.');
        await prisma.contact.update({ where: { id: contact.id }, data: { optedOutAt: null, consentAt: new Date(), consentSource: source } });
        await audit(req, 'opt_in', { contactId: contact.id, source });
        res.sendStatus(204);
    }));

    // Firms
    api.get('/firms', route(async (req, res) => {
        const q = String(req.query.q ?? '').trim().slice(0, 100);
        const page = Math.min(10_000, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
        const status = String(req.query.status ?? '');
        const digits = q.replace(/\D/g, '');
        const contains = { contains: q, mode: 'insensitive' as const };
        const where: Prisma.FirmWhereInput = { AND: [
            firmScope(req.user!),
            ...(q ? [{ OR: [{ name: contains }, { city: contains }, { area: contains }, { gstNo: contains },
                ...(digits.length > 2 ? [{ contact: { phone: { contains: digits } } }] : [])] }] : []),
            ...(status === 'agreed' ? [{ contact: { consentAt: { not: null }, optedOutAt: null } }]
                : status === 'opted-out' ? [{ contact: { optedOutAt: { not: null } } }]
                : status === 'no-consent' ? [{ contact: { consentAt: null, optedOutAt: null } }]
                : status === 'no-number' ? [{ contactId: null }] : []),
        ] };
        const [total, firms] = await Promise.all([
            prisma.firm.count({ where }),
            prisma.firm.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (page - 1) * PAGE, take: PAGE,
                include: { owner: { select: { id: true, name: true } }, contact: { select: { id: true, phone: true, consentAt: true, consentSource: true, optedOutAt: true } } } }),
        ]);
        res.json({ total, page, pages: Math.max(1, Math.ceil(total / PAGE)), firms });
    }));
    const saveFirm = async (req: Request, id?: number) => {
        const name = optional(req.body?.name, 255);
        if (!name) throw new BadRequest('Enter the firm name.');
        const gstNo = optional(req.body?.gstNo, 30)?.toUpperCase().replace(/\s/g, '') ?? null;
        if (gstNo && !/^[0-9A-Z]{15}$/.test(gstNo)) throw new BadRequest('The GST number must have 15 letters and digits.');
        const phone = normalizePhone(req.body?.phone);
        if (optional(req.body?.phone, 40) && !phone) throw new BadRequest('Enter a valid WhatsApp number.');
        const ownerId = req.body?.ownerId ? Number(req.body.ownerId) : null;
        if (ownerId !== null && (!Number.isSafeInteger(ownerId) || !await prisma.user.findFirst({ where: { id: ownerId, active: true } }))) throw new BadRequest('Choose an active salesperson.');
        const contact = phone ? await prisma.contact.upsert({ where: { phone }, create: { phone }, update: {} }) : null;
        const data = { name, gstNo, contactName: optional(req.body?.contactName, 100), city: optional(req.body?.city, 100),
            area: optional(req.body?.area, 100), contactId: contact?.id ?? null, ownerId };
        const firm = id ? await prisma.firm.update({ where: { id }, data }) : await prisma.firm.create({ data });
        await audit(req, id ? 'firm_update' : 'firm_create', { firmId: firm.id, ownerId });
        return firm;
    };
    api.post('/firms', admins, json, route(async (req, res) => { res.status(201).json(await saveFirm(req)); }));
    api.put('/firms/:id', admins, json, route(async (req, res) => { res.json(await saveFirm(req, idParam(req))); }));
    api.post('/firms/import', admins, express.raw({ type: () => true, limit: '5mb' }), route(async (req, res) => {
        if (!Buffer.isBuffer(req.body) || !req.body.length) throw new BadRequest('Choose an Excel file.');
        const commit = req.query.commit === 'true';
        res.json(await importFirms(prisma, await parseWorkbook(req.body), {
            commit, userId: req.user!.id, consentSource: req.query.agreed === 'true' ? 'Confirmed by the team at import' : null,
        }));
    }));

    // Team
    api.get('/users', admins, route(async (_req, res) => { res.json((await prisma.user.findMany({ orderBy: { name: 'asc' } })).map(publicUser)); }));
    const password = async (req: Request) => {
        const value = String(req.body?.password ?? '');
        if (value.length < MIN_PASSWORD || value.length > 200) throw new BadRequest(`Use a password of at least ${MIN_PASSWORD} characters.`);
        return hashPassword(value);
    };
    api.post('/users', host, json, route(async (req, res) => {
        const name = optional(req.body?.name, 100), username = String(req.body?.username ?? '').trim().toLowerCase(), role = String(req.body?.role);
        if (!name) throw new BadRequest('Enter a name.');
        if (!/^[a-z0-9._-]{3,50}$/.test(username)) throw new BadRequest('Use 3 to 50 letters, digits, dots, dashes or underscores for the username.');
        if (!(ROLES as readonly string[]).includes(role)) throw new BadRequest('Choose a role.');
        const user = await prisma.user.create({ data: { name, username, role, passwordHash: await password(req) } });
        await audit(req, 'user_create', { id: user.id, role });
        res.status(201).json(publicUser(user));
    }));
    api.post('/users/:id/active', host, json, route(async (req, res) => {
        const id = idParam(req), active = req.body?.active === true;
        if (id === req.user!.id) throw new BadRequest('You cannot deactivate your own account.');
        const user = await prisma.user.update({ where: { id }, data: { active, ...(!active && { sessions: { deleteMany: {} } }) } });
        await audit(req, 'user_active', { id, active });
        res.json(publicUser(user));
    }));
    api.post('/users/:id/password', host, json, route(async (req, res) => {
        const id = idParam(req);
        await prisma.user.update({ where: { id }, data: { passwordHash: await password(req), sessions: { deleteMany: {} } } });
        await audit(req, 'user_password', { id });
        res.sendStatus(204);
    }));
    api.get('/staff-numbers', host, route(async (_req, res) => { res.json(await prisma.staffNumber.findMany({ orderBy: { label: 'asc' } })); }));
    api.post('/staff-numbers', host, json, route(async (req, res) => {
        const phone = normalizePhone(req.body?.phone), label = optional(req.body?.label, 100);
        if (!phone || !label) throw new BadRequest('Enter a name and a valid WhatsApp number.');
        const row = await prisma.staffNumber.upsert({ where: { phone }, create: { phone, label }, update: { label } });
        await audit(req, 'staff_number_save', { label });
        res.status(201).json(row);
    }));
    api.delete('/staff-numbers/:phone', host, route(async (req, res) => {
        await prisma.staffNumber.deleteMany({ where: { phone: String(req.params.phone) } });
        await audit(req, 'staff_number_remove', {});
        res.sendStatus(204);
    }));
    api.get('/analytics', route(async (req, res) => { res.json(await analytics(prisma, req.user!, [7, 30, 90].find((d) => d === Number(req.query.days)) ?? 30)); }));
    const ask = options.ask ?? null, company = options.offers?.companyName ?? 'whatsapp_sales';
    api.use('/assistant', admins, assistantRoutes({ prisma, ask, company, host, BadRequest, route, idParam, audit }));
    api.use('/setup', host, setupRoutes({ prisma, meta, send: options.send ?? fetch, ai: !!ask, company, publicUrl: options.publicUrl ?? '', BadRequest, route, audit }));
    api.use('/offers', admins, offerRoutes({ prisma, meta, send: options.send ?? fetch, onWork: options.onWork, route, idParam, audit, BadRequest,
        settings: options.offers ?? { companyName: 'whatsapp_sales', dailyLimit: 200, from: 10, to: 19 } }));
    api.use((_req, res) => { res.status(404).json({ error: 'Not found.' }); });

    if (options.webDir && existsSync(options.webDir)) {
        app.use(express.static(options.webDir, { index: false }));
        app.get('*', (_req, res) => { res.sendFile(path.join(options.webDir!, 'index.html')); });
    }

    app.use((error: any, _req: Request, res: Response, _next: NextFunction) => {
        if (error instanceof BadRequest || error instanceof ImportError) return res.status(400).json({ error: error.message });
        if (error?.code === 'P2002') return res.status(409).json({ error: 'That username or GST number is already used.' });
        if (error?.code === 'P2025') return res.status(404).json({ error: 'Not found.' });
        if (error?.status >= 400 && error.status < 500) return res.status(error.status).json({ error: error.status === 413 ? 'That file is too large.' : 'The request could not be read.' });
        // The name only: error text can contain client data.
        console.error('Request failed:', error?.name, error?.code ?? '');
        return res.status(500).json({ error: 'Something went wrong. Try again.' });
    });
    return app;
}
