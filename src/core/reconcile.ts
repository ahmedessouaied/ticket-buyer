import type { Durable } from '../model/domain.ts';

export type Recovery =
  | { readonly k: 'fresh' }
  | { readonly k: 'resume'; readonly phase: Durable }
  | { readonly k: 'blocked'; readonly why: string; readonly phase: Durable };

export function reconcile(prior: Durable | null): Recovery {
  if (prior === null) return { k: 'fresh' };
  switch (prior.k) {
    case 'paying':
      return { k: 'blocked', why: 'a fence was drafted but the process died before or during dispatch', phase: prior };
    case 'submitting':
    case 'awaitingHuman':
    case 'authorized':
    case 'issuing':
    case 'capturedUnissued':
      return { k: 'blocked', why: 'money may have moved, read the ticket list before arming', phase: prior };
    case 'issued':
      return { k: 'resume', phase: prior };
    default:
      return { k: 'resume', phase: prior };
  }
}
