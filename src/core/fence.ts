import type { Durable, Fence } from '../model/domain.ts';
import { type AttemptId, type Eur, fenceId, iso } from '../model/primitives.ts';

type Paying = Extract<Durable, { k: 'paying' }>;
type Submitting = Extract<Durable, { k: 'submitting' }>;
type Draft = Extract<Fence, { k: 'draft' }>;
type Dispatched = Extract<Fence, { k: 'dispatched' }>;

let nonce = 0;

export function draftFence(attempt: AttemptId, amount: Eur, at: Date): Draft {
  nonce += 1;
  return {
    k: 'draft',
    fenceId: fenceId(`${attempt}-${at.getTime().toString(36)}-${nonce.toString(36)}`),
    attemptId: attempt,
    amount,
    writtenAt: iso(at),
  };
}

export type ClaimResult =
  | { readonly k: 'claimed'; readonly phase: Submitting; readonly fence: Dispatched }
  | { readonly k: 'refused'; readonly why: 'notPayable' };

export function claimForDispatch(phase: Durable, at: Date): ClaimResult {
  if (phase.k !== 'paying') return { k: 'refused', why: 'notPayable' };
  const paying: Paying = phase;
  const fence: Dispatched = {
    k: 'dispatched',
    fenceId: paying.fence.fenceId,
    attemptId: paying.fence.attemptId,
    amount: paying.fence.amount,
    writtenAt: paying.fence.writtenAt,
    clickedAt: iso(at),
  };
  return { k: 'claimed', phase: { k: 'submitting', hold: paying.hold, fence }, fence };
}
