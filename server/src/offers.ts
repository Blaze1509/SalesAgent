import { Prisma, type PrismaClient } from '@prisma/client';
import { sendMessage, STOPPED_MARKETING, stopsOffer, uploadImage } from './graph.js';
import { createQueue } from './queue.js';
import { messageContent, render, type Template, type Values } from './templates.js';
import type { MetaConfig } from './webhook.js';

const DAY = 86_400_000;
const INDIA = 5.5 * 3_600_000;
/** Meta keeps an uploaded photo for 30 days. */
const MEDIA_MS = 25 * DAY;
/** This many refusals in a row pause the offer, even when each looks like the client's own problem. */
const REFUSALS = 5;

/** Now when it is inside the sending hours in India, otherwise the next opening time. */
export function nextOpen(now: Date, from: number, to: number) {
    const india = now.getTime() + INDIA, midnight = Math.floor(india / DAY) * DAY, hour = (india - midnight) / 3_600_000;
    if (hour >= from && hour < to) return now;
    return new Date(midnight + (hour < from ? 0 : DAY) + from * 3_600_000 - INDIA);
}

/** Different people sent an offer in the last 24 hours. */
export async function sentToday(prisma: PrismaClient) {
    const [row] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(DISTINCT "contactId")::int AS n FROM "Message"
        WHERE "offerId" IS NOT NULL AND "sentAt" > ${new Date(Date.now() - DAY)} AND status IS DISTINCT FROM 'failed'`;
    return row!.n;
}

export const personOf = (contact: { profileName: string | null; firms: { name: string; contactName: string | null }[] }) => {
    const firm = contact.firms[0];
    return { firm: firm?.name ?? contact.profileName ?? 'there', contact: firm?.contactName || firm?.name || contact.profileName || 'there' };
};
export const withFirm = { firms: { orderBy: { id: 'asc' as const }, take: 1, select: { name: true, contactName: true } } };

/** Uploads the photo when WhatsApp does not have it yet. */
export async function ensureMedia(prisma: PrismaClient, config: MetaConfig, send: typeof fetch, offerId: number) {
    const offer = await prisma.offer.findUniqueOrThrow({ where: { id: offerId } });
    if (offer.mediaId && offer.mediaAt && offer.mediaAt.getTime() > Date.now() - MEDIA_MS) return { id: offer.mediaId };
    if (!offer.image) return { code: null, retry: false };
    const result = await uploadImage(config, send, offer.image, offer.imageType!);
    if ('id' in result) await prisma.offer.update({ where: { id: offerId }, data: { mediaId: result.id, mediaAt: new Date() } });
    return result;
}

export const pauseOffer = (prisma: PrismaClient, id: number, reason: string) =>
    prisma.offer.updateMany({ where: { id, status: 'SENDING' }, data: { status: 'PAUSED', pauseReason: reason } });

interface Options { send?: typeof fetch; onChange?: () => void; dailyLimit: number; from: number; to: number }

/** Sends started offers one person at a time, within the daily limit and the sending hours. */
export function createOfferSender(prisma: PrismaClient, config: MetaConfig, { send = fetch, onChange = () => {}, dailyLimit, from, to }: Options) {
    return createQueue('offer', async () => {
        if (!config.accessToken) return null;
        const offer = await prisma.offer.findFirst({ where: { status: 'SENDING' }, orderBy: { startedAt: 'asc' }, omit: { image: true } });
        if (!offer) return null;
        const recipient = await prisma.offerRecipient.findFirst({ where: { offerId: offer.id, status: 'PENDING' }, orderBy: { contactId: 'asc' } });
        if (!recipient) {
            await prisma.offer.updateMany({ where: { id: offer.id, status: 'SENDING' }, data: { status: 'DONE', finishedAt: new Date() } });
            onChange();
            return new Date(0);
        }
        const open = nextOpen(new Date(), from, to);
        if (open.getTime() > Date.now()) return open;
        if (await sentToday(prisma) >= dailyLimit) {
            const oldest = await prisma.message.findFirst({ where: { offerId: { not: null }, sentAt: { gt: new Date(Date.now() - DAY) }, status: { not: 'failed' } }, orderBy: { sentAt: 'asc' } });
            return new Date(Math.max(Date.now() + 60_000, (oldest?.sentAt.getTime() ?? 0) + DAY + 1000));
        }

        const template = offer.template as unknown as Template, values = offer.values as Values;
        let mediaId: string | null = null;
        if (template.header === 'IMAGE') {
            const media = await ensureMedia(prisma, config, send, offer.id);
            if (!('id' in media)) {
                if (media.retry) return new Date(Date.now() + 60_000);
                await pauseOffer(prisma, offer.id, `WhatsApp refused the photo${media.code ? ` (${media.code})` : ''}.`);
                onChange();
                return new Date(0);
            }
            mediaId = media.id;
        }

        // Consent is checked in the same step that creates the message, so a STOP that arrived a moment ago still counts.
        const claimed = await prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM "Contact" WHERE id = ${recipient.contactId} FOR UPDATE`;
            const contact = await tx.contact.findUniqueOrThrow({ where: { id: recipient.contactId }, include: withFirm });
            const allowed = contact.consentAt && !contact.optedOutAt;
            const { count } = await tx.offerRecipient.updateMany({ where: { offerId: offer.id, contactId: contact.id, status: 'PENDING' }, data: { status: allowed ? 'SENT' : 'SKIPPED' } });
            if (!count || !allowed) return null;
            const person = personOf(contact), key = `offer-${offer.id}-${contact.id}`;
            const message = await tx.message.create({ data: { waId: `local:${key}`, clientKey: key, contactId: contact.id, direction: 'OUT', type: 'template',
                text: render(template, values, person), status: 'sending', sentAt: new Date(), sentById: offer.createdById, offerId: offer.id } });
            return { message, person, phone: contact.phone };
        });
        if (!claimed) { onChange(); return new Date(0); }

        const { message } = claimed;
        const result = await sendMessage(config, send, claimed.phone, messageContent(template, values, claimed.person, mediaId), `msg:${message.id}`);
        const set = (data: Prisma.MessageUpdateManyMutationInput) => prisma.message.updateMany({ where: { id: message.id, status: 'sending' }, data });
        // Not accepted for a reason that is not this client's: put them back in line.
        const putBack = () => prisma.$transaction([
            prisma.message.deleteMany({ where: { id: message.id, waId: { startsWith: 'local:' } } }),
            prisma.offerRecipient.update({ where: { offerId_contactId: { offerId: offer.id, contactId: message.contactId } }, data: { status: 'PENDING' } }),
        ]);
        let next = new Date(0);
        if (result.kind === 'sent') {
            await prisma.message.updateMany({ where: { id: message.id, waId: { startsWith: 'local:' } }, data: { waId: result.waId } });
            await set({ status: 'accepted' });
        } else if (result.kind === 'unknown') {
            await set({ status: 'unknown' });
        } else if (result.kind === 'later') {
            await putBack();
            next = new Date(Date.now() + 60_000);
        } else if (stopsOffer(result.code)) {
            await putBack();
            await pauseOffer(prisma, offer.id, pauseText(result.code!));
        } else {
            await set({ status: 'failed', errorCode: result.code });
            if (result.code === STOPPED_MARKETING) await stopMarketing(prisma, message.contactId);
        }
        if (result.kind === 'refused' || result.kind === 'unknown') {
            const recent = await prisma.message.findMany({ where: { offerId: offer.id }, orderBy: { id: 'desc' }, take: REFUSALS, select: { status: true } });
            if (recent.length === REFUSALS && recent.every((m) => m.status === 'failed' || m.status === 'unknown')) await pauseOffer(prisma, offer.id, `The last ${REFUSALS} messages did not go through. Check the problem before going on.`);
        }
        onChange();
        return next;
    });
}

export function pauseText(code: number) {
    if (code === 131042) return 'WhatsApp could not charge your account. Check the payment method in Meta, then continue.';
    if (code === 190) return 'The WhatsApp connection expired. A new access token is needed.';
    if (code === 131048 || code === 368) return 'WhatsApp is limiting your number because too many people blocked or reported it. Do not continue today.';
    if (code >= 132000 && code < 133000) return `WhatsApp refused the template (${code}). Check that it is still approved.`;
    return `WhatsApp refused the message (${code}).`;
}

/** The client switched off marketing in WhatsApp itself, which counts the same as STOP. */
export async function stopMarketing(prisma: PrismaClient, contactId: number) {
    const { count } = await prisma.contact.updateMany({ where: { id: contactId, optedOutAt: null }, data: { optedOutAt: new Date() } });
    if (count) await prisma.auditLog.create({ data: { action: 'opt_out', detail: { contactId, by: 'whatsapp settings' } } });
}
