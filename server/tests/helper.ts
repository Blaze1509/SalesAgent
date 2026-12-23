import type { AddressInfo } from 'node:net';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../src/app.js';
import type { Ask } from '../src/ai.js';
import { hashPassword } from '../src/auth.js';
import type { MetaConfig } from '../src/webhook.js';

export const meta: MetaConfig = { appSecret: 'test-app-secret', verifyToken: 'test-verify', phoneNumberId: '111', businessId: '222', agentUrl: 'http://agent.test/webhook', accessToken: 'test-token', apiVersion: 'v27.0', assistant: true };
export const PASSWORD = 'correct horse 1';

/** What the app's own calls to WhatsApp reach. Tests replace it; the default fails loudly. */
export const graph: { send: typeof fetch } = { send: async () => { throw new Error('No WhatsApp in tests'); } };

/** The AI behind the "Try it" box. */
export const brain: { ask: Ask } = { ask: async () => { throw new Error('No AI in tests'); } };

export async function setup() {
    const prisma = new PrismaClient();
    const server = createApp(prisma, meta, { production: false, trustProxy: 0, publicUrl: 'https://sales.test', ask: (...args) => brain.ask(...args), send: ((...args: Parameters<typeof fetch>) => graph.send(...args)) as typeof fetch }).listen(0, '127.0.0.1');
    await new Promise((ok) => server.once('listening', ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const passwordHash = await hashPassword(PASSWORD);
    const user = (username: string, role: string) => prisma.user.create({ data: { username, name: username, role, passwordHash } });
    const login = async (username: string) => {
        const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'app' }, body: JSON.stringify({ username, password: PASSWORD }) });
        const cookie = r.headers.get('set-cookie')!.split(';')[0]!;
        return async (method: string, path: string, body?: unknown) => {
            const raw = Buffer.isBuffer(body);
            const res = await fetch(base + '/api' + path, { method, headers: { Cookie: cookie, 'X-Requested-With': 'app', ...(body && !raw ? { 'Content-Type': 'application/json' } : {}) },
                body: raw ? new Uint8Array(body) : body ? JSON.stringify(body) : undefined });
            const text = await res.text();
            return { status: res.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text };
        };
    };
    return { prisma, base, user, login, close: async () => { server.closeAllConnections(); server.close(); await prisma.$disconnect(); } };
}
