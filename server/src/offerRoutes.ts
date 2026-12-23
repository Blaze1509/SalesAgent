import { Prisma, type PrismaClient } from '@prisma/client';
import express, { type Request, type RequestHandler, type Response } from 'express';
import { sendMessage, submitTemplate } from './graph.js';
import { ensureMedia, nextOpen, personOf, sentToday, withFirm } from './offers.js';
import { getTemplates, messageContent, render, sampleSource, type Template, type Values } from './templates.js';
import type { MetaConfig } from './webhook.js';

export interface OfferSettings { companyName: string; dailyLimit: number; from: number; to: number }
interface Tools {
    prisma: PrismaClient; meta: MetaConfig; send: typeof fetch; settings: OfferSettings; onWork?: () => void;
    route: (handler: (req: Request, res: Response) => Promise<unknown>) => RequestHandler; idParam: (req: Request) => number;
    audit: (req: Request, action: string, detail: Prisma.InputJsonObject) => Promise<unknown>; BadRequest: new (message: string) => Error;
}
const IMAGE_MAX = '2mb';
const isImage = (b: Buffer) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg' : b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png' : null;

/** Offers are for HOST and SALES_ADMIN; the caller mounts this router behind that check. */
export function offerRoutes({ prisma, meta, send, settings, onWork, route, idParam, audit, BadRequest }: Tools) {
    const router = express.Router();
    const json = express.json({ limit: '200kb' });
    const templates = () => getTemplates(meta, send, settings.companyName);
    const agreed = { consentAt: { not: null }, optedOutAt: null, firms: { some: {} } } satisfies Prisma.ContactWhereInput;

    /** Reads the form. Blanks may stay empty in a draft; starting checks them. */
    async function input(req: Request) {
        const title = String(req.body?.title ?? '').trim().slice(0, 100);
        if (!title) throw new BadRequest('Give the offer a name.');
        const template = (await templates()).templates.find((t) => t.name === req.body?.template && t.language === req.body?.language);
        if (!template) throw new BadRequest('Choose a template.');
        if (template.unsupported) throw new BadRequest(`This template cannot be used here because ${template.unsupported}.`);
        const values: Values = Object.fromEntries(template.blanks.map(({ key }) => [key, String(req.body?.values?.[key] ?? '').replace(/\s+/g, ' ').trim().slice(0, 500)]));
        return { title, templateName: template.name, language: template.language, template: template as unknown as Prisma.InputJsonObject, values };
    }
    const draft = async (id: number) => {
        const offer = await prisma.offer.findUniqueOrThrow({ where: { id }, omit: { image: true } });
        if (offer.status !== 'DRAFT') throw new BadRequest('This offer was already started, so it cannot be changed.');
        return offer;
    };
    /** Checks the offer against Meta's current version of the template. */
    async function ready(id: number) {
        const offer = await draft(id);
        if (!meta.accessToken) throw new BadRequest('WhatsApp is not connected yet, so this offer cannot be sent.');
        const { connected, templates: all } = await templates();
        if (!connected) throw new BadRequest("Your templates couldn't be read from WhatsApp. Try again.");
        const template = all.find((t) => t.name === offer.templateName && t.language === offer.language);
        if (template?.status !== 'APPROVED') throw new BadRequest('WhatsApp has not approved this template yet.');
        if (template.unsupported) throw new BadRequest(`This template cannot be used here because ${template.unsupported}.`);
        const values = offer.values as Values;
        const empty = template.blanks.find(({ key }) => !values[key]);
        if (empty) throw new BadRequest(`Fill in "${empty.label}" first.`);
        if (template.header === 'IMAGE' && !offer.imageType) throw new BadRequest('Add a photo first.');
        return { offer, template, values };
    }

    router.get('/templates', route(async (_req, res) => { res.json(await templates()); }));
    router.get('/audience', route(async (_req, res) => {
        const [contacts, used] = await Promise.all([
            prisma.contact.findMany({ where: agreed, orderBy: { id: 'asc' }, select: { id: true, firms: { orderBy: { id: 'asc' }, select: { name: true, city: true, owner: { select: { name: true } } } } } }),
            sentToday(prisma),
        ]);
        res.json({ contacts, dailyLimit: settings.dailyLimit, left: Math.max(0, settings.dailyLimit - used), from: settings.from, to: settings.to });
    }));
    // The staff list itself is for the host; people who send offers need it to choose a phone for the test.
    router.get('/test-numbers', route(async (_req, res) => { res.json(await prisma.staffNumber.findMany({ orderBy: { label: 'asc' }, select: { phone: true, label: true } })); }));
    router.get('/', route(async (_req, res) => {
        const [offers, counts] = await Promise.all([
            prisma.offer.findMany({ orderBy: { id: 'desc' }, take: 100, omit: { image: true, mediaId: true }, include: { createdBy: { select: { name: true } } } }),
            prisma.offerRecipient.groupBy({ by: ['offerId', 'status'], _count: true }),
        ]);
        const count = (id: number, status: string) => counts.find((c) => c.offerId === id && c.status === status)?._count ?? 0;
        res.json(offers.map((o) => ({ ...o, pending: count(o.id, 'PENDING'), sent: count(o.id, 'SENT'), skipped: count(o.id, 'SKIPPED') })));
    }));
    router.post('/', json, route(async (req, res) => {
        const offer = await prisma.offer.create({ data: { ...await input(req), createdById: req.user!.id }, omit: { image: true } });
        res.status(201).json(offer);
    }));
    router.put('/:id', json, route(async (req, res) => {
        const id = idParam(req);
        await draft(id);
        res.json(await prisma.offer.update({ where: { id, status: 'DRAFT' }, data: await input(req), omit: { image: true } }));
    }));
    router.delete('/:id', route(async (req, res) => {
        const id = idParam(req);
        await draft(id);
        await prisma.offer.delete({ where: { id, status: 'DRAFT' } });
        res.sendStatus(204);
    }));
    router.put('/:id/image', express.raw({ type: () => true, limit: IMAGE_MAX }), route(async (req, res) => {
        const id = idParam(req), type = Buffer.isBuffer(req.body) ? isImage(req.body) : null;
        if (!type) throw new BadRequest('Choose a JPG or PNG photo.');
        await draft(id);
        await prisma.offer.update({ where: { id, status: 'DRAFT' }, data: { image: new Uint8Array(req.body), imageType: type, mediaId: null, mediaAt: null } });
        res.sendStatus(204);
    }));
    router.get('/:id/image', route(async (req, res) => {
        const offer = await prisma.offer.findUnique({ where: { id: idParam(req) }, select: { image: true, imageType: true } });
        if (!offer?.image) return res.status(404).json({ error: 'Not found.' });
        return res.type(offer.imageType!).send(Buffer.from(offer.image));
    }));
    router.get('/:id/results', route(async (req, res) => {
        const id = idParam(req);
        const [messages, errors, [reply]] = await Promise.all([
            prisma.message.groupBy({ by: ['status'], where: { offerId: id }, _count: true }),
            prisma.message.groupBy({ by: ['errorCode'], where: { offerId: id, status: 'failed' }, _count: true }),
            // A reply is anything the client wrote in the three days after the offer.
            prisma.$queryRaw<{ replied: number; stopped: number }[]>`SELECT
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "Message" i WHERE i."contactId" = m."contactId" AND i.direction = 'IN' AND i."sentAt" >= date_trunc('second', m."sentAt") AND i."sentAt" < m."sentAt" + interval '3 days'))::int AS replied,
                count(*) FILTER (WHERE c."optedOutAt" >= date_trunc('second', m."sentAt") AND c."optedOutAt" < m."sentAt" + interval '3 days')::int AS stopped
                FROM "Message" m JOIN "Contact" c ON c.id = m."contactId" WHERE m."offerId" = ${id}`,
        ]);
        res.json({ statuses: Object.fromEntries(messages.map((m) => [m.status, m._count])), errors: errors.map((e) => ({ code: e.errorCode, count: e._count })), ...reply });
    }));
    router.post('/:id/submit-template', route(async (req, res) => {
        const id = idParam(req), offer = await draft(id);
        if (!meta.accessToken) throw new BadRequest('WhatsApp is not connected yet.');
        const { connected, templates: all } = await templates();
        if (!connected) throw new BadRequest("Your templates couldn't be read from WhatsApp. Try again.");
        const source = sampleSource(settings.companyName, offer.templateName);
        if (!source || all.find((t) => t.name === offer.templateName && t.language === offer.language)?.status !== 'SAMPLE') throw new BadRequest('This template is already with Meta.');
        const { image, imageType } = await prisma.offer.findUniqueOrThrow({ where: { id }, select: { image: true, imageType: true } });
        const photo = source.components.some((c: any) => c.format === 'IMAGE');
        if (photo && !image) throw new BadRequest('Add a photo and save first. Meta wants to see an example.');
        const problem = await submitTemplate(meta, send, source, photo ? { bytes: image!, type: imageType! } : null);
        await audit(req, 'template_submit', { name: source.name, ok: !problem });
        if (problem) throw new BadRequest(problem);
        res.sendStatus(204);
    }));
    router.post('/:id/test', json, route(async (req, res) => {
        const staff = await prisma.staffNumber.findUnique({ where: { phone: String(req.body?.phone ?? '') } });
        if (!staff) throw new BadRequest('Choose one of your staff numbers.');
        const { offer, template, values } = await ready(idParam(req));
        const media = template.header === 'IMAGE' ? await ensureMedia(prisma, meta, send, offer.id) : { id: null };
        if (!('id' in media)) throw new BadRequest('WhatsApp did not accept the photo. Try another one.');
        const result = await sendMessage(meta, send, staff.phone, messageContent(template, values, { firm: 'Test Firm', contact: staff.label }, media.id), 'test');
        await audit(req, 'offer_test', { offerId: offer.id, result: result.kind });
        if (result.kind === 'refused') throw new BadRequest(`WhatsApp refused the test${result.code ? ` (${result.code})` : ''}.`);
        if (result.kind !== 'sent') throw new BadRequest('WhatsApp did not confirm the test. Check the phone before trying again.');
        res.sendStatus(204);
    }));
    router.post('/:id/start', json, route(async (req, res) => {
        const id = idParam(req);
        const ids = [...new Set((Array.isArray(req.body?.contactIds) ? req.body.contactIds : []).filter((v: unknown) => Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= 2_147_483_647))] as number[];
        if (!ids.length) throw new BadRequest('Choose at least one client.');
        if (ids.length > 10_000) throw new BadRequest('Choose at most 10,000 clients.');
        const { template, values } = await ready(id);
        const contacts = await prisma.contact.findMany({ where: { AND: [agreed, { id: { in: ids } }] }, include: withFirm });
        if (contacts.length !== ids.length) throw new BadRequest('Some of these clients have opted out or not agreed. Refresh the list and check it again.');
        const long = contacts.find((c) => render(template, values, personOf(c)).length > 1024);
        if (long) throw new BadRequest('The message is too long. WhatsApp allows 1,024 characters.');
        const started = await prisma.$transaction(async (tx) => {
            const { count } = await tx.offer.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'SENDING', startedAt: new Date(), template: template as unknown as Prisma.InputJsonObject } });
            if (count) await tx.offerRecipient.createMany({ data: contacts.map((c) => ({ offerId: id, contactId: c.id })) });
            return count;
        });
        if (!started) throw new BadRequest('This offer was already started.');
        await audit(req, 'offer_start', { offerId: id, people: contacts.length });
        onWork?.();
        res.json({ people: contacts.length, startsAt: nextOpen(new Date(), settings.from, settings.to) });
    }));
    const change = (action: string, from: string, data: Prisma.OfferUpdateManyMutationInput) => router.post(`/:id/${action}`, route(async (req, res) => {
        const id = idParam(req);
        const { count } = await prisma.offer.updateMany({ where: { id, status: from }, data });
        if (!count) throw new BadRequest('The offer has changed. Refresh the page.');
        await audit(req, `offer_${action}`, { offerId: id });
        onWork?.();
        res.sendStatus(204);
    }));
    change('pause', 'SENDING', { status: 'PAUSED', pauseReason: null });
    change('resume', 'PAUSED', { status: 'SENDING', pauseReason: null });
    return router;
}
