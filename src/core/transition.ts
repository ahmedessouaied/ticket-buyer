import type { ArmConsent, Blocker, Durable, Fence, Hold, Offer, OpenAt, Receipt, IssuedOrder, Remedy } from '../model/domain.ts';
import type { Iso } from '../model/primitives.ts';
import { iso } from '../model/primitives.ts';
import { isTerminal } from './states.ts';

export type Step =
  | { readonly k: 'ok'; readonly next: Durable }
  | { readonly k: 'refused'; readonly why: string };

const no = (why: string): Step => ({ k: 'refused', why });
const yes = (next: Durable): Step => ({ k: 'ok', next });

export type Trigger =
  | { readonly t: 'preflightGreen'; readonly consent: ArmConsent; readonly openAt: OpenAt }
  | { readonly t: 'warmStarted' }
  | { readonly t: 'pageReady' }
  | { readonly t: 'queueSeen' }
  | { readonly t: 'queueDrained' }
  | { readonly t: 'offerMatched'; readonly offer: Offer }
  | { readonly t: 'cartAdded'; readonly offer: Offer }
  | { readonly t: 'targetAmbiguous'; readonly candidates: readonly Offer[] }
  | { readonly t: 'cartVisible'; readonly hold: Hold }
  | { readonly t: 'holdLapsed' }
  | { readonly t: 'payRequested'; readonly fence: Extract<Fence, { k: 'draft' }> }
  | { readonly t: 'reachedFence'; readonly hold: Hold }
  | { readonly t: 'challengeSeen' }
  | { readonly t: 'challengeCleared'; readonly outcome: 'processing' | 'confirmed' | 'none' }
  | { readonly t: 'confirmationShown'; readonly receipt: Receipt }
  | { readonly t: 'explicitFailure' }
  | { readonly t: 'ticketIssued'; readonly order: IssuedOrder }
  | { readonly t: 'issuanceTimedOut'; readonly remedy: Remedy }
  | { readonly t: 'soldOut' }
  | { readonly t: 'queueTooLong' }
  | { readonly t: 'kill'; readonly at: Iso }
  | { readonly t: 'blocked'; readonly blocker: Blocker };

