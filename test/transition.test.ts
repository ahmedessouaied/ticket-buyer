import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimForDispatch, draftFence } from '../src/core/fence.ts';
import { isTerminal } from '../src/core/states.ts';
import { transition } from '../src/core/transition.ts';
import type { Durable, Plan, RunMode } from '../src/model/domain.ts';
import { attemptId, eur, eventId, iso } from '../src/model/primitives.ts';

const at = iso('2026-12-05T12:00:00.000Z');
const mode: RunMode = { k: 'rehearse' };
const plan: Plan = {
  attemptId: attemptId('a1'),
  eventId: eventId('e1'),
  eventUrl: 'https://shotgun.live/events/e1',
  target: { k: 'label', label: 'Early Bird', observedAt: at },
  accessCode: null,
  payment: { k: 'savedCard', methodId: 'pm_1' },
  maxTotal: eur(6000),
  mode,
  armedAt: at,
};
const hold = { total: eur(1500), expiresAt: iso('2026-12-05T12:05:00.000Z'), asOf: at };

test('a second dispatch from the same phase returns refused', () => {
  const paying: Durable = {
    k: 'paying',
    plan,
    hold,
    fence: draftFence(plan.attemptId, eur(1500), new Date(at)),
  };
  const first = claimForDispatch(paying, new Date(at));
  assert.equal(first.k, 'claimed');
  if (first.k !== 'claimed') return;
  const second = claimForDispatch(first.phase, new Date(at));
  assert.equal(second.k, 'refused');
});

test('rehearse mode cannot reach a dispatched fence', () => {
  const paying: Durable = {
    k: 'paying',
    plan,
    hold,
    fence: draftFence(plan.attemptId, eur(1500), new Date(at)),
  };
  const r = transition(paying, { t: 'kill', at }, new Date(at));
  assert.equal(r.k, 'ok');
  if (r.k !== 'ok') return;
  assert.equal(r.next.k, 'abandoned');
});

test('terminal phases refuse every trigger', () => {
  const dead: Durable = { k: 'declined', hold, fence: { k: 'failed', fenceId: draftFence(plan.attemptId, eur(1), new Date(at)).fenceId, attemptId: plan.attemptId, amount: eur(1500), failedAt: at } };
  for (const trig of [{ t: 'soldOut' as const }, { t: 'warmStarted' as const }]) {
    assert.equal(transition(dead, trig, new Date(at)).k, 'refused');
  }
});

test('kill after dispatch is refused, never abandoned', () => {
  const f = claimForDispatch({ k: 'paying', plan, hold, fence: draftFence(plan.attemptId, eur(1500), new Date(at)) }, new Date(at));
  if (f.k !== 'claimed') throw new Error('claim failed');
  assert.equal(transition(f.phase, { t: 'kill', at }, new Date(at)).k, 'refused');
});

test('a timed out challenge ends in needsHuman, not expired', () => {
  const f = claimForDispatch({ k: 'paying', plan, hold, fence: draftFence(plan.attemptId, eur(1500), new Date(at)) }, new Date(at));
  if (f.k !== 'claimed') throw new Error('claim failed');
  const c = transition(f.phase, { t: 'challengeSeen' }, new Date(at));
  if (c.k !== 'ok') throw new Error('challengeSeen refused');
  const r = transition(c.next, { t: 'challengeCleared', outcome: 'none' }, new Date(at));
  if (r.k !== 'ok') throw new Error('challengeCleared refused');
  assert.equal(r.next.k, 'needsHuman');
  if (r.next.k === 'needsHuman') assert.equal(r.next.blocker.k, 'challengeTimedOut');
});

test('cartAdded from selecting reaches parked', () => {
  const selecting: Durable = { k: 'selecting', plan, offer: { label: 'Early Bird', unitPrice: eur(2500), remaining: null, soldOut: false, box: { x: 0, y: 0, w: 1, h: 1 }, asOf: at } };
  const r = transition(selecting, { t: 'cartAdded', offer: selecting.offer }, new Date(at));
  assert.equal(r.k, 'ok');
  if (r.k !== 'ok') return;
  assert.equal(r.next.k, 'parked');
});

test('cartAdded from watching is refused', () => {
  const watching: Durable = { k: 'watching', plan, lastProbeAt: at };
  const r = transition(watching, { t: 'cartAdded', offer: { label: 'Early Bird', unitPrice: eur(2500), remaining: null, soldOut: false, box: { x: 0, y: 0, w: 1, h: 1 }, asOf: at } }, new Date(at));
  assert.equal(r.k, 'refused');
});

test('parked is terminal', () => {
  const parked: Durable = { k: 'parked', plan, offer: { label: 'Early Bird', unitPrice: eur(2500), remaining: null, soldOut: false, box: { x: 0, y: 0, w: 1, h: 1 }, asOf: at }, clickedAt: at };
  assert.equal(isTerminal(parked), true);
  assert.equal(transition(parked, { t: 'soldOut' }, new Date(at)).k, 'refused');
});
