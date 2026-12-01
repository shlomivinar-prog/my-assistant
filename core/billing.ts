// The "credit ran out" safety net.
// Every AI call will go through guard(). If the API says the credit is empty,
// the app PAUSES (saves state, tells you) instead of crashing. After you top up,
// resume() - or the automatic re-check - continues where it stopped.
//
// Phase 1 wires the real Claude calls through this. The exact error the API returns
// for an empty balance gets verified against Anthropic's docs then.

import type { EventBus } from './events.ts';

export type BillingState = { status: 'ok' } | { status: 'paused'; reason: string; since: string };

export class CreditPausedError extends Error {}

export class BillingGuard {
  #state: BillingState = { status: 'ok' };
  #bus: EventBus;
  constructor(bus: EventBus) {
    this.#bus = bus;
  }

  get state(): BillingState {
    return this.#state;
  }

  /** Does this error look like "your credit balance is too low"? */
  static looksLikeCreditError(err: unknown): boolean {
    const msg = String((err as { message?: string })?.message ?? err).toLowerCase();
    return msg.includes('credit balance') || msg.includes('insufficient credit');
  }

  async pause(reason: string): Promise<void> {
    if (this.#state.status === 'paused') return;
    this.#state = { status: 'paused', reason, since: new Date().toISOString() };
    console.warn('[billing] PAUSED:', reason);
    // Notification modules (push, SMS...) listen for this. They must NOT use Claude.
    await this.#bus.emit('billing.paused', this.#state);
  }

  async resume(): Promise<void> {
    if (this.#state.status === 'ok') return;
    this.#state = { status: 'ok' };
    console.log('[billing] resumed');
    await this.#bus.emit('billing.resumed');
  }

  /** Run an AI call safely. Throws CreditPausedError while paused. */
  async guard<T>(fn: () => Promise<T>): Promise<T> {
    if (this.#state.status === 'paused') throw new CreditPausedError('AI is paused: credit is empty');
    try {
      return await fn();
    } catch (err) {
      if (BillingGuard.looksLikeCreditError(err)) {
        await this.pause(String((err as Error)?.message ?? err));
        throw new CreditPausedError('AI is paused: credit is empty');
      }
      throw err;
    }
  }
}
