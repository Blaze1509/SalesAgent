import { Prisma, type PrismaClient, type User } from '@prisma/client';

/** Numbers for the last `days` days. A salesperson gets only their own firms' numbers. */
export async function analytics(prisma: PrismaClient, user: User, days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    const mine = (column: Prisma.Sql) => user.role === 'SALES' ? Prisma.sql`AND ${column} IN (SELECT "contactId" FROM "Firm" WHERE "ownerId" = ${user.id})` : Prisma.empty;
    const m = mine(Prisma.sql`m."contactId"`), s = mine(Prisma.sql`s."contactId"`), c = mine(Prisma.sql`c.id`);
    const [[offers], [chats], [speed], [ai], topics, team, byDay] = await Promise.all([
        prisma.$queryRaw<object[]>`SELECT count(*) FILTER (WHERE status NOT IN ('failed','unknown'))::int AS sent, count(*) FILTER (WHERE status IN ('delivered','read'))::int AS delivered,
            count(*) FILTER (WHERE status = 'read')::int AS read, count(*) FILTER (WHERE status = 'failed')::int AS failed,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "Message" i WHERE i."contactId" = m."contactId" AND i.direction = 'IN' AND i."sentAt" >= date_trunc('second', m."sentAt") AND i."sentAt" < m."sentAt" + interval '3 days'))::int AS replied
            FROM "Message" m WHERE "offerId" IS NOT NULL AND "sentAt" > ${since} ${m}`,
        prisma.$queryRaw<object[]>`SELECT count(DISTINCT m."contactId") FILTER (WHERE direction = 'IN')::int AS clients, count(*) FILTER (WHERE direction = 'IN')::int AS received,
            count(*) FILTER (WHERE direction = 'OUT' AND "offerId" IS NULL AND NOT auto AND status NOT IN ('failed','unknown'))::int AS people, count(*) FILTER (WHERE auto AND status NOT IN ('failed','unknown'))::int AS auto,
            (SELECT count(*)::int FROM "Contact" c WHERE c."optedOutAt" > ${since} ${c}) AS stopped, (SELECT count(*)::int FROM "Contact" c WHERE c."waitingSince" IS NOT NULL ${c}) AS waiting
            FROM "Message" m WHERE "sentAt" > ${since} ${m}`,
        // From the first unanswered message to the first reply that went through.
        prisma.$queryRaw<object[]>`WITH e AS (SELECT m."contactId", m.direction, m."sentAt", lag(m.direction) OVER (PARTITION BY m."contactId" ORDER BY m."sentAt", m.id) AS before
                FROM "Message" m WHERE m."offerId" IS NULL AND m.type <> 'reaction' AND (m.direction = 'IN' OR m.status NOT IN ('failed','unknown')) ${m}),
            w AS (SELECT extract(epoch FROM (SELECT min(o."sentAt") FROM e o WHERE o."contactId" = e."contactId" AND o.direction = 'OUT' AND o."sentAt" >= e."sentAt") - e."sentAt") AS took
                FROM e WHERE direction = 'IN' AND before IS DISTINCT FROM 'IN' AND "sentAt" > ${since})
            SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY took) / 60)::numeric)::int AS minutes, count(took)::int AS answered, count(*) FILTER (WHERE took > 7200)::int AS late FROM w`,
        prisma.$queryRaw<object[]>`SELECT count(*) FILTER (WHERE status = 'AUTO')::int AS auto, count(*) FILTER (WHERE status = 'USED')::int AS used, count(*) FILTER (WHERE status = 'CHANGED')::int AS changed,
            count(*) FILTER (WHERE status = 'IGNORED')::int AS ignored, count(*) FILTER (WHERE topic = 'probe')::int AS tricks,
            count(*) FILTER (WHERE safe AND status = 'USED')::int AS "safeUsed", count(*) FILTER (WHERE safe AND status IN ('USED','CHANGED','IGNORED'))::int AS "safeDecided",
            count(DISTINCT s."contactId") FILTER (WHERE topic IN ('price','order','callback'))::int AS leads FROM "Suggestion" s WHERE "createdAt" > ${since} ${s}`,
        prisma.$queryRaw<object[]>`SELECT topic, count(DISTINCT s."contactId")::int AS clients FROM "Suggestion" s WHERE topic IS NOT NULL AND "createdAt" > ${since} ${s} GROUP BY topic ORDER BY clients DESC, topic`,
        prisma.$queryRaw<object[]>`SELECT u.name, count(*)::int AS replies, count(DISTINCT m."contactId")::int AS clients FROM "Message" m JOIN "User" u ON u.id = m."sentById"
            WHERE m."offerId" IS NULL AND m.status NOT IN ('failed','unknown') AND m."sentAt" > ${since} ${m} GROUP BY u.id ORDER BY replies DESC, u.name`,
        prisma.$queryRaw<object[]>`SELECT to_char("sentAt" AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, count(*) FILTER (WHERE direction = 'IN')::int AS received,
            count(*) FILTER (WHERE direction = 'OUT' AND "offerId" IS NULL)::int AS replies, count(*) FILTER (WHERE "offerId" IS NOT NULL)::int AS offers
            FROM "Message" m WHERE "sentAt" > ${since} AND (status IS NULL OR status NOT IN ('failed','unknown')) ${m} GROUP BY 1 ORDER BY 1 DESC`,
    ]);
    return { days, offers, chats, speed, ai, topics, team, byDay };
}
