import { events as defaultEvents, type ResilienceEvents } from '../core/events.ts';

/** Options every built-in policy accepts. */
export interface BasePolicyOptions {
  /** Name used in events and errors. Defaults to the pattern name. */
  readonly name?: string;
  /** Event bus for metrics hooks. Defaults to the shared `events` bus. */
  readonly events?: ResilienceEvents;
}

export function resolveBase(options: BasePolicyOptions, fallbackName: string): { name: string; bus: ResilienceEvents } {
  return { name: options.name ?? fallbackName, bus: options.events ?? defaultEvents };
}

export function assertPositive(value: number, label: string, allowZero = false): void {
  const ok = Number.isFinite(value) && (allowZero ? value >= 0 : value > 0);
  if (!ok) throw new RangeError(`${label} must be a ${allowZero ? 'non-negative' : 'positive'} finite number, got ${value}`);
}

/**
 * Like Object.assign, but copies getters as live accessors instead of
 * snapshotting their current values.
 */
export function extend<T extends object, U extends object>(target: T, source: U): T & U {
  Object.defineProperties(target, Object.getOwnPropertyDescriptors(source));
  return target as T & U;
}
