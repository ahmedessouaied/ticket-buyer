import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intersectAll, localAt, sampleBounds, width, type Sample } from '../src/core/clock.ts';
import { ms } from '../src/model/primitives.ts';

const date = 'Sat, 05 Dec 2026 12:00:00 GMT';
const base = Date.parse(date);

function sample(sent: number, rtt: number): Sample {
  return { sentAt: ms(sent), receivedAt: ms(sent + rtt), dateHeader: date };
}

function spread(count: number): number[] {
  let x = 42;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    x = (x * 16807) % 2147483647;
    out.push(x % 960);
  }
  return out.sort((a, b) => a - b);
}

test('jittered samples narrow the bound', () => {
  const samples = spread(20).map((t) => sample(base + t, 30));
  const b = intersectAll(samples);
  assert.ok(b);
  if (!b) return;
  assert.ok(width(b) <= 120, `width ${width(b)}`);
});

test('evenly spaced samples fail to narrow the bound', () => {
  const samples = Array.from({ length: 20 }, (_, i) => sample(base + ((i * 500) % 960), 30));
  const b = intersectAll(samples);
  assert.ok(b);
  if (!b) return;
  assert.ok(width(b) >= 150, `width ${width(b)}`);
});

test('inverted bounds are rejected', () => {
  const s: Sample = { sentAt: ms(50), receivedAt: ms(10), dateHeader: date };
  assert.deepEqual(sampleBounds(s), { k: 'inverted' });
});

test('reload schedules at T0 minus the high bound, never plus the low', () => {
  const b = { lo: ms(base - 4000), hi: ms(base - 3900) };
  const local = localAt(base + 10000, b);
  assert.equal(local, 10000 + 3900);
});
