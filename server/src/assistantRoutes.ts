import type { Prisma, PrismaClient } from '@prisma/client';
import express, { type Request, type RequestHandler, type Response } from 'express';
import type { Ask } from './ai.js';
import { analytics } from './analytics.js';
import { decide, getSettings } from './assistant.js';
import { hasPrice } from './guard.js';

/** Everything the AI may know is on this page, so it has a size limit. It also keeps requests within Groq's free limits. */
const MAX_ALL = 8000;
interface Tools {
    prisma: PrismaClient; ask: Ask | null; company: string; host: RequestHandler; BadRequest: new (message: string) => Error;
    route: (handler: (req: Request, res: Response) => Promise<unknown>) => RequestHandler; idParam: (req: Request) => number;
    audit: (req: Request, action: string, detail: Prisma.InputJsonObject) => Promise<unknown>;
}
export function assistantRoutes({ prisma, ask, company, host, BadRequest, route, idParam, audit }: Tools) {
    const router = express.Router(), json = express.json({ limit: '100kb' });
    router.get('/', route(async (req, res) => {
        const settings = await getSettings(prisma);
        const [answers, { ai }] = await Promise.all([prisma.answer.findMany({ orderBy: { id: 'asc' } }), analytics(prisma, req.user!, 30)]);
        res.json({ connected: !!ask, company, autoReply: settings.autoReply, minConfidence: settings.minConfidence, answers, record: ai, max: MAX_ALL });
    }));
    router.put('/settings', host, json, route(async (req, res) => {
        const autoReply = req.body?.autoReply === true, minConfidence = Number(req.body?.minConfidence);
        if (!Number.isInteger(minConfidence) || minConfidence < 80 || minConfidence > 100) throw new BadRequest('Choose a number from 80 to 100.');
        if (autoReply && !ask) throw new BadRequest('Add the Groq key on the server first.');
        await getSettings(prisma);
        await prisma.settings.update({ where: { id: 1 }, data: { autoReply, minConfidence } });
        await audit(req, 'auto_reply', { autoReply, minConfidence });
        res.sendStatus(204);
    }));
    const save = async (req: Request, id?: number) => {
        const title = String(req.body?.title ?? '').replaceAll('\0', '').trim().slice(0, 150), text = String(req.body?.text ?? '').replaceAll('\0', '').trim(), auto = req.body?.auto === true;
        if (!title || !text) throw new BadRequest('Fill in both fields.');
        if (text.length > 1500) throw new BadRequest('An answer can have at most 1,500 characters.');
        if (auto && hasPrice(text)) throw new BadRequest("An answer with a price can't be sent automatically. Untick that option, and the team can still use it.");
        const others = await prisma.answer.findMany({ where: id ? { id: { not: id } } : {} });
        if (others.reduce((n, a) => n + a.title.length + a.text.length, title.length + text.length) > MAX_ALL) throw new BadRequest('All answers together can have at most 8,000 characters. Shorten or remove one.');
        const answer = id ? await prisma.answer.update({ where: { id }, data: { title, text, auto } }) : await prisma.answer.create({ data: { title, text, auto } });
        await audit(req, 'answer_save', { id: answer.id, auto });
        return answer;
    };
    router.post('/answers', json, route(async (req, res) => { res.status(201).json(await save(req)); }));
    router.put('/answers/:id', json, route(async (req, res) => { res.json(await save(req, idParam(req))); }));
    router.delete('/answers/:id', route(async (req, res) => {
        const id = idParam(req);
        await prisma.answer.delete({ where: { id } });
        await audit(req, 'answer_delete', { id });
        res.sendStatus(204);
    }));
    /** Shows what would happen with a message. Nothing is saved or sent to a client. */
    router.post('/try', json, route(async (req, res) => {
        const text = String(req.body?.text ?? '').trim().slice(0, 1000);
        if (!text) throw new BadRequest('Write a message first.');
        const settings = await getSettings(prisma);
        const result = await decide(ask, { company, answers: await prisma.answer.findMany({ orderBy: { id: 'asc' } }), turns: [{ from: 'client', text, type: 'text' }], names: [], minConfidence: settings.minConfidence });
        if ('retryMs' in result) throw new BadRequest("The AI isn't available right now, or its free limit is used up. Try again later.");
        res.json(result);
    }));
    return router;
}
