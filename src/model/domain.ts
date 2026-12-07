import type { AttemptId, Eur, EventId, FenceId, Iso, OrderId, TicketId } from './primitives.ts';

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type TicketTarget =
  | { readonly k: 'label'; readonly label: string; readonly observedAt: Iso }
  | { readonly k: 'cheapest'; readonly observedAt: Iso };

export interface Offer {
  readonly label: string;
  readonly unitPrice: Eur;
  readonly remaining: number | null;
  readonly soldOut: boolean;
  readonly box: Box;
  readonly asOf: Iso;
}

export type TargetMatch =
  | { readonly k: 'exact'; readonly offer: Offer }
  | { readonly k: 'noMatch'; readonly seen: readonly Offer[] }
  | { readonly k: 'ambiguous'; readonly candidates: readonly Offer[] };

export interface Plan {
  readonly attemptId: AttemptId;
  readonly eventId: EventId;
  readonly eventUrl: string;
  readonly target: TicketTarget;
  readonly accessCode: string | null;
  readonly payment: PaymentChoice;
  readonly maxTotal: Eur;
  readonly mode: RunMode;
  readonly armedAt: Iso;
}

export type PaymentChoice =
  | { readonly k: 'savedCard'; readonly methodId: string }
  | { readonly k: 'manual'; readonly note: 'human will pay' };

export interface ArmConsent {
  readonly attemptId: AttemptId;
  readonly maxTotal: Eur;
  readonly signedAt: Iso;
  readonly ack: 'no-refund-on-dated-tickets';
}

export interface Hold {
  readonly total: Eur;
  readonly expiresAt: Iso | null;
  readonly asOf: Iso;
}

export interface Receipt {
  readonly charged: Eur;
  readonly reference: string;
  readonly confirmedAt: Iso;
  readonly asOf: Iso;
}

export interface IssuedOrder {
  readonly orderId: OrderId;
  readonly reference: string;
  readonly ticket: TicketId;
  readonly asOf: Iso;
}

export type Fence =
  | { readonly k: 'draft'; readonly fenceId: FenceId; readonly attemptId: AttemptId; readonly amount: Eur; readonly writtenAt: Iso }
  | { readonly k: 'dispatched'; readonly fenceId: FenceId; readonly attemptId: AttemptId; readonly amount: Eur; readonly writtenAt: Iso; readonly clickedAt: Iso }
  | { readonly k: 'confirmed'; readonly fenceId: FenceId; readonly attemptId: AttemptId; readonly amount: Eur; readonly confirmedAt: Iso }
  | { readonly k: 'failed'; readonly fenceId: FenceId; readonly attemptId: AttemptId; readonly amount: Eur; readonly failedAt: Iso };

export type ClickPath = 'inPage' | 'cdp';

export interface Evidence {
  readonly kind: 'html' | 'screenshot' | 'journal' | 'har';
  readonly ref: string;
  readonly asOf: Iso;
}

export type Blocker =
  | { readonly k: 'challenge'; readonly holdExpiresAt: Iso | null }
  | { readonly k: 'challengeTimedOut'; readonly holdExpiresAt: Iso | null; readonly clickedAt: Iso; readonly amount: Eur }
  | { readonly k: 'clickRefused'; readonly path: ClickPath; readonly box: Box }
  | { readonly k: 'amountMismatch'; readonly expected: Eur; readonly actual: Eur }
  | { readonly k: 'sessionLost' }
  | { readonly k: 'botChallenge' }
  | { readonly k: 'ambiguousTarget'; readonly candidates: readonly Offer[] };

export type Remedy =
  | { readonly k: 'polling'; readonly until: Iso; readonly checks: number }
  | { readonly k: 'claimFiled'; readonly claimId: string; readonly filedAt: Iso };

export type OpenAt =
  | { readonly k: 'payload'; readonly at: Iso; readonly observedAt: Iso }
  | { readonly k: 'typed'; readonly at: Iso }
  | { readonly k: 'unknown' };

export type RunMode = { readonly k: 'rehearse' } | { readonly k: 'park' } | { readonly k: 'live' };

export type Durable =
  | { readonly k: 'setup'; readonly plan: Plan }
  | { readonly k: 'armed'; readonly plan: Plan; readonly consent: ArmConsent; readonly openAt: OpenAt }
  | { readonly k: 'warming'; readonly plan: Plan }
  | { readonly k: 'watching'; readonly plan: Plan; readonly lastProbeAt: Iso }
  | { readonly k: 'queueing'; readonly plan: Plan; readonly since: Iso }
  | { readonly k: 'selecting'; readonly plan: Plan; readonly offer: Offer }
  | { readonly k: 'reserving'; readonly plan: Plan; readonly offer: Offer; readonly path: ClickPath; readonly tries: 1 | 2 }
  | { readonly k: 'reserved'; readonly plan: Plan; readonly hold: Hold }
  | { readonly k: 'paying'; readonly plan: Plan; readonly hold: Hold; readonly fence: Extract<Fence, { k: 'draft' }> }
  | { readonly k: 'awaitingHuman'; readonly hold: Hold; readonly blocker: Extract<Blocker, { k: 'challenge' }>; readonly fence: Extract<Fence, { k: 'dispatched' }> }
  | { readonly k: 'submitting'; readonly hold: Hold; readonly fence: Extract<Fence, { k: 'dispatched' }> }
  | { readonly k: 'authorized'; readonly hold: Hold; readonly receipt: Receipt; readonly fence: Extract<Fence, { k: 'confirmed' }> }
  | { readonly k: 'issuing'; readonly hold: Hold; readonly receipt: Receipt; readonly tries: number }
  | { readonly k: 'issued'; readonly order: IssuedOrder; readonly receipt: Receipt }
  | { readonly k: 'capturedUnissued'; readonly receipt: Receipt; readonly remedy: Remedy }
  | { readonly k: 'declined'; readonly hold: Hold; readonly fence: Extract<Fence, { k: 'failed' }> }
  | { readonly k: 'expired'; readonly hold: Hold }
  | { readonly k: 'rehearsed'; readonly hold: Hold; readonly fence: Extract<Fence, { k: 'draft' }> }
  | { readonly k: 'parked'; readonly plan: Plan; readonly offer: Offer; readonly clickedAt: Iso }
  | { readonly k: 'missed'; readonly reason: 'soldOut' | 'queueTooLong' }
  | { readonly k: 'abandoned'; readonly at: Iso }
  | { readonly k: 'needsHuman'; readonly blocker: Blocker; readonly evidence: readonly Evidence[] };
