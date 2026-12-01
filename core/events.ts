// The message board modules use to talk to each other.
// Modules never import each other directly - they post and listen here.
// So removing one module can never break another.

type Handler = (payload: any) => void | Promise<void>;

/** The part of the message board a module is allowed to use. */
export interface Bus {
  on(event: string, fn: Handler): void;
  emit(event: string, payload?: unknown): Promise<void>;
}

export class EventBus {
  #handlers = new Map<string, { fn: Handler; owner: string }[]>();

  /** Listen for an event. `owner` lets the core remove a module's listeners when it's switched off. */
  on(event: string, fn: Handler, owner = 'core'): void {
    const list = this.#handlers.get(event) ?? [];
    list.push({ fn, owner });
    this.#handlers.set(event, list);
  }

  /** Remove every listener a module registered. */
  removeOwner(owner: string): void {
    for (const [event, list] of this.#handlers) {
      this.#handlers.set(event, list.filter((h) => h.owner !== owner));
    }
  }

  /** Post an event. One failing listener never stops the others. */
  async emit(event: string, payload?: unknown): Promise<void> {
    for (const h of this.#handlers.get(event) ?? []) {
      try {
        await h.fn(payload);
      } catch (err) {
        console.error(`[events] listener from "${h.owner}" failed on "${event}":`, err);
      }
    }
  }
}
