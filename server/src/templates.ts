import { listTemplates } from './graph.js';
import type { MetaConfig } from './webhook.js';

/** What the app needs to know about one WhatsApp template. status is Meta's, or SAMPLE for the built-in texts. */
export interface Template {
    name: string; language: string; status: string; category: string;
    header: 'IMAGE' | { text: string } | null; body: string; footer: string; buttons: string[];
    named: boolean; blanks: { key: string; label: string; example: string }[];
    /** Set when the template uses something this app cannot fill in. */
    unsupported?: string;
}
const BLANK = /\{\{\s*(\w+)\s*\}\}/g;
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Names a blank after the text before it on its line, so "Processor: {{3}}" becomes "Processor". */
function label(body: string, key: string, index: number, named: boolean) {
    if (named) return sentence(key.replaceAll('_', ' '));
    const line = body.split('\n').find((l) => new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`).test(l)) ?? '';
    const before = line.slice(0, line.search(new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`))).split('}}').at(-1)!.replace(/[^\p{L}\p{N} ]/gu, '').trim();
    if (/^(hello|hi|dear|namaste)$/i.test(before)) return 'Name';
    return before && before.length <= 40 ? sentence(before) : `Blank ${index + 1}`;
}

export function parseTemplate(raw: any): Template {
    const parts: any[] = Array.isArray(raw?.components) ? raw.components : [];
    const part = (type: string) => parts.find((c) => String(c?.type).toUpperCase() === type);
    const header = part('HEADER'), body = String(part('BODY')?.text ?? ''), buttons: any[] = part('BUTTONS')?.buttons ?? [];
    const keys = [...new Set([...body.matchAll(BLANK)].map((m) => m[1]!))];
    const named = String(raw?.parameter_format).toUpperCase() === 'NAMED' || keys.some((k) => !/^\d+$/.test(k));
    if (!named) keys.sort((a, b) => Number(a) - Number(b));
    const examples = named ? Object.fromEntries((part('BODY')?.example?.body_text_named_params ?? []).map((p: any) => [p?.param_name, p?.example]))
        : Object.fromEntries((part('BODY')?.example?.body_text?.[0] ?? []).map((v: unknown, i: number) => [String(i + 1), v]));
    const format = String(header?.format ?? '').toUpperCase();
    const known = new Set(['HEADER', 'BODY', 'FOOTER', 'BUTTONS']);
    const unsupported = !body ? 'it has no text' : parts.some((c) => !known.has(String(c?.type).toUpperCase())) ? 'it has a special layout'
        : header && !['TEXT', 'IMAGE'].includes(format) ? 'its header is not a photo or text' : /\{\{/.test(header?.text ?? '') ? 'its header has a blank'
        : buttons.some((b) => !['QUICK_REPLY', 'URL', 'PHONE_NUMBER'].includes(b?.type) || /\{\{/.test(b?.url ?? '')) ? 'one of its buttons needs extra details' : undefined;
    return {
        name: String(raw?.name ?? ''), language: String(raw?.language ?? ''), status: String(raw?.status ?? ''), category: String(raw?.category ?? ''),
        header: format === 'IMAGE' ? 'IMAGE' : header?.text ? { text: String(header.text) } : null, body, footer: String(part('FOOTER')?.text ?? ''),
        buttons: buttons.map((b) => String(b?.text ?? '')), named,
        blanks: keys.map((key, i) => ({ key, label: label(body, key, i, named), example: String(examples[key] ?? '') })), ...(unsupported && { unsupported }),
    };
}

const withLabels = (labels: string[], t: Template): Template => labels.length === t.blanks.length ? { ...t, blanks: t.blanks.map((b, i) => ({ ...b, label: labels[i]! })) } : t;

/** Texts to send to Meta for approval. Until then they can be filled in and previewed, but not sent. */
/** The same texts in the form Meta wants, with the example values it asks for. */
export const sampleSource = (company: string, name: string) => sources(company).find((s) => s.raw.name === name)?.raw ?? null;
export const samples = (company: string): Template[] => sources(company).map((s) => withLabels(s.labels, parseTemplate(s.raw)));
function sources(company: string) {
    const make = (name: string, image: boolean, body: string, buttons: string[], labels: string[], example: string[]) => ({ labels, raw: { name, language: 'en', status: 'SAMPLE', category: 'MARKETING', components: [
        ...(image ? [{ type: 'HEADER', format: 'IMAGE' }] : []), { type: 'BODY', text: body, example: { body_text: [example] } },
        { type: 'BUTTONS', buttons: buttons.map((text) => ({ type: 'QUICK_REPLY', text })) }] } });
    return [
        make('product_offer', true, `Hello {{1}}, here is a new product offer from ${company}.\n\n*{{2}}*\n\n*Key specifications*\n🔹 Processor: {{3}}\n🔹 Memory and storage: {{4}}\n🔹 Graphics: {{5}}\n🔹 Software: {{6}}\n🔹 Highlights: {{7}}\n🔹 Warranty: {{8}}\n\n🎁 *Offer:* {{9}}\n\nReply to this message for the best price, stock and delivery details.`,
            ['Get best price', 'Talk to sales', 'Stop offers'], ['Name', 'Product', 'Processor', 'Memory and storage', 'Graphics', 'Software', 'Highlights', 'Warranty', 'Offer'], ['Rajesh', 'HP OmniBook 3 AI', 'Intel Core Ultra 5', '16GB DDR5, 512GB SSD', 'Intel Integrated Graphics', 'Windows 11 Home', '14-inch 2K display', '1 year onsite', 'Contact us for the best price']),
        make('price_update', false, `Hello {{1}}, here is a price update from ${company}.\n\nProduct: {{2}}\nPrice: {{3}}\nValid until: {{4}}\n\nReply to this message to order or ask a question.`,
            ['Order now', 'Talk to sales', 'Stop offers'], ['Name', 'Product', 'Price', 'Valid until'], ['Rajesh', 'HP Laser Printer', '₹12,500 + GST', '31 December']),
        make('festival_greeting', true, `Hello {{1}}, everyone at ${company} wishes you and your team a very happy {{2}}! 🎉\n\n{{3}}\n\nThank you for doing business with us.`,
            ['Talk to sales', 'Stop offers'], ['Name', 'Festival', 'Wish'], ['Rajesh', 'Diwali', 'May the year ahead bring you health, happiness and growth.']),
    ];
}

/** Meta's templates, plus the built-in texts that are not there yet. */
export async function getTemplates(config: MetaConfig, send: typeof fetch, company: string) {
    const raw = config.accessToken ? await listTemplates(config, send) : null;
    const own = samples(company);
    const live = (raw ?? []).map(parseTemplate).map((t) => withLabels(own.find((s) => s.name === t.name)?.blanks.map((b) => b.label) ?? [], t));
    return { connected: raw !== null, templates: [...live, ...own.filter((s) => !live.some((t) => t.name === s.name))] };
}

export type Values = Record<string, string>;
export interface Person { firm: string; contact: string }
/** {firm} and {contact} in a value become the client's own names. WhatsApp refuses line breaks and long gaps. */
export const fill = (value: string, person: Person) => value.replaceAll('{firm}', person.firm).replaceAll('{contact}', person.contact).replace(/\s+/g, ' ').trim();
export const render = (template: Template, values: Values, person: Person) => template.body.replace(BLANK, (_all, key: string) => fill(values[key] ?? '', person));

export function messageContent(template: Template, values: Values, person: Person, mediaId: string | null) {
    const components = [
        ...(template.header === 'IMAGE' ? [{ type: 'header', parameters: [{ type: 'image', image: { id: mediaId } }] }] : []),
        ...(template.blanks.length ? [{ type: 'body', parameters: template.blanks.map(({ key }) => ({ type: 'text', ...(template.named && { parameter_name: key }), text: fill(values[key] ?? '', person) })) }] : []),
    ];
    return { type: 'template', template: { name: template.name, language: { code: template.language }, components } };
}
