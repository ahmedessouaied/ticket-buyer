import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchTarget } from '../src/core/matcher.ts';
import type { Offer, TicketTarget } from '../src/model/domain.ts';
import { eur, iso } from '../src/model/primitives.ts';

const at = iso('2026-12-05T12:00:00.000Z');
const target: TicketTarget = { k: 'label', label: 'Early Bird', observedAt: at };

function offer(label: string, euros: number, soldOut = false): Offer {
  return { label, unitPrice: eur(euros * 100), remaining: 4, soldOut, box: { x: 0, y: 0, w: 10, h: 10 }, asOf: at };
}

test('exact label within budget matches', () => {
  const m = matchTarget(target, [offer('Standard', 80), offer('Early Bird', 50)], eur(6000));
  assert.equal(m.k, 'exact');
});

test('a label one character off does not match', () => {
  const m = matchTarget(target, [offer('Early Bird!', 50), offer('early bird', 50)], eur(6000));
  assert.equal(m.k, 'noMatch');
});

test('two tiers sharing the label is ambiguous', () => {
  const m = matchTarget(target, [offer('Early Bird', 50), offer('Early Bird', 60)], eur(6000));
  assert.equal(m.k, 'ambiguous');
});

test('single tier above budget does not match', () => {
  const m = matchTarget(target, [offer('Early Bird', 70)], eur(6000));
  assert.equal(m.k, 'noMatch');
});

const cheapest: TicketTarget = { k: 'cheapest', observedAt: at };

test('cheapest picks the lowest price among buyable', () => {
  const m = matchTarget(cheapest, [offer('GA', 80), offer('Early Bird', 50), offer('VIP', 120)], eur(6000));
  assert.equal(m.k, 'exact');
  if (m.k === 'exact') assert.equal(m.offer.label, 'Early Bird');
});

test('cheapest skips sold out offers', () => {
  const m = matchTarget(cheapest, [offer('GA', 60), offer('Early Bird', 50, true)], eur(6000));
  assert.equal(m.k, 'exact');
  if (m.k === 'exact') assert.equal(m.offer.label, 'GA');
});

test('cheapest with two equal lowest prices is ambiguous', () => {
  const m = matchTarget(cheapest, [offer('GA', 50), offer('Early Bird', 50), offer('VIP', 120)], eur(6000));
  assert.equal(m.k, 'ambiguous');
});

test('cheapest with all sold out does not match', () => {
  const m = matchTarget(cheapest, [offer('GA', 50, true), offer('VIP', 80, true)], eur(6000));
  assert.equal(m.k, 'noMatch');
});

test('cheapest above budget does not match', () => {
  const m = matchTarget(cheapest, [offer('GA', 70), offer('VIP', 120)], eur(6000));
  assert.equal(m.k, 'noMatch');
});
