import type { Ms } from '../model/primitives.ts';

export interface ClockBounds {
  readonly lo: Ms;
  readonly hi: Ms;
}

export interface Sample {
  readonly sentAt: Ms;
  readonly receivedAt: Ms;
  readonly dateHeader: string;
}

export type SampleResult = ClockBounds | { readonly k: 'inverted' };

export function sampleBounds(s: Sample): SampleResult {
  const d = Date.parse(s.dateHeader);
  if (Number.isNaN(d)) throw new Error(`unparseable Date header: ${s.dateHeader}`);
  if (s.receivedAt < s.sentAt) return { k: 'inverted' };
  return { lo: (d - s.receivedAt) as Ms, hi: (d + 1000 - s.sentAt) as Ms };
}

export function intersect(a: ClockBounds, b: ClockBounds): ClockBounds | null {
  const lo = Math.max(a.lo, b.lo);
  const hi = Math.min(a.hi, b.hi);
  if (lo > hi) return null;
  return { lo: lo as Ms, hi: hi as Ms };
}

export function intersectAll(samples: readonly Sample[]): ClockBounds | null {
  let acc: ClockBounds | null = null;
  for (const s of samples) {
    const b = sampleBounds(s);
    if ('k' in b) continue;
    acc = acc === null ? b : intersect(acc, b);
    if (acc === null) return null;
  }
  return acc;
}

export function width(b: ClockBounds): number {
  return b.hi - b.lo;
}

export function localAt(serverEpochMs: number, b: ClockBounds): Ms {
  return (serverEpochMs - b.hi) as Ms;
}
