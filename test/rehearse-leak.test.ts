import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transition } from '../src/core/transition.ts';
import type { Durable, Plan } from '../src/model/domain.ts';
import { attemptId, eur, eventId, iso } from '../src/model/primitives.ts';

const at = iso('2026-12-05T12:00:00.000Z');
const plan: Plan = {
  attemptId: attemptId('a1'),
  eventId: eventId('e1'),
  eventUrl: 'https://shotgun.live/events/e1',
  target: { k: 'label', label: 'Early Bird', observedAt: at },
  accessCode: null,
  payment: { k: 'savedCard', methodId: 'pm_1' },
  maxTotal: eur(6000),
  mode: { k: 'rehearse' },
  armedAt: at,
};

const offer = { label: 'Early Bird', unitPrice: eur(2500), remaining: 4, soldOut: false, box: { x: 0, y: 0, w: 10, h: 10 }, asOf: at };

test('rehearsal reaches the fence with a draft and never a dispatched fence', () => {
  let phase: Durable = { k: 'selecting', plan, offer };
  const r = transition(phase, { t: 'reachedFence', hold: { total: offer.unitPrice, expiresAt: null, asOf: at } }, new Date(at));
  assert.equal(r.k, 'ok');
  if (r.k !== 'ok') return;
  phase = r.next;
  assert.equal(phase.k, 'rehearsed');
  if (phase.k !== 'rehearsed') return;
  assert.equal(phase.fence.k, 'draft');
});
