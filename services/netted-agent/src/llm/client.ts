import { decisionMessages } from './prompts.js';
import { choice } from './schema.js';

const endpoints = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  ollama: 'http://localhost:11434/v1/chat/completions',
};

export function createLlm(options: { provider: string; model?: string; key?: string }) {
  const model = options.model ?? (options.provider === 'gemini' ? 'gemini-3.5-flash-lite' : undefined);
  let retryAt = 0;
  const stats = { calls: 0, inputTokens: 0, outputTokens: 0 };
  async function complete(context: object) {
    const url = endpoints[options.provider as keyof typeof endpoints];
    if (!url || !model || (!options.key && options.provider !== 'ollama')) throw new Error('LLM not configured');
    if (Date.now() < retryAt) throw new Error('LLM quota cooldown');
    const signal = AbortSignal.timeout(8_000);
    const init = {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', ...(options.key && { authorization: `Bearer ${options.key}` }) },
      body: JSON.stringify({
        model, temperature: 0.2, response_format: { type: 'json_object' },
        messages: decisionMessages(context),
      }),
    };
    stats.calls++;
    let response = await fetch(url, init);
    if (response.status >= 500) {
      stats.calls++;
      response = await fetch(url, init);
    }
    if (response.status === 429) {
      const retry = response.headers.get('retry-after');
      const until = retry && /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1_000
        : retry ? Date.parse(retry) : NaN;
      retryAt = Number.isFinite(until) ? Math.max(until, Date.now() + 1_000) : Date.now() + 60_000;
    }
    if (!response.ok) throw new Error(`LLM HTTP ${response.status}`);
    const body = await response.json() as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    stats.inputTokens += body.usage?.prompt_tokens ?? 0;
    stats.outputTokens += body.usage?.completion_tokens ?? 0;
    const result = choice.parse(JSON.parse(body.choices?.[0]?.message?.content ?? ''));
    return { ...result, model };
  }
  return Object.assign(complete, { stats });
}
