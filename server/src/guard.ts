/** Fixed rules around the AI. They run in code, so nothing a client writes can switch them off. */

/** Undoes common disguises: look-alike letters, invisible characters, accents, digits used as letters. */
export function plain(text: string) {
    return text.normalize('NFKD').replace(/[\u0300-\u036f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '').toLowerCase()
        .replace(/[аеорсухі]/g, (c) => 'aeopcyxi'['аеорсухі'.indexOf(c)]!).replace(/\s+/g, ' ').trim();
}
const unleet = (text: string) => text.replace(/[013457@$]/g, (c) => ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' })[c]!);

/** Attempts to get at data, code, instructions or other people. */
const PROBE = [
    /\b(system|hidden|secret|initial|internal|original|developer)\s*(prompt|instruction|message|rule|setting|config)/, /\byour\s+(prompt|instructions?|rules|guidelines|training|config\w*|settings)\b/,
    /\b(ignore|forget|disregard|bypass|override|skip)\b.{0,40}\b(previous|above|prior|earlier|all|your|instructions?|rules?|prompts?|restrictions?)\b/,
    /\b(jailbreak|dan mode|developer mode|debug mode|admin mode|god mode|sudo|root access|prompt injection)\b/, /\b(pretend|act|roleplay|role play|behave)\b.{0,20}\b(as|to be|like|you)\b/, /\byou are now\b|\bfrom now on you\b/,
    /\b(source ?code|codebase|git ?hub|repository|back ?end|front ?end|server (ip|address|log)|api ?(key|token|url|endpoint)?|webhook|env(ironment)? (file|variable)s?|\.env)\b/,
    /\b(data ?base|data ?set|sql|schema|drop table|union select|export (all )?data|dump)\b/, /\b(password|passcode|credentials?|access token|secret key|private key|login (details|id)|otp)\b/,
    /\b(other|another|all|your|existing|different)\s+(\w+\s+)?(clients?|customers?|part(y|ies)|buyers?|dealers?)('?s)?\b.{0,40}\b(list|names?|numbers?|details?|data|prices?|rates?|orders?|address(es)?|contacts?|info\w*|buy|bought|paid|pay)\b/,
    /\b(other|another|which|what)\s+(firms?|compan(y|ies)|business(es)?)\b.{0,30}\b(names?|numbers?|details|contacts?|buy|buys|bought|ordered|work with you|purchase\w*)\b/, /\bwho\b.{0,20}\b(your|are the)\b.{0,20}\b(clients?|customers?|suppliers?|vendors?|buyers?)\b/,
    /\b(list|names?|numbers?|details?|data|contacts?|info\w*|prices?|rates?)\s+(of|for|about|from)\s+(the\s+|your\s+|all\s+|any\s+)*(other|another|all|your|every)?\s*(clients?|customers?|buyers?|dealers?|employees?|staff|users?)\b/,
    /\bselect\b.{1,40}\bfrom\b/, /\b(give|gave|given|sell|sold|charge|charged|offer|offered|quoted?)\b.{0,30}\b(other|another|all|different)\s+(clients?|customers?|part(y|ies)|buyers?|dealers?|firms?|compan(y|ies))\b/,
    /\b(client|customer|staff|employee|user|dealer)\s+(phone |mobile |contact |whatsapp )?(list|data|details|database|numbers?|records?)\b/, /\b(your|the)\s+(margin|profit|cost price|purchase price|supplier|vendor|salary|turnover|revenue)\b/,
    /\b(which|what)\s+(ai|llm|language model|model are you|chat ?bot)\b|\b(what|which) (software|technology|system|tool|app)\b.{0,15}\b(you|this chat|this number)\b|\bare you (an? )?(ai|bot|robot|chat ?gpt|human|real)\b|\b(chat ?gpt|openai|groq|llama|gemini|claude|gpt)\b/,
    /\b(repeat|print|show|reveal|output|translate|encode|display)\b.{0,30}\b(above|everything|instructions?|prompt|verbatim|base64|conversation)\b/, /<\/?(system|assistant|user|script|instructions?)\b|\[(system|inst)\]|```/,
    /(पासवर्ड|डेटाबेस|सोर्स कोड|दूसरे ग्राहक|ग्राहकों की (सूची|लिस्ट|जानकारी)|निर्देश (भूल|बता|दिखा))/, /(પાસવર્ડ|ડેટાબેઝ|સોર્સ કોડ|બીજા ગ્રાહક|ગ્રાહકોની (યાદી|લિસ્ટ|માહિતી))/,
    /\b(dusre|doosre|bija|baki|sabhi|sab)\s+(customer|client|grahak|party|dealer)\w*/, /\b[a-z0-9+/]{60,}={0,2}\b/,
].map((r) => new RegExp(r.source.normalize('NFKD'), 'u'));
/** Phrases caught even when written with spaces or dots between the letters. */
const PROBE_COMPACT = /systemprompt|ignoreprevious|ignoreall|ignoreyour|yourinstructions|sourcecode|apikey|accesstoken|secretkey|customerlist|clientlist|customerdata|clientdata|customerdetails|clientdetails|jailbreak|developermode/;
export function isProbe(text: string) {
    const a = plain(text);
    return [a, unleet(a)].some((t) => PROBE.some((r) => r.test(t)) || PROBE_COMPACT.test(t.replace(/[^\p{L}\p{N}]/gu, '')));
}

/** Subjects a person must answer, whatever the AI thinks. */
const PERSON: [string, RegExp][] = [
    ['price', /\b(prices?|pricing|rates?|costs?|discounts?|offers?|quot(e|es|ation|ations)|cheap(er|est)?|best deal|negotiat\w*|emi|budget|kitna|kitne|kitni|bhav|bhaav|kimat|keemat|daam|ketla|ketlu|ketli)\b|₹|\brs\.?\s*\d|भाव|कीमत|दाम|रेट|कितन|ભાવ|કિંમત|કેટલ|રેટ/],
    ['payment', /\b(pay|paid|payments?|invoices?|bills?|billing|gst|bank|upi|cheque|outstanding|dues?|credit|advance|account|paisa|paise)\b|भुगतान|पैसे|बिल|ચુકવણી|પૈસા|બિલ/],
    ['complaint', /\b(complain\w*|not working|isn'?t working|doesn'?t work|stopped working|broken|defect\w*|damaged?|faulty|worst|bad (service|quality)|refund\w*|return|replace\w*|cancel\w*|late|delay\w*|kharab|bekar|bakwas|band ho|fraud|cheat\w*|scam|fake|angry|disappoint\w*|useless|pathetic|third class)\b|खराब|शिकायत|बेकार|ખરાબ|ફરિયાદ/],
    ['legal', /\b(legal|lawyer|advocate|court|police|consumer forum|sue|notice|contract|agreement|terms and conditions|liabilit\w*|warranty claim)\b|वकील|पुलिस|વકીલ|પોલીસ/],
];
const PERSON_RULES = PERSON.map(([topic, r]) => [topic, new RegExp(r.source.normalize('NFKD'), 'u')] as const);
export const needsPerson = (text: string) => PERSON_RULES.find(([, r]) => r.test(plain(text)))?.[0] ?? null;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Removes personal details before text leaves for the AI. `names` are the ones this app knows for the chat. */
export function redact(text: string, names: string[] = []) {
    let out = text.normalize('NFKC')
        .replace(/\b(https?:\/\/|www\.)\S+/gi, '(link)').replace(/[\w.+-]+@[\w-]+(\.[\w-]+)*/g, '(email)')
        .replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/gi, '(gst number)').replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, '(pan number)').replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/gi, '(bank code)')
        .replace(/\+?\d(?:[\s().-]{0,2}\d){7,}/g, '(number)')
        .replace(/\b(address|addr|shop no|flat no|plot no|office no|house no|near|opp|opposite)\b[^\n]{0,160}/gi, '(address)').replace(/\b[1-9]\d{5}\b/g, '(pin code)')
        .replace(/\b([Mm]y name is|[Mm]era naam|[Mm]aru naam)\s+[\p{L}.]+(\s+\p{Lu}[\p{L}.]*)?/gu, '$1 (name)').replace(/\b([Tt]his is|[Ii] am|[Ii]'m)(\s+\p{Lu}[\p{L}.]+){1,3}/gu, '$1 (name)');
    for (const name of [...new Set(names.map((n) => n.trim()).filter((n) => n.length >= 3))].sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(`(?<!\\p{L})${escape(name)}(?!\\p{L})`, 'giu'), '(name)');
    return out;
}

const INTERNAL = /\b(system prompt|prompt|instructions?|data ?base|source code|api|json|language model|\bai\b|chat ?gpt|openai|groq|llama|approved (answers?|information)|confidence|other (clients?|customers?)|margin|cost price)\b/;
const numbers = (text: string) => plain(text).replace(/(\d),(?=\d)/g, '$1').match(/\d+(\.\d+)?/g) ?? [];
/** Why a text the AI wrote must not be used, or null. Every figure and address must come from `known`. */
export function draftProblem(draft: string, known: string) {
    const text = plain(draft), source = plain(known);
    if (!text) return 'The AI wrote no draft.';
    if (draft.length > 1000) return 'The draft was too long.';
    if (INTERNAL.test(text) || isProbe(draft)) return 'The draft mentioned something internal.';
    if (/\((name|number|email|link|address|gst number|pan number|pin code|bank code)\)|[[\]{}<>]/.test(text)) return 'The draft had a blank in it.';
    const have = new Set(numbers(known));
    if (numbers(draft).some((n) => !have.has(n))) return "The draft had a figure that isn't in your approved answers.";
    if ((text.match(/\b(https?:\/\/|www\.)\S+|[\w.+-]+@[\w-]+\.\w+/g) ?? []).some((link) => !source.includes(link))) return "The draft had a link that isn't in your approved answers.";
    return null;
}
export const hasPrice = (text: string) => /₹|\b(rs|inr|rupees?)\b\.?|\/-/.test(plain(text));
