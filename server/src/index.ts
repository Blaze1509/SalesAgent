import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { createAi } from './ai.js';
import { createApp } from './app.js';
import { createAssistant, getSettings } from './assistant.js';
import { createFirstHost } from './auth.js';
import { createOfferSender } from './offers.js';
import { createChanges } from './queue.js';
import { createSender } from './sender.js';
import { createForwarder, type MetaConfig } from './webhook.js';

const env = process.env;
const meta: MetaConfig = {
    appSecret: env.META_APP_SECRET ?? '', verifyToken: env.META_WEBHOOK_VERIFY_TOKEN ?? '',
    phoneNumberId: env.META_PHONE_NUMBER_ID ?? '', businessId: env.META_BUSINESS_ACCOUNT_ID ?? '', agentUrl: env.CALLFLOW_AGENT_URL ?? '',
    accessToken: env.META_ACCESS_TOKEN ?? '', apiVersion: env.META_API_VERSION || 'v27.0', assistant: true,
};
const set = [meta.appSecret, meta.phoneNumberId, meta.businessId].filter(Boolean).length;
if (set > 0 && (set < 3 || !meta.verifyToken)) throw new Error('Set META_APP_SECRET, META_PHONE_NUMBER_ID, META_BUSINESS_ACCOUNT_ID and META_WEBHOOK_VERIFY_TOKEN together, or none of the first three.');
if (!set) console.warn('META_ settings are empty: WhatsApp messages will not be received.');
if (!/^v\d+\.\d+$/.test(meta.apiVersion)) throw new Error('META_API_VERSION must look like v27.0.');
if (meta.accessToken && !set) throw new Error('META_ACCESS_TOKEN also needs the other four META_ values.');
if (set && !meta.accessToken) console.warn('META_ACCESS_TOKEN is empty: replies cannot be sent.');
if (set && !meta.agentUrl) console.warn('CALLFLOW_AGENT_URL is empty: staff messages wait here and expire after 23 hours.');

const prisma = new PrismaClient();
const forwarder = createForwarder(prisma, meta);
const changes = createChanges();
const sender = createSender(prisma, meta, fetch, changes.bump);
const offers = { companyName: env.COMPANY_NAME || 'whatsapp_sales', dailyLimit: Number(env.OFFER_DAILY_LIMIT) || 200, from: 10, to: 19 };
const offerSender = createOfferSender(prisma, meta, { ...offers, onChange: changes.bump });
const ask = env.GROQ_API_KEY ? createAi({ key: env.GROQ_API_KEY, model: env.GROQ_MODEL || 'openai/gpt-oss-120b', checkModel: env.GROQ_CHECK_MODEL || 'openai/gpt-oss-20b' }) : null;
if (!ask) console.warn('GROQ_API_KEY is empty: no AI drafts or automatic replies.');
const assistant = createAssistant(prisma, ask, { company: offers.companyName, canSend: !!meta.accessToken, onChange: changes.bump, onReply: () => void sender.drain() });
// Render sets RENDER_EXTERNAL_URL itself.
const publicUrl = (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
await getSettings(prisma);
if (env.FIRST_HOST_PASSWORD) await createFirstHost(prisma, env.FIRST_HOST_USERNAME || 'owner', env.FIRST_HOST_PASSWORD);
const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'dist');
const app = createApp(prisma, meta, { production: env.NODE_ENV === 'production', trustProxy: Number(env.TRUST_PROXY) || 0, webDir, changes, offers, ask, publicUrl, onWork: () => { void assistant.drain(); void forwarder.drain(); void sender.drain(); void offerSender.drain(); } });
const port = Number(env.PORT) || 4100;
// Development stays on this computer; hosting needs every interface.
const server = app.listen(port, env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1', () => console.log(`WhatsApp sales server on http://127.0.0.1:${port}`));
server.on('error', (error: NodeJS.ErrnoException) => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. The app is probably running already: open http://127.0.0.1:${port}` : error);
    process.exit(1);
});
forwarder.start();
sender.start();
offerSender.start();
assistant.start();
// Free hosting stops a server nobody visits, which would also stop an offer halfway. It stays awake only while an offer is being sent.
if (publicUrl) setInterval(() => { if (offerSender.busy()) fetch(`${publicUrl}/live`, { signal: AbortSignal.timeout(20_000) }).catch(() => {}); }, 600_000).unref();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
    forwarder.stop();
    sender.stop();
    offerSender.stop();
    assistant.stop();
    server.close(() => { void prisma.$disconnect().then(() => process.exit(0)); });
    setTimeout(() => process.exit(1), 10_000).unref();
});
