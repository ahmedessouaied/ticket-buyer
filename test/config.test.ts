import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config.ts';

const base = {
  mode: 'rehearse',
  eventUrl: 'https://shotgun.live/events/e1',
  eventId: 'e1',
  maxTotalMinor: 6000,
  paymentMethodId: 'pm_1',
  profileDir: 'profile',
  outDir: 'out',
};

test('legacy targetLabel maps to label target', () => {
  const c = parseConfig({ ...base, targetLabel: 'Early Bird' });
  assert.deepEqual(c.target, { k: 'label', label: 'Early Bird' });
});

test('target of cheapest maps to cheapest', () => {
  const c = parseConfig({ ...base, target: { k: 'cheapest' } });
  assert.deepEqual(c.target, { k: 'cheapest' });
});

test('target of label maps to label', () => {
  const c = parseConfig({ ...base, target: { k: 'label', label: 'X' } });
  assert.deepEqual(c.target, { k: 'label', label: 'X' });
});

test('no target throws', () => {
  assert.throws(() => parseConfig({ ...base }), /config\.target is required/);
});
