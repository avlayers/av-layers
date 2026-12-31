import Anthropic from '@anthropic-ai/sdk';
import { userContext, type Case } from './cases.ts';
import type { Call, Harness } from './harness.ts';

/** Client truncation caps simulated by the question set: instructions and per-tool description. */
export const MAX_INSTRUCTIONS_CHARS = 4096;
export const MAX_TOOL_DESCRIPTION_CHARS = 2048;

/** One answered case: every tool call with what the assistant saw, and its final answer. Both drivers write this. */
export interface Transcript {
  readonly case: string; readonly rep: number; readonly driver: 'api' | 'agent'; readonly model: string; readonly freeze: string; readonly commit: string;
  readonly system: string; readonly question: string;
  calls: Call[]; answer: string; stop: string; settings?: string; usage?: { input: number; output: number; cache_read: number; cache_write: number }; ms?: number;
}

/** The system prompt a client builds: the server's instructions (truncated at the client cap), then what the app knows about the pilot. */
export const systemPrompt = (h: Harness, c: Case, now: number) => `${h.instructions.slice(0, MAX_INSTRUCTIONS_CHARS)}\n\nAbout the person asking\n- ${userContext(c, now)}`;

const MAX_TURNS = 12, CASE_MS = 180_000;

/** Runs one case through the Claude API with the server's tools; text content only, as Claude's and ChatGPT's connectors pass it. */
export async function askApi(client: Anthropic, model: string, h: Harness, c: Case, base: Omit<Transcript, 'calls' | 'answer' | 'stop' | 'driver' | 'model'>): Promise<Transcript> {
  const tools: Anthropic.Tool[] = (await h.tools()).map(tool => ({
    name: tool.name, description: tool.description.slice(0, MAX_TOOL_DESCRIPTION_CHARS), input_schema: tool.inputSchema as Anthropic.Tool.InputSchema
  }));
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: base.question }];
  const out: Transcript = { ...base, driver: 'api', model, settings: 'thinking adaptive, default effort, max_tokens 16000', calls: [], answer: '', stop: '', usage: { input: 0, output: 0, cache_read: 0, cache_write: 0 } };
  const started = performance.now(), signal = AbortSignal.timeout(CASE_MS);
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const message = await client.messages.create({ model, max_tokens: 16000, thinking: { type: 'adaptive' }, system: base.system, tools, messages, cache_control: { type: 'ephemeral' } }, { signal });
    out.usage!.input += message.usage.input_tokens;
    out.usage!.output += message.usage.output_tokens;
    out.usage!.cache_read += message.usage.cache_read_input_tokens ?? 0;
    out.usage!.cache_write += message.usage.cache_creation_input_tokens ?? 0;
    out.stop = message.stop_reason ?? 'none';
    const uses = message.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use');
    if (message.stop_reason !== 'tool_use' || !uses.length) {
      out.answer = message.content.filter((block): block is Anthropic.TextBlock => block.type === 'text').map(block => block.text).join('\n');
      break;
    }
    messages.push({ role: 'assistant', content: message.content });
    // Every call of a turn is answered in one message, run side by side as a client does.
    const results = await Promise.all(uses.map(async use => {
      const call = await h.call(use.name, use.input);
      out.calls.push(call);
      return { type: 'tool_result' as const, tool_use_id: use.id, content: call.text, ...(call.isError ? { is_error: true } : {}) };
    }));
    messages.push({ role: 'user', content: results });
    if (turn === MAX_TURNS - 1) out.stop = 'turn_cap';
  }
  out.ms = Math.round(performance.now() - started);
  return out;
}
