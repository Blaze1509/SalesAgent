// npm run user:create -- <username> <HOST|SALES_ADMIN|SALES> "<full name>"   (asks for the password)
import { createInterface } from 'node:readline/promises';
import { PrismaClient } from '@prisma/client';
import { hashPassword, MIN_PASSWORD, ROLES } from '../src/auth.js';

const [username = '', role = '', name = ''] = process.argv.slice(2);
if (!/^[a-z0-9._-]{3,50}$/.test(username) || !(ROLES as readonly string[]).includes(role) || !name) {
    console.error('Usage: npm run user:create -- <username> <HOST|SALES_ADMIN|SALES> "<full name>"');
    process.exit(1);
}
const input = createInterface({ input: process.stdin, output: process.stdout });
const password = await input.question(`Password (at least ${MIN_PASSWORD} characters): `);
input.close();
if (password.length < MIN_PASSWORD) { console.error('That password is too short.'); process.exit(1); }
const prisma = new PrismaClient();
await prisma.user.create({ data: { username, role, name, passwordHash: await hashPassword(password) } });
await prisma.$disconnect();
console.log(`Created ${username} (${role}).`);
