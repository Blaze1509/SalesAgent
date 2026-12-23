import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { requestSuggestion } from './assistant.js';
import { STOPPED_MARKETING, stopsOffer } from './graph.js';
import { pauseOffer, pauseText, stopMarketing } from './offers.js';
import { createQueue } from './queue.js';

export interface MetaConfig { appSecret: string; verifyToken: string; phoneNumberId: string; businessId: string; agentUrl: string; accessToken: string; apiVersion: string; /** Ask the AI about new client messages. */ assistant?: boolean }

export const sign = (raw: Buffer | string, secret: string) => 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
export function validSignature(raw: Buffer, header: string | undefined, secret: string) {
    if (!secret || !header) return false;
    const a = Buffer.from(header), b = Buffer.from(sign(raw, secret));
    return a.length === b.length && timingSafeEqual(a, b);
}

const STOP = /^(stop|stop offers|unsubscribe|opt ?out|बंद करो|बंद करें|બંધ કરો)[.! ]*$/iu;
const START = /^(start|start offers|subscribe)[.! ]*$/iu;
/** Only a real CallFlow link command: "LINK <signed token>". A client who writes "link please" is still a client. */
const LINK_COMMAND = /^\s*LINK\s+[\w-]+\.[\w-]+\.[\w-]+\s*$/i;
const STATUS_ORDER = ['sent', 'delivered', 'read'];

function content(msg: any): { text: string; mediaId?: string } {
    const media = msg[msg.type];
    switch (msg.type) {
        case 'text': return { text: msg.text?.body ?? '' };
        case 'button': return { text: msg.button?.text ?? '' };
        case 'interactive': return { text: msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title ?? '' };
        case 'reaction': return { text: msg.reaction?.emoji ?? '' };
        case 'image': case 'video': case 'document': case 'audio': case 'sticker':
            return { text: media?.caption ?? media?.filename ?? '', mediaId: media?.id };
        default: return { text: '' };
    }
}

/** Saves client messages and queues staff messages. Safe to repeat: Meta delivers the same event more than once. */
export async function receive(prisma: PrismaClient, payload: any, config: MetaConfig) {
    if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return;
    for (const entry of payload.entry) {
        if (entry?.id !== config.businessId || !Array.isArray(entry.changes)) continue;
        for (const change of entry.changes) {
            const value = change?.value;
            if (change?.field !== 'messages' || value?.metadata?.phone_number_id !== config.phoneNumberId) continue;
            for (const msg of Array.isArray(value.messages) ? value.messages : []) {
                if (typeof msg?.id !== 'string' || !msg.id || msg.id.length > 255 || typeof msg.type !== 'string' || !/^\d{8,15}$/.test(msg.from ?? '')) continue;
                const linking = msg.type === 'text' && LINK_COMMAND.test(msg.text?.body ?? '');
                if (linking || await prisma.staffNumber.findUnique({ where: { phone: msg.from } })) {
                    await prisma.forwardJob.createMany({ skipDuplicates: true, data: [{ waId: msg.id, payload: JSON.stringify({
                        object: payload.object, entry: [{ id: entry.id, changes: [{ field: 'messages', value: {
                            messaging_product: 'whatsapp', metadata: value.metadata,
                            contacts: (value.contacts ?? []).filter((c: any) => c?.wa_id === msg.from), messages: [msg],
                        } }] }],
                    }) }] });
                } else {
                    await saveClientMessage(prisma, msg, value.contacts?.find((c: any) => c?.wa_id === msg.from)?.profile?.name, !!config.assistant);
                }
            }
            for (const status of Array.isArray(value.statuses) ? value.statuses : []) await saveStatus(prisma, status);
        }
    }
}

