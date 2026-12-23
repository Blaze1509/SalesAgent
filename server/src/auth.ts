import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { PrismaClient, User } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';

const derive = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
const SESSION_DAYS = 7;
export const ROLES = ['HOST', 'SALES_ADMIN', 'SALES'] as const;
export const MIN_PASSWORD = 10;

declare global {
    namespace Express { interface Request { user?: User } }
}

export async function hashPassword(password: string) {
    const salt = randomBytes(16);
    return salt.toString('hex') + ':' + (await derive(password, salt, 64)).toString('hex');
}
async function matches(password: string, stored: string) {
    const [salt = '', hash = ''] = stored.split(':');
    const expected = Buffer.from(hash, 'hex');
    const actual = await derive(password, Buffer.from(salt, 'hex'), 64);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const cookie = (req: Request) => /(?:^|;\s*)sid=([\w-]{20,100})/.exec(req.headers.cookie ?? '')?.[1];

export function createAuth(prisma: PrismaClient, secureCookie: boolean) {
    const failures = new Map<string, { count: number; until: number }>();
    const WINDOW = 15 * 60_000;
    const blocked = (key: string, limit: number) => {
        const entry = failures.get(key);
        if (entry && entry.until < Date.now()) failures.delete(key);
        return (failures.get(key)?.count ?? 0) >= limit;
    };
    const fail = (key: string) => {
        if (failures.size > 10_000) failures.clear();
        const entry = failures.get(key) ?? { count: 0, until: Date.now() + WINDOW };
        entry.count++;
        failures.set(key, entry);
    };
    // Checked for unknown usernames too, so the response time does not reveal which usernames exist.
    const decoy = hashPassword(randomBytes(16).toString('hex'));
    const options = { httpOnly: true, sameSite: 'strict', secure: secureCookie, path: '/' } as const;

    return {
        async login(req: Request, res: Response) {
            const username = String(req.body?.username ?? '').trim().toLowerCase().slice(0, 50);
            const password = String(req.body?.password ?? '').slice(0, 200);
            const keys: [string, number][] = [[`${req.ip}|${username}`, 5], [`ip|${req.ip}`, 30]];
            if (keys.some(([key, limit]) => blocked(key, limit))) {
                return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
            }
            const user = await prisma.user.findUnique({ where: { username } });
            const ok = await matches(password, user?.passwordHash ?? await decoy);
            if (!user || !ok || !user.active) {
                keys.forEach(([key]) => fail(key));
                return res.status(401).json({ error: 'Wrong username or password.' });
            }
            failures.delete(keys[0]![0]);
            const token = randomBytes(32).toString('base64url');
            const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
            await prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
            await prisma.session.create({ data: { tokenHash: digest(token), userId: user.id, expiresAt } });
            res.cookie('sid', token, { ...options, expires: expiresAt });
            return res.json(publicUser(user));
        },
        async logout(req: Request, res: Response) {
            const token = cookie(req);
            if (token) await prisma.session.deleteMany({ where: { tokenHash: digest(token) } });
            res.clearCookie('sid', options);
            res.sendStatus(204);
        },
        async required(req: Request, res: Response, next: NextFunction) {
            const token = cookie(req);
            const session = token && await prisma.session.findUnique({ where: { tokenHash: digest(token) }, include: { user: true } });
            if (!session || session.expiresAt < new Date() || !session.user.active) {
                return res.status(401).json({ error: 'Please sign in.' });
            }
            req.user = session.user;
            next();
        },
    };
}

export const allow = (...roles: string[]) => (req: Request, res: Response, next: NextFunction) =>
    roles.includes(req.user!.role) ? next() : res.status(403).json({ error: 'You do not have access to this.' });

export const publicUser = (u: User) => ({ id: u.id, name: u.name, username: u.username, role: u.role, active: u.active });

/** Hosting without a command line: creates the first login from the settings, and only while there are no users at all. */
export async function createFirstHost(prisma: PrismaClient, username: string, password: string) {
    if (await prisma.user.count()) { console.warn('FIRST_HOST_PASSWORD is no longer needed. Remove it from the settings.'); return; }
    if (!/^[a-z0-9._-]{3,50}$/.test(username) || password.length < MIN_PASSWORD) throw new Error(`FIRST_HOST_USERNAME needs 3 to 50 lowercase letters or digits, and FIRST_HOST_PASSWORD at least ${MIN_PASSWORD} characters.`);
    await prisma.user.create({ data: { username, name: username, role: 'HOST', passwordHash: await hashPassword(password) } });
    console.log(`Created ${username} (HOST). Now remove FIRST_HOST_PASSWORD from the settings.`);
}
