import type { AttemptEvent } from './journal-types.ts';
import type { Durable, Fence } from '../model/domain.ts';

export function project(events: readonly AttemptEvent[]): Durable | null {
  let last: Durable | null = null;
  for (const e of events) {
    if (e.body.t === 'phase') last = e.body.to;
    else if (e.body.t === 'fence') last = applyFence(last, e.body.fence);
  }
  return last;
}

function applyFence(last: Durable | null, fence: Fence): Durable | null {
  if (last === null) return null;
  if (fence.k === 'draft' && last.k === 'reserved') {
    return { k: 'paying', plan: last.plan, hold: last.hold, fence };
  }
  if (fence.k === 'dispatched' && (last.k === 'submitting' || last.k === 'awaitingHuman')) {
    return { k: 'submitting', hold: last.hold, fence };
  }
  if (fence.k === 'confirmed' && last.k === 'submitting') {
    return {
      k: 'authorized',
      hold: last.hold,
      fence,
      receipt: { charged: fence.amount, reference: fence.fenceId, confirmedAt: fence.confirmedAt, asOf: fence.confirmedAt },
    };
  }
  if (fence.k === 'failed' && last.k === 'submitting') {
    return { k: 'declined', hold: last.hold, fence };
  }
  return last;
}