async function saveClientMessage(prisma: PrismaClient, msg: any, profileName: unknown, assistant: boolean) {
    const seconds = Number(msg.timestamp);
    const now = Date.now();
    const sentAt = new Date(Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(seconds * 1000, now) : now);
    // PostgreSQL text cannot hold NUL characters.
    const clean = (value: unknown, max: number) => String(value ?? '').replaceAll('\0', '').slice(0, max);
    const { text, mediaId } = content(msg);
    await prisma.$transaction(async (tx) => {
        await tx.contact.createMany({ data: [{ phone: msg.from }], skipDuplicates: true });
        const contact = await tx.contact.findUniqueOrThrow({ where: { phone: msg.from } });
        const saved = await tx.message.createMany({ skipDuplicates: true, data: [{
            waId: msg.id, contactId: contact.id, direction: 'IN', type: clean(msg.type, 20), text: clean(text, 4096),
            mediaId: mediaId ? clean(mediaId, 255) : null, sentAt,
        }] });
        if (!saved.count) return;
        await tx.contact.update({ where: { id: contact.id }, data: {
            unread: { increment: 1 }, ...(profileName ? { profileName: clean(profileName, 200) } : {}),
        } });
        const newer = (field: 'lastMessageAt' | 'lastInboundAt') => tx.contact.updateMany({
            where: { id: contact.id, OR: [{ [field]: null }, { [field]: { lt: sentAt } }] }, data: { [field]: sentAt },
        });
        await newer('lastMessageAt');
        // A reaction alone is not counted as opening the 24-hour window.
        if (msg.type !== 'reaction') await newer('lastInboundAt');

        // Events can arrive late or out of order, so the client's latest choice wins by message time.
        const command = clean(text, 100).trim();
        // STOP, START and reactions need no answer. A message older than our last reply has already been seen by the person who replied. Offers and automatic replies don't count.
        const needsAnswer = msg.type !== 'reaction' && !STOP.test(command) && !START.test(command)
            && !await tx.message.findFirst({ where: { contactId: contact.id, direction: 'OUT', offerId: null, auto: false, sentAt: { gte: sentAt }, status: { notIn: ['failed', 'unknown'] } }, select: { id: true } });
        if (needsAnswer) {
            await tx.contact.updateMany({ where: { id: contact.id, waitingSince: null }, data: { waitingSince: sentAt } });
        }
        if (assistant && msg.type !== 'reaction') await requestSuggestion(tx, contact.id, needsAnswer ? (await tx.message.findUniqueOrThrow({ where: { waId: msg.id }, select: { id: true } })).id : null);
        if (STOP.test(command)) {
            const { count } = await tx.contact.updateMany({
                where: { id: contact.id, AND: [
                    { OR: [{ optedOutAt: null }, { optedOutAt: { lt: sentAt } }] },
                    { OR: [{ consentAt: null }, { consentAt: { lte: sentAt } }, { consentSource: null }, { consentSource: { not: 'Client sent START' } }] },
                ] },
                data: { optedOutAt: sentAt },
            });
            if (count) await tx.auditLog.create({ data: { action: 'opt_out', detail: { contactId: contact.id, by: 'client' } } });
        } else if (START.test(command)) {
            const { count } = await tx.contact.updateMany({
                where: { id: contact.id, OR: [{ optedOutAt: null }, { optedOutAt: { lt: sentAt } }] },
                data: { optedOutAt: null, consentAt: sentAt, consentSource: 'Client sent START' },
            });
            if (count) await tx.auditLog.create({ data: { action: 'opt_in', detail: { contactId: contact.id, by: 'client' } } });
        }
    });
}

/** A reply that failed, or may have, did not answer the client. */
export async function waitAgain(prisma: PrismaClient, contactId: number) {
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    await prisma.contact.updateMany({ where: { id: contactId, waitingSince: null }, data: { waitingSince: contact.lastInboundAt } });
}

async function saveStatus(prisma: PrismaClient, status: any) {
    if (typeof status?.id !== 'string') return;
    // The update can arrive before the send request returns, so our own id, echoed back by Meta, also finds the message.
    const ownId = Number(/^msg:(\d{1,9})$/.exec(status.biz_opaque_callback_data ?? '')?.[1]);
    const message = await prisma.message.findFirst({ where: { direction: 'OUT', OR: [{ waId: status.id }, ...(ownId ? [{ id: ownId, waId: { startsWith: 'local:' } }] : [])] } });
    if (!message) return;
    const where = { id: message.id };
    if (message.waId !== status.id) await prisma.message.updateMany({ where, data: { waId: status.id } });
    if (status.status === 'failed') {
        const code = Number(status.errors?.[0]?.code) || null;
        const { count } = await prisma.message.updateMany({ where: { ...where, OR: [{ status: null }, { status: { notIn: ['delivered', 'read', 'failed'] } }] },
            data: { status: 'failed', errorCode: code } });
        if (!count) return;
        if (!message.offerId) return void await waitAgain(prisma, message.contactId);
        if (stopsOffer(code)) await pauseOffer(prisma, message.offerId, pauseText(code!));
        if (code === STOPPED_MARKETING) await stopMarketing(prisma, message.contactId);
        return;
    }
    const rank = STATUS_ORDER.indexOf(status.status);
    if (rank < 0) return;
    // Status only moves forward: a late "delivered" never replaces "read".
    await prisma.message.updateMany({
        where: { ...where, OR: [{ status: null }, { status: { notIn: STATUS_ORDER.slice(rank) } }] },
        data: { status: status.status, errorCode: null },
    });
}

/** Passes queued staff messages to the CallFlow agent, signed the way Meta signs them. The agent ignores repeats. */
export function createForwarder(prisma: PrismaClient, config: MetaConfig, send: typeof fetch = fetch) {
    return createQueue('staff message', async () => {
        if (!config.agentUrl) return null;
        // WhatsApp only allows free replies for 24 hours, so older messages are useless to the agent.
        await prisma.forwardJob.updateMany({ where: { status: 'PENDING', createdAt: { lt: new Date(Date.now() - 23 * 3_600_000) } }, data: { status: 'FAILED', payload: null } });
        const jobs = await prisma.forwardJob.findMany({ where: { status: 'PENDING', nextAttemptAt: { lte: new Date() } }, orderBy: { createdAt: 'asc' }, take: 20 });
        for (const job of jobs) {
            const body = job.payload!;
            let ok = false;
            try {
                const response = await send(config.agentUrl, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(10_000),
                    headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sign(body, config.appSecret) } });
                ok = response.ok;
            } catch { /* retried below */ }
            await prisma.forwardJob.update({ where: { waId: job.waId }, data: ok ? { status: 'DONE', payload: null }
                : { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + Math.min(600_000, 5_000 * 2 ** job.attempts)) } });
        }
        const next = await prisma.forwardJob.findFirst({ where: { status: 'PENDING' }, orderBy: { nextAttemptAt: 'asc' }, select: { nextAttemptAt: true } });
        return next?.nextAttemptAt ?? null;
    });
}
