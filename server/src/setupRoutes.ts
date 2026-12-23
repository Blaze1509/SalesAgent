import type { Prisma, PrismaClient } from '@prisma/client';
import express, { type Request, type RequestHandler, type Response } from 'express';
import { getNumber, setCallback } from './graph.js';
import type { MetaConfig } from './webhook.js';

interface Tools {
    prisma: PrismaClient; meta: MetaConfig; send: typeof fetch; ai: boolean; company: string; publicUrl: string; BadRequest: new (message: string) => Error;
    route: (handler: (req: Request, res: Response) => Promise<unknown>) => RequestHandler; audit: (req: Request, action: string, detail: Prisma.InputJsonObject) => Promise<unknown>;
}
/** What is ready and what is missing. Only yes or no: setting values never leave the server. */
export function setupRoutes({ prisma, meta, send, ai, company, publicUrl, BadRequest, route, audit }: Tools) {
    const router = express.Router();
    router.get('/', route(async (_req, res) => {
        const [number, staff, agreed, last, waitingStaff] = await Promise.all([
            meta.accessToken ? getNumber(meta, send) : null, prisma.staffNumber.count(), prisma.contact.count({ where: { consentAt: { not: null }, optedOutAt: null, firms: { some: {} } } }),
            prisma.message.findFirst({ where: { direction: 'IN' }, orderBy: { id: 'desc' }, select: { createdAt: true } }), prisma.forwardJob.count({ where: { status: 'PENDING' } }),
        ]);
        res.json({ company, receive: !!meta.appSecret, send: !!meta.accessToken, number, here: !!publicUrl && number?.callback === `${publicUrl}/webhook`, online: !!publicUrl, ai, agent: !!meta.agentUrl, staff, agreed, lastReceived: last?.createdAt ?? null, waitingStaff });
    }));
    /** Points this one number's messages here, or back to the address set in the Meta app. */
    router.post('/webhook', express.json(), route(async (req, res) => {
        const on = req.body?.on === true;
        if (!meta.accessToken) throw new BadRequest('Add the WhatsApp settings on the server first.');
        if (on && !publicUrl.startsWith('https://')) throw new BadRequest('This works only when the app is online.');
        const problem = await setCallback(meta, send, on ? `${publicUrl}/webhook` : '');
        await audit(req, 'webhook_address', { on, ok: !problem });
        if (problem) throw new BadRequest(problem);
        res.sendStatus(204);
    }));
    return router;
}
