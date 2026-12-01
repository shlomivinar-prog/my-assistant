// The conversation engine for Vanessa (and later Mark).
//
// One Agent = one personality (system prompt in config/agents/<name>.md)
// + one model role (config/models.json) + the tools of every running module.
//
// Flow of one message:
//   you -> Claude -> (Claude asks for tools) -> tools run -> Claude -> reply
// Tools marked needsApproval are NOT run until you press Approve in the app.
// Every Claude call goes through the billing guard, so an empty balance pauses
// the AI instead of crashing it.

import Anthropic from '@anthropic-ai/sdk';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT, loadModels } from './config.ts';
import { CreditPausedError, type BillingGuard } from './billing.ts';
import type { ModuleLoader } from './module-loader.ts';
import type { Storage } from './storage.ts';

type Msg = Anthropic.Beta.BetaMessageParam;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;
type ToolUse = Anthropic.Beta.BetaToolUseBlock;

const MAX_STEPS = 15; // safety cap on tool rounds per message
const MAX_TOKENS = 16000;

interface LogEntry {
  role: 'user' | 'assistant' | 'notice';
  text: string;
  at: string;
}
interface Pending {
  results: ToolResult[]; // tools that already ran in this round
  awaiting: { id: string; name: string; input: unknown }[]; // waiting for your OK
}
interface State {
  messages: Msg[]; // exact history sent to Claude - only ever appended to
  log: LogEntry[]; // what the app screen shows
  pending?: Pending;
}

export interface ChatView {
  log: LogEntry[];
  pending: { name: string; input: unknown }[];
  billing: BillingGuard['state'];
}

const now = () => new Date().toISOString();
const israelTime = () =>
  new Date().toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem', dateStyle: 'full', timeStyle: 'short' });

