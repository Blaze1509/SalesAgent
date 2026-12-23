import type { Prisma, PrismaClient } from '@prisma/client';
import ExcelJS from 'exceljs';
import { normalizePhone } from './phone.js';

const MAX_ROWS = 5000;
/** Column names from CallFlow's sales export and its import template, letters and digits only. */
const COLUMNS: Record<string, string> = {
    firmname: 'name', gstnumber: 'gstNo', gstno: 'gstNo', contactperson1name: 'contactName',
    contactperson1number: 'contactNumber', whatsappnumber: 'whatsapp', city: 'city', area: 'area', createdby: 'owner',
};
export class ImportError extends Error {}

function text(value: ExcelJS.CellValue): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number') return value.toLocaleString('fullwide', { useGrouping: false });
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'object') {
        if ('richText' in value) return value.richText.map((part) => part.text).join('').trim();
        if ('text' in value) return text(value.text as ExcelJS.CellValue);
        if ('result' in value) return text(value.result as ExcelJS.CellValue);
        return '';
    }
    return String(value).trim();
}

export interface ImportRow {
    row: number; name: string; gstNo: string | null; contactName: string | null; city: string | null; area: string | null;
    phone: string | null; owner: string; problem?: string;
}

export async function parseWorkbook(file: Buffer): Promise<ImportRow[]> {
    const workbook = new ExcelJS.Workbook();
    try { await workbook.xlsx.load(file as unknown as ExcelJS.Buffer); } catch { throw new ImportError('This is not a readable .xlsx file.'); }
    const sheet = workbook.getWorksheet('Sales Entries') ?? workbook.worksheets[0];
    if (!sheet) throw new ImportError('The file has no sheets.');
    if (sheet.rowCount > MAX_ROWS + 1) throw new ImportError(`Import at most ${MAX_ROWS} firms at a time.`);
    const columns: [number, string][] = [];
    sheet.getRow(1).eachCell((cell, index) => {
        const field = COLUMNS[text(cell.value).toLowerCase().replace(/[^a-z0-9]/g, '')];
        if (field && !columns.some(([, used]) => used === field)) columns.push([index, field]);
    });
    if (!columns.some(([, field]) => field === 'name')) throw new ImportError('The first row needs a "Firm Name" column.');
    const rows: ImportRow[] = [];
    sheet.eachRow((row, number) => {
        if (number === 1) return;
        const v: Record<string, string> = {};
        for (const [index, field] of columns) v[field] = text(row.getCell(index).value);
        if (!Object.values(v).some(Boolean)) return;
        const rawPhone = v.whatsapp || v.contactNumber || '';
        const phone = normalizePhone(rawPhone);
        rows.push({
            row: number, name: (v.name ?? '').slice(0, 255), gstNo: v.gstNo?.toUpperCase().replace(/\s/g, '') || null,
            contactName: v.contactName?.slice(0, 100) || null, city: v.city?.slice(0, 100) || null, area: v.area?.slice(0, 100) || null,
            phone, owner: (v.owner ?? '').toLowerCase(),
            ...(!phone && { problem: rawPhone ? `"${rawPhone.slice(0, 40)}" is not a valid number, so this firm can't be messaged` : 'No number, so this firm can\'t be messaged' }),
        });
    });
    return rows;
}

/** Works out what an import would do; with commit, saves it in one transaction. */
export async function importFirms(prisma: PrismaClient, rows: ImportRow[], options: { commit: boolean; consentSource: string | null; userId: number }) {
    return prisma.$transaction(async (tx) => {
        const [users, firms] = await Promise.all([
            tx.user.findMany({ select: { id: true, username: true } }),
            tx.firm.findMany({ include: { contact: { select: { phone: true } } } }),
        ]);
        const owners = new Map(users.map((u) => [u.username, u.id]));
        const byGst = new Map(firms.filter((f) => f.gstNo).map((f) => [f.gstNo!, f.id]));
        const key = (name: string, phone: string | null) => name.toLowerCase() + '|' + (phone ?? '');
        const byName = new Map(firms.filter((f) => !f.gstNo).map((f) => [key(f.name, f.contact?.phone ?? null), f.id]));
        const seen = new Set<string>();
        const result = { total: rows.length, created: 0, updated: 0, skipped: 0, withoutOwner: 0, optedOut: 0,
            notes: [] as { row: number; firm: string; note: string }[] };
        const accepted: { row: ImportRow; id?: number; ownerId?: number }[] = [];
        for (const row of rows) {
            const note = (message: string) => result.notes.push({ row: row.row, firm: row.name, note: message });
            const identity = row.gstNo ?? key(row.name, row.phone);
            const invalid = !row.name ? 'Skipped: no firm name'
                : row.gstNo && !/^[0-9A-Z]{15}$/.test(row.gstNo) ? 'Skipped: the GST number must have 15 letters and digits'
                : seen.has(identity) ? 'Skipped: the same firm is already higher up in this file' : null;
            if (invalid) { result.skipped++; note(invalid); continue; }
            seen.add(identity);
            if (row.problem) note(row.problem);
            const id = row.gstNo ? byGst.get(row.gstNo) : byName.get(identity);
            const ownerId = owners.get(row.owner);
            if (!ownerId && !(id && firms.find((f) => f.id === id)?.ownerId)) result.withoutOwner++;
            id ? result.updated++ : result.created++;
            accepted.push({ row, id, ownerId });
        }
        const phones = [...new Set(accepted.flatMap(({ row }) => row.phone ?? []))];
        result.optedOut = await tx.contact.count({ where: { phone: { in: phones }, optedOutAt: { not: null } } });
        if (!options.commit) return result;

        await tx.contact.createMany({ data: phones.map((phone) => ({ phone })), skipDuplicates: true });
        if (options.consentSource) {
            // Never overrides an opt-out, and keeps the first recorded consent.
            await tx.contact.updateMany({
                where: { phone: { in: phones }, consentAt: null, optedOutAt: null },
                data: { consentAt: new Date(), consentSource: options.consentSource },
            });
        }
        const contacts = new Map((await tx.contact.findMany({ where: { phone: { in: phones } }, select: { id: true, phone: true } })).map((c) => [c.phone, c.id]));
        const create: Prisma.FirmCreateManyInput[] = [];
        for (const { row, id, ownerId } of accepted) {
            const { name, gstNo, contactName, city, area } = row;
            const contactId = row.phone ? contacts.get(row.phone) : undefined;
            if (!id) create.push({ name, gstNo, contactName, city, area, contactId, ownerId });
            // Blank cells keep what is already saved.
            else await tx.firm.update({ where: { id }, data: { name, contactName: contactName ?? undefined, city: city ?? undefined, area: area ?? undefined, contactId, ownerId } });
        }
        if (create.length) await tx.firm.createMany({ data: create });
        await tx.auditLog.create({ data: { userId: options.userId, action: 'firms_import', detail: {
            created: result.created, updated: result.updated, skipped: result.skipped, consentSource: options.consentSource } } });
        return result;
    }, { timeout: 60_000 });
}
