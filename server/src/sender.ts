import type { PrismaClient } from '@prisma/client';
import { sendMessage } from './graph.js';
import { createQueue } from './queue.js';
import { waitAgain, type MetaConfig } from './webhook.js';

export const WINDOW_MS = 24 * 3_600_000;
/** Our own error codes, below Meta's range. */
const WINDOW_CLOSED = 1;
const STUCK_MS = 120_000;

/** Sends queued replies through the WhatsApp Cloud API. A message that may already have gone out is never sent again. */
export function createSender(prisma: PrismaClient, config: MetaConfig, send: typeof fetch = fetch, onChange: () => void = () => {}) {
    const finish = async (message: { id: number; contactId: number; offerId: number | null }, status: 'failed' | 'unknown', errorCode: number | null = null) => {
        const { count } = await prisma.message.updateMany({ where: { id: message.id, status: 'sending' }, data: { status, errorCode } });
        if (count && !message.offerId) await waitAgain(prisma, message.contactId);
    };

    async function sendOne(message: { id: number; contactId: number; offerId: number | null; text: string }) {
        const claimed = await prisma.message.updateMany({ where: { id: message.id, status: 'queued' }, data: { status: 'sending' } });
        if (!claimed.count) return;
        const contact = await prisma.contact.findUniqueOrThrow({ where: { id: message.contactId } });
        if (!contact.lastInboundAt || contact.lastInboundAt.getTime() + WINDOW_MS <= Date.now()) return finish(message, 'failed', WINDOW_CLOSED);

        const result = await sendMessage(config, send, contact.phone, { type: 'text', text: { body: message.text, preview_url: false } }, `msg:${message.id}`);
        if (result.kind === 'sent') {
            // A delivery update may have been saved already, so the status only changes from "sending".
            await prisma.message.updateMany({ where: { id: message.id, waId: { startsWith: 'local:' } }, data: { waId: result.waId } });
            await prisma.message.updateMany({ where: { id: message.id, status: 'sending' }, data: { status: 'accepted' } });
        } else if (result.kind === 'later') {
            await prisma.message.updateMany({ where: { id: message.id, status: 'sending' }, data: { status: 'queued', nextAttemptAt: new Date(Date.now() + 30_000) } });
        } else if (result.kind === 'unknown') {
            await finish(message, 'unknown');
        } else {
            await finish(message, 'failed', result.code);
        }
    }

    return createQueue('reply', async () => {
        if (!config.accessToken) return null;
        // Left over from a stopped server: it may or may not have gone out.
        const sending = await prisma.message.findMany({ where: { status: 'sending' }, orderBy: { updatedAt: 'asc' } });
        const stuck = sending.filter((m) => m.updatedAt.getTime() < Date.now() - STUCK_MS);
        for (const message of stuck) await finish(message, 'unknown');
        const queued = await prisma.message.findMany({ where: { status: 'queued', nextAttemptAt: { lte: new Date() } }, orderBy: { id: 'asc' }, take: 50 });
        // One at a time keeps the messages of a chat in order.
        for (const message of queued) { await sendOne(message); onChange(); }
        if (stuck.length) onChange();
        const next = await prisma.message.findFirst({ where: { status: 'queued' }, orderBy: { nextAttemptAt: 'asc' }, select: { nextAttemptAt: true } });
        const times = [next?.nextAttemptAt.getTime(), sending[stuck.length] && sending[stuck.length]!.updatedAt.getTime() + STUCK_MS + 1000].filter((v) => v !== undefined);
        return times.length ? new Date(Math.min(...times)) : null;
    });
}
