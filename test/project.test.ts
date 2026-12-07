import { test } from 'node:test';
import assert from 'node:assert/strict';
import { project } from '../src/core/project.ts';
import type { AttemptEvent } from '../src/core/journal-types.ts';
import type { Durable } from '../src/model/domain.ts';
import { attemptId, eur, eventId, iso, ms } from '../src/model/primitives.ts';

const at = iso('2026-12-05T12:00:00.000Z');
const plan = {
  attemptId: attemptId('a1'),
  eventId: eventId('e1'),
  eventUrl: 'https://shotgun.live/events/e1',
  target: { k: 'label' as const, label: 'Early Bird', observedAt: at },
  accessCode: null,
  payment: { k: 'savedCard' as const, methodId: 'pm_1' },
  maxTotal: eur(6000),
  mode: { k: 'live' as const },
  armedAt: at,
};

function ev(seq: number, to: Durable): AttemptEvent {
  return { seq, attemptId: plan.attemptId, at, monotonicMs: ms(seq), body: { t: 'phase', to } };
}

test('a complete journal returns the last phase', () => {
  const events = [ev(1, { k: 'setup', plan }), ev(2, { k: 'warming', plan })];
  const p = project(events);
  assert.equal(p?.k, 'warming');
});

test('an empty journal invents nothing', () => {
  assert.equal(project([]), null);
});

test('a truncated journal returns the phase reached before truncation', () => {
  const events = [ev(1, { k: 'setup', plan }), ev(2, { k: 'warming', plan })];
  const p = project(events.slice(0, 1));
  assert.equal(p?.k, 'setup');
});