export class Agent {
  readonly name: string;
  #role: string;
  #loader: ModuleLoader;
  #billing: BillingGuard;
  #storage: Storage;
  #client: Anthropic | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(name: string, role: string, loader: ModuleLoader, billing: BillingGuard, storage: Storage) {
    this.name = name;
    this.#role = role;
    this.#loader = loader;
    this.#billing = billing;
    this.#storage = storage;
  }

  // ---------- public actions (one at a time, in order) ----------

  view(): Promise<ChatView> {
    return this.#serial(async () => this.#view(await this.#load()));
  }

  send(text: string): Promise<ChatView> {
    return this.#serial(async () => {
      const clean = String(text ?? '').trim();
      if (!clean) throw new Error('Empty message');
      const state = await this.#load();
      const content: Anthropic.Beta.BetaContentBlockParam[] = [];
      // A new message while an action waits for approval = that action is declined.
      if (state.pending) {
        content.push(...this.#declineAll(state));
      }
      content.push({ type: 'text', text: `[${israelTime()}] ${clean}` });
      state.messages.push({ role: 'user', content });
      state.log.push({ role: 'user', text: clean, at: now() });
      await this.#save(state);
      await this.#run(state);
      return this.#view(state);
    });
  }

  /** Your answer to a waiting action: approve = run it, otherwise decline. */
  decide(approve: boolean): Promise<ChatView> {
    return this.#serial(async () => {
      const state = await this.#load();
      if (!state.pending) return this.#view(state);
      const results = approve ? await this.#runAwaiting(state.pending) : this.#declineAll(state);
      if (approve) state.pending = undefined;
      state.log.push({ role: 'notice', text: approve ? 'You approved the action.' : 'You declined the action.', at: now() });
      state.messages.push({ role: 'user', content: results });
      await this.#save(state);
      await this.#run(state);
      return this.#view(state);
    });
  }

  /** Start a fresh conversation. */
  reset(): Promise<ChatView> {
    return this.#serial(async () => {
      const state: State = { messages: [], log: [] };
      await this.#save(state);
      return this.#view(state);
    });
  }

  // ---------- the loop ----------

  async #run(state: State): Promise<void> {
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        const response = await this.#billing.guard(() => this.#ask(state.messages));

        if (response.stop_reason === 'refusal') {
          // Don't keep a possibly cut-off turn in the history.
          state.log.push({ role: 'notice', text: "Vanessa can't help with that request.", at: now() });
          break;
        }

        state.messages.push({ role: 'assistant', content: response.content });
        const text = response.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('\n')
          .trim();
        if (text) state.log.push({ role: 'assistant', text, at: now() });

        if (response.stop_reason === 'pause_turn') continue;

        const uses = response.content.filter((b): b is ToolUse => b.type === 'tool_use');
        if (uses.length === 0) break;

        if (response.stop_reason === 'max_tokens') {
          // A tool request cut off mid-way - never run it on partial input.
          state.messages.push({
            role: 'user',
            content: uses.map((u) => ({
              type: 'tool_result' as const,
              tool_use_id: u.id,
              is_error: true,
              content: 'Your tool input was cut off. Try again with shorter input.',
            })),
          });
          continue;
        }

        const results: ToolResult[] = [];
        const awaiting: Pending['awaiting'] = [];
        for (const u of uses) {
          const tool = this.#loader.tool(u.name);
          if (tool?.needsApproval) awaiting.push({ id: u.id, name: u.name, input: u.input });
          else results.push(await this.#runTool(u.id, u.name, u.input));
        }

        if (awaiting.length) {
          state.pending = { results, awaiting };
          state.log.push({
            role: 'notice',
            text: `Waiting for your approval: ${awaiting.map((a) => a.name).join(', ')}`,
            at: now(),
          });
          break;
        }
        state.messages.push({ role: 'user', content: results });
        await this.#save(state);
      }
    } catch (err) {
      const text =
        err instanceof CreditPausedError
          ? 'AI is paused: the API credit is empty. Top up in the Anthropic Console, then press "I topped up".'
          : err instanceof Anthropic.AuthenticationError
            ? 'The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in .env.'
            : err instanceof Anthropic.RateLimitError
              ? 'Too many requests right now. Try again in a minute.'
              : err instanceof Anthropic.APIError
                ? `Claude API error ${err.status ?? ''}: ${err.message}`
                : `Something went wrong: ${String((err as Error)?.message ?? err)}`;
      console.error(`[agent:${this.name}]`, err);
      state.log.push({ role: 'notice', text, at: now() });
    }
    await this.#save(state);
  }

  async #ask(messages: Msg[]): Promise<Anthropic.Beta.BetaMessage> {
    this.#client ??= new Anthropic(); // reads ANTHROPIC_API_KEY from .env
    const models = await loadModels();
    const model = models[this.#role];
    if (!model) throw new Error(`No model set for role "${this.#role}" in config/models.json`);
    const system = await readFile(join(ROOT, 'config', 'agents', `${this.name}.md`), 'utf8');
    const tools = this.#loader.tools().map((t) => ({
      name: t.name,
      description: t.needsApproval ? `${t.description} (The user is asked to approve before this runs.)` : t.description,
      input_schema: t.input_schema as Anthropic.Beta.BetaTool.InputSchema,
    }));
    const response = await this.#client.beta.messages.create({
      model,
      max_tokens: MAX_TOKENS,
      system,
      messages,
      ...(tools.length ? { tools } : {}),
      cache_control: { type: 'ephemeral' },
      // Claude's hidden reasoning is tied to the exact tools + personality it was made with.
      // Switching a module on/off (or editing config/agents/*.md) changes those, so instead of
      // refusing the request, the API drops the outdated reasoning and carries on.
      thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
      // If the main model declines a request, the API retries on a suitable fallback model.
      betas: ['server-side-fallback-2026-07-01', 'thinking-binding-controls-2026-08-01'],
      fallbacks: 'default',
    });
    const dropped = (response.input_transformations ?? []).filter((t) => t.type === 'thinking_dropped');
    if (dropped.length) console.log(`[agent:${this.name}] dropped ${dropped.length} outdated reasoning block(s) (tools or personality changed)`);
    return response;
  }

  async #runTool(id: string, name: string, input: unknown): Promise<ToolResult> {
    const tool = this.#loader.tool(name);
    if (!tool) {
      return { type: 'tool_result', tool_use_id: id, is_error: true, content: `Tool "${name}" is not available (its module may be switched off).` };
    }
    try {
      const out = await tool.run(input);
      return { type: 'tool_result', tool_use_id: id, content: typeof out === 'string' ? out : JSON.stringify(out ?? null) };
    } catch (err) {
      return { type: 'tool_result', tool_use_id: id, is_error: true, content: String((err as Error)?.message ?? err) };
    }
  }

  async #runAwaiting(p: Pending): Promise<ToolResult[]> {
    const results = [...p.results];
    for (const a of p.awaiting) results.push(await this.#runTool(a.id, a.name, a.input));
    return results;
  }

  /** Close a waiting round by declining every waiting action. */
  #declineAll(state: State): ToolResult[] {
    const p = state.pending!;
    state.pending = undefined;
    return [
      ...p.results,
      ...p.awaiting.map((a) => ({
        type: 'tool_result' as const,
        tool_use_id: a.id,
        content: 'The user declined this action. Do not retry it unless they ask.',
      })),
    ];
  }

  // ---------- storage / helpers ----------

  #load(): Promise<State> {
    return this.#storage.get<State>(`chat-${this.name}`, { messages: [], log: [] });
  }
  #save(state: State): Promise<void> {
    return this.#storage.set(`chat-${this.name}`, state);
  }
  #view(state: State): ChatView {
    return {
      log: state.log.slice(-100),
      pending: state.pending?.awaiting.map((a) => ({ name: a.name, input: a.input })) ?? [],
      billing: this.#billing.state,
    };
  }
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(fn, fn);
    this.#queue = next.catch(() => undefined);
    return next;
  }
}
