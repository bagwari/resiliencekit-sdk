export type CircuitState = 'closed' | 'open' | 'half-open';

interface BaseEvent {
  /** Name of the policy that emitted the event. */
  readonly policy: string;
  /** Epoch milliseconds when the event happened. */
  readonly timestamp: number;
}

/**
 * Everything the built-in policies report. Wire these into Prometheus,
 * OpenTelemetry, StatsD or plain logs through a listener.
 */
export type ResilienceEvent =
  | (BaseEvent & { readonly type: 'success'; readonly durationMs: number })
  | (BaseEvent & { readonly type: 'failure'; readonly durationMs: number; readonly error: unknown })
  | (BaseEvent & { readonly type: 'retry'; readonly attempt: number; readonly delayMs: number; readonly error: unknown })
  | (BaseEvent & { readonly type: 'timeout'; readonly timeoutMs: number })
  | (BaseEvent & { readonly type: 'circuit.state'; readonly from: CircuitState; readonly to: CircuitState })
  | (BaseEvent & { readonly type: 'circuit.rejected'; readonly retryAfterMs: number })
  | (BaseEvent & { readonly type: 'bulkhead.queued'; readonly active: number; readonly queued: number })
  | (BaseEvent & { readonly type: 'bulkhead.rejected'; readonly active: number; readonly queued: number })
  | (BaseEvent & { readonly type: 'fallback'; readonly error: unknown })
  | (BaseEvent & { readonly type: 'ratelimit.rejected'; readonly key: string; readonly retryAfterMs: number })
  | (BaseEvent & { readonly type: 'ratelimit.error'; readonly key: string; readonly error: unknown; readonly allowed: boolean });

export type ResilienceEventType = ResilienceEvent['type'];
export type EventOf<K extends ResilienceEventType> = Extract<ResilienceEvent, { type: K }>;
export type EventListener<E extends ResilienceEvent = ResilienceEvent> = (event: E) => void;

/** Payload a policy passes to `emit`; the bus stamps `timestamp`. */
export type EventInput = ResilienceEvent extends infer E
  ? E extends ResilienceEvent
    ? Omit<E, 'timestamp'>
    : never
  : never;

/**
 * Small typed event bus used for metrics hooks. Listener errors are
 * swallowed (and reported to `onListenerError`) so that instrumentation
 * can never break the call it observes.
 */
export class ResilienceEvents {
  readonly #all = new Set<EventListener>();
  readonly #byType = new Map<ResilienceEventType, Set<EventListener>>();
  readonly #onListenerError: (error: unknown) => void;

  constructor(options: { onListenerError?: (error: unknown) => void } = {}) {
    this.#onListenerError = options.onListenerError ?? (() => {});
  }

  /** Listen to every event. Returns an unsubscribe function. */
  on(listener: EventListener): () => void;
  /** Listen to one event type. Returns an unsubscribe function. */
  on<K extends ResilienceEventType>(type: K, listener: EventListener<EventOf<K>>): () => void;
  on(typeOrListener: ResilienceEventType | EventListener, maybeListener?: EventListener<never>): () => void {
    if (typeof typeOrListener === 'function') {
      this.#all.add(typeOrListener);
      return () => this.#all.delete(typeOrListener);
    }
    const listener = maybeListener as unknown as EventListener;
    let set = this.#byType.get(typeOrListener);
    if (!set) {
      set = new Set();
      this.#byType.set(typeOrListener, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  emit(input: EventInput): void {
    if (this.#all.size === 0 && !this.#byType.has(input.type)) return;
    const event = { ...input, timestamp: Date.now() } as ResilienceEvent;
    for (const listener of this.#all) this.#call(listener, event);
    const typed = this.#byType.get(event.type);
    if (typed) for (const listener of typed) this.#call(listener, event);
  }

  /** Removes every listener. */
  clear(): void {
    this.#all.clear();
    this.#byType.clear();
  }

  #call(listener: EventListener, event: ResilienceEvent): void {
    try {
      listener(event);
    } catch (error) {
      this.#onListenerError(error);
    }
  }
}

/** Default bus used by policies that are not given their own. */
export const events = new ResilienceEvents();
