export interface AiConfig { key: string; model: string; checkModel: string }
export type AiResult = { data: any } | { retryMs: number } | { failed: string };
export type Ask = (use: 'model' | 'checkModel', system: string, input: object, name: string, properties: Record<string, object>) => Promise<AiResult>;

/** Calls Groq. Only this file knows the key, and it never logs what was sent or received. */
export function createAi(config: AiConfig, send: typeof fetch = fetch): Ask {
    return async (use, system, input, name, properties) => {
        let response: Response;
        try {
            response = await send('https://api.groq.com/openai/v1/chat/completions', {
                method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
                headers: { Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: config[use], temperature: 0.2, reasoning_effort: 'low', max_completion_tokens: 1500,
                    messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(input) }],
                    response_format: { type: 'json_schema', json_schema: { name, strict: true, schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } } } }),
            });
        } catch { return { retryMs: 15_000 }; }
        if (response.status === 429) return { retryMs: Math.max(1, Number(response.headers.get('retry-after')) || 30) * 1000 };
        if (response.status >= 500) return { retryMs: 15_000 };
        if (response.status === 401 || response.status === 403) return { failed: 'The Groq key was refused. Check GROQ_API_KEY.' };
        if (!response.ok) return { failed: `The AI service refused the request (${response.status}).` };
        try {
            const data = JSON.parse(((await response.json()) as any).choices[0].message.content);
            return data && typeof data === 'object' ? { data } : { retryMs: 15_000 };
        } catch { return { retryMs: 15_000 }; }
    };
}
