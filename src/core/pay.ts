import type { Fence, Hold, Plan } from '../model/domain.ts';
import type { Eur } from '../model/primitives.ts';
import { draftFence } from './fence.ts';

export type PayGate =
  | { readonly k: 'go'; readonly fence: Extract<Fence, { k: 'draft' }> }
  | { readonly k: 'stop'; readonly why: string };

export function payGate(plan: Plan, hold: Hold, spent: Eur, budget: Eur, at: Date): PayGate {
  if (plan.mode.k !== 'live') return { k: 'stop', why: `${plan.mode.k} mode never dispatches a click` };
  if (spent.minor > budget.minor) return { k: 'stop', why: `cart total ${spent.minor} exceeds budget ${budget.minor}` };
  if (hold.expiresAt !== null && new Date(hold.expiresAt).getTime() - at.getTime() < 1000) {
    return { k: 'stop', why: 'hold expires in under a second' };
  }
  return { k: 'go', fence: draftFence(plan.attemptId, spent, at) };
}