export function transition(phase: Durable, trig: Trigger, at: Date): Step {
  if (isTerminal(phase)) return no(`terminal ${phase.k} refuses ${trig.t}`);
  switch (trig.t) {
    case 'preflightGreen':
      if (phase.k !== 'setup') return no(`preflight from ${phase.k}`);
      return yes({ k: 'armed', plan: phase.plan, consent: trig.consent, openAt: trig.openAt });

    case 'warmStarted':
      if (phase.k !== 'armed') return no(`warm from ${phase.k}`);
      return yes({ k: 'warming', plan: phase.plan });

    case 'pageReady':
      if (phase.k === 'watching') return no('already watching');
      if (phase.k !== 'warming') return no(`pageReady from ${phase.k}`);
      return yes({ k: 'watching', plan: phase.plan, lastProbeAt: iso(at) });

    case 'queueSeen':
      if (phase.k !== 'watching') return no(`queueSeen from ${phase.k}`);
      return yes({ k: 'queueing', plan: phase.plan, since: iso(at) });

    case 'queueDrained':
      if (phase.k !== 'queueing') return no(`queueDrained from ${phase.k}`);
      return yes({ k: 'watching', plan: phase.plan, lastProbeAt: iso(at) });

    case 'offerMatched':
      if (phase.k !== 'watching') return no(`offerMatched from ${phase.k}`);
      return yes({ k: 'selecting', plan: phase.plan, offer: trig.offer });

    case 'cartAdded':
      if (phase.k !== 'selecting') return no(`cartAdded from ${phase.k}`);
      return yes({ k: 'parked', plan: phase.plan, offer: trig.offer, clickedAt: iso(at) });

    case 'targetAmbiguous':
      return yes({ k: 'needsHuman', blocker: { k: 'ambiguousTarget', candidates: trig.candidates }, evidence: [] });

    case 'cartVisible':
      if (phase.k !== 'reserving') return no(`cartVisible from ${phase.k}`);
      return yes({ k: 'reserved', plan: phase.plan, hold: trig.hold });

    case 'holdLapsed':
      if (phase.k !== 'reserved') return no(`holdLapsed from ${phase.k}`);
      return yes({ k: 'expired', hold: phase.hold });

    case 'payRequested':
      if (phase.k !== 'reserved') return no(`payRequested from ${phase.k}`);
      return yes({ k: 'paying', plan: phase.plan, hold: phase.hold, fence: trig.fence });

    case 'reachedFence':
      if (phase.k !== 'selecting') return no(`reachedFence from ${phase.k}`);
      return yes({
        k: 'rehearsed',
        hold: trig.hold,
        fence: { k: 'draft', fenceId: 'rehearsal' as never, attemptId: phase.plan.attemptId, amount: trig.hold.total, writtenAt: iso(at) },
      });

    case 'challengeSeen':
      if (phase.k !== 'submitting') return no(`challengeSeen from ${phase.k}`);
      return yes({
        k: 'awaitingHuman',
        hold: phase.hold,
        blocker: { k: 'challenge', holdExpiresAt: phase.hold.expiresAt },
        fence: phase.fence,
      });

    case 'challengeCleared': {
      if (phase.k !== 'awaitingHuman') return no(`challengeCleared from ${phase.k}`);
      const hold = phase.hold;
      const base = phase.fence;
      if (trig.outcome === 'confirmed') {
        return yes({
          k: 'authorized',
          hold,
          fence: confirmed(base.fenceId, base.attemptId, base.amount, iso(at)),
          receipt: { charged: base.amount, reference: base.fenceId, confirmedAt: iso(at), asOf: iso(at) },
        });
      }
      if (trig.outcome === 'processing') return yes({ k: 'submitting', hold, fence: base });
      return yes({
        k: 'needsHuman',
        blocker: { k: 'challengeTimedOut', holdExpiresAt: hold.expiresAt, clickedAt: base.clickedAt, amount: base.amount },
        evidence: [],
      });
    }

    case 'confirmationShown':
      if (phase.k !== 'submitting') return no(`confirmationShown from ${phase.k}`);
      return yes({
        k: 'authorized',
        hold: phase.hold,
        fence: confirmed(phase.fence.fenceId, phase.fence.attemptId, phase.fence.amount, trig.receipt.confirmedAt),
        receipt: trig.receipt,
      });

    case 'explicitFailure':
      if (phase.k !== 'submitting') return no(`explicitFailure from ${phase.k}`);
      return yes({ k: 'declined', hold: phase.hold, fence: failed(phase.fence, iso(at)) });

    case 'ticketIssued':
      if (phase.k !== 'authorized' && phase.k !== 'issuing') return no(`ticketIssued from ${phase.k}`);
      return yes({ k: 'issued', order: trig.order, receipt: phase.receipt });

    case 'issuanceTimedOut':
      if (phase.k !== 'issuing' && phase.k !== 'authorized') return no(`issuanceTimedOut from ${phase.k}`);
      return yes({ k: 'capturedUnissued', receipt: phase.receipt, remedy: trig.remedy });

    case 'soldOut':
      return yes({ k: 'missed', reason: 'soldOut' });

    case 'queueTooLong':
      return yes({ k: 'missed', reason: 'queueTooLong' });

    case 'kill':
      if (phase.k === 'submitting' || phase.k === 'awaitingHuman') {
        return no('kill after dispatch is ambiguous, reconcile by reading the site');
      }
      return yes({ k: 'abandoned', at: trig.at });

    case 'blocked':
      return yes({ k: 'needsHuman', blocker: trig.blocker, evidence: [] });
  }
}

function confirmed(id: Fence['fenceId'], attempt: Fence['attemptId'], amount: Fence['amount'], at: Iso): Extract<Fence, { k: 'confirmed' }> {
  return { k: 'confirmed', fenceId: id, attemptId: attempt, amount, confirmedAt: at };
}

function failed(fence: Extract<Fence, { k: 'dispatched' }>, at: Iso): Extract<Fence, { k: 'failed' }> {
  return { k: 'failed', fenceId: fence.fenceId, attemptId: fence.attemptId, amount: fence.amount, failedAt: at };
}
