import type { Durable, OpenAt, Plan } from '../model/domain.ts';

export const TERMINAL: ReadonlySet<Durable['k']> = new Set<Durable['k']>([
  'issued',
  'capturedUnissued',
  'declined',
  'expired',
  'rehearsed',
  'parked',
  'missed',
  'abandoned',
] satisfies Durable['k'][]);

export function isTerminal(p: Durable): boolean {
  return TERMINAL.has(p.k);
}

export function openAtOf(d: Durable): OpenAt | null {
  return d.k === 'armed' ? d.openAt : null;
}

export function planOf(d: Durable): Plan | null {
  switch (d.k) {
    case 'setup':
    case 'armed':
    case 'warming':
    case 'watching':
    case 'queueing':
    case 'selecting':
    case 'reserving':
    case 'reserved':
    case 'paying':
    case 'parked':
      return d.plan;
    default:
      return null;
  }
}
