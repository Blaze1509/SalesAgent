import type { MetaConfig } from './webhook.js';

const base = (config: MetaConfig) => `https://graph.facebook.com/${config.apiVersion}`;

export type SendResult = { kind: 'sent'; waId: string } | { kind: 'later' } | { kind: 'unknown' } | { kind: 'refused'; code: number | null };
/** Speed limits. WhatsApp did not accept the message, so it can be sent later. */
const LATER = new Set([4, 80007, 130429, 131056]);

/** Sends one message. "unknown" means it may have gone out, so the caller must not send it again. */
export async function sendMessage(config: MetaConfig, send: typeof fetch, to: string, content: object, reference: string): Promise<SendResult> {
    let response: Response, body: any;
    try {
        response = await send(`${base(config)}/${config.phoneNumberId}/messages`, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
            headers: { Authorization: `Bearer ${config.accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, ...content, biz_opaque_callback_data: reference }),
        });
        body = await response.json().catch(() => null);
    } catch { return { kind: 'unknown' }; }
    const waId = body?.messages?.[0]?.id, code = Number(body?.error?.code) || null;
    if (response.ok && typeof waId === 'string') return { kind: 'sent', waId };
    if (response.status === 429 || (!response.ok && code && LATER.has(code))) return { kind: 'later' };
    if (response.ok || response.status >= 500) return { kind: 'unknown' };
    return { kind: 'refused', code };
}

export async function uploadImage(config: MetaConfig, send: typeof fetch, image: Uint8Array, type: string): Promise<{ id: string } | { code: number | null; retry: boolean }> {
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', type);
    form.set('file', new Blob([new Uint8Array(image)], { type }), type === 'image/png' ? 'offer.png' : 'offer.jpg');
    try {
        const response = await send(`${base(config)}/${config.phoneNumberId}/media`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
            headers: { Authorization: `Bearer ${config.accessToken}` }, body: form });
        const body: any = await response.json().catch(() => null);
        if (response.ok && typeof body?.id === 'string') return { id: body.id };
        return { code: Number(body?.error?.code) || null, retry: response.ok || response.status === 429 || response.status >= 500 };
    } catch { return { code: null, retry: true }; }
}

/** The account's templates as Meta lists them, or null when they cannot be read. */
export async function listTemplates(config: MetaConfig, send: typeof fetch): Promise<any[] | null> {
    try {
        const response = await send(`${base(config)}/${config.businessId}/message_templates?fields=name,language,status,category,parameter_format,components&limit=200`,
            { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Authorization: `Bearer ${config.accessToken}` } });
        const body: any = await response.json();
        return response.ok && Array.isArray(body?.data) ? body.data : null;
    } catch { return null; }
}

/** Problems with the account, the payment or the template: every further message would fail too. */
export const stopsOffer = (code: number | null) => code !== null
    && ([10, 100, 190, 368, 130497, 131005, 131008, 131009, 131031, 131042, 131045, 131048, 133010].includes(code) || (code >= 200 && code < 300) || (code >= 132000 && code < 133000));
/** The person switched off marketing messages from this business inside WhatsApp. */
export const STOPPED_MARKETING = 131050;

const get = (config: MetaConfig, send: typeof fetch, path: string, init: RequestInit = {}) => send(`${base(config)}/${path}`, { redirect: 'error', signal: AbortSignal.timeout(15_000), ...init, headers: { Authorization: `Bearer ${config.accessToken}`, ...init.headers } });
const refused = (body: any) => `WhatsApp refused this${Number(body?.error?.code) ? ` (${Number(body.error.code)})` : ''}${typeof body?.error?.error_user_msg === 'string' ? `: ${body.error.error_user_msg.slice(0, 300)}` : '.'}`;

/** The connected number, or null when the settings do not work. */
export async function getNumber(config: MetaConfig, send: typeof fetch) {
    try {
        const response = await get(config, send, `${config.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,webhook_configuration`);
        const body: any = await response.json();
        if (!response.ok) return null;
        return { phone: String(body.display_phone_number ?? ''), name: String(body.verified_name ?? ''), quality: String(body.quality_rating ?? ''), callback: String(body.webhook_configuration?.phone_number ?? '') };
    } catch { return null; }
}
/** An empty address removes the override. Returns the problem, or null. */
export async function setCallback(config: MetaConfig, send: typeof fetch, address: string) {
    try {
        const response = await get(config, send, config.phoneNumberId, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000),
            body: JSON.stringify({ webhook_configuration: { override_callback_uri: address, ...(address && { verify_token: config.verifyToken }) } }) });
        const body: any = await response.json().catch(() => null);
        return response.ok ? null : refused(body);
    } catch { return "WhatsApp couldn't be reached. Try again."; }
}

/** Sends a new template to Meta for approval. A photo template needs a sample photo. Returns the problem, or null. */
export async function submitTemplate(config: MetaConfig, send: typeof fetch, template: { name: string; language: string; components: any[] }, photo: { bytes: Uint8Array; type: string } | null) {
    try {
        let handle = '';
        if (photo) {
            const app: any = await (await get(config, send, 'app?fields=id')).json();
            if (!/^\d+$/.test(app?.id ?? '')) return refused(app);
            const session: any = await (await get(config, send, `${app.id}/uploads?file_length=${photo.bytes.length}&file_type=${encodeURIComponent(photo.type)}`, { method: 'POST' })).json();
            if (!/^upload:[\w:=?&%.+/-]+$/.test(session?.id ?? '')) return refused(session);
            const uploaded: any = await (await get(config, send, session.id, { method: 'POST', headers: { Authorization: `OAuth ${config.accessToken}`, file_offset: '0' }, body: new Uint8Array(photo.bytes), signal: AbortSignal.timeout(30_000) })).json();
            if (typeof uploaded?.h !== 'string') return refused(uploaded);
            handle = uploaded.h;
        }
        const components = template.components.map((c) => c.type === 'HEADER' && c.format === 'IMAGE' ? { ...c, example: { header_handle: [handle] } } : c);
        const response = await get(config, send, `${config.businessId}/message_templates`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: template.name, language: template.language, category: 'MARKETING', components }) });
        const body: any = await response.json().catch(() => null);
        return response.ok ? null : refused(body);
    } catch { return "WhatsApp couldn't be reached. Try again."; }
}

/** A photo or file the client sent. Meta keeps these only for a limited time. */
export async function download(config: MetaConfig, send: typeof fetch, mediaId: string): Promise<{ type: string; bytes: Buffer } | null> {
    if (!/^\w+$/.test(mediaId)) return null;
    try {
        const info: any = await (await get(config, send, mediaId)).json();
        const url = new URL(String(info?.url));
        // The token goes only to Meta's own file server.
        if (url.protocol !== 'https:' || !/(^|\.)(fbsbx\.com|fbcdn\.net|facebook\.com|whatsapp\.net)$/.test(url.hostname) || Number(info.file_size) > 20_000_000) return null;
        const response = await send(url.href, { redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { Authorization: `Bearer ${config.accessToken}` } });
        if (!response.ok) return null;
        const bytes = Buffer.from(await response.arrayBuffer());
        return bytes.length > 20_000_000 ? null : { type: String(info.mime_type ?? '').split(';')[0]!.trim(), bytes };
    } catch { return null; }
}
