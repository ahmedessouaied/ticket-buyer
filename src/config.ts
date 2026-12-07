import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Iso, attemptId, eur, eventId, iso } from './model/primitives.ts';
import type { Plan, RunMode } from './model/domain.ts';

export type ConfigTarget =
  | { readonly k: 'label'; readonly label: string }
  | { readonly k: 'cheapest' };

export interface Config {
  readonly eventUrl: string;
  readonly eventId: string;
  readonly target: ConfigTarget;
  readonly cardSelector: string | null;
  readonly maxTotalMinor: number;
  readonly accessCode: string | null;
  readonly paymentMethodId: string;
  readonly mode: RunMode;
  readonly openAtIso: Iso | null;
  readonly chromePath: string | null;
  readonly profileDir: string;
  readonly outDir: string;
  readonly port: number;
}

type Raw = Record<string, unknown>;

function parseTarget(raw: Raw): ConfigTarget {
  const legacy = raw.targetLabel;
  const target = raw.target;
  if (legacy !== undefined && target !== undefined) {
    throw new Error("config.targetLabel and config.target are mutually exclusive; use config.target");
  }
  if (typeof legacy === 'string' && legacy.length > 0) return { k: 'label', label: legacy };
  if (target === undefined) {
    throw new Error("config.target is required: {\"k\":\"cheapest\"} or {\"k\":\"label\",\"label\":\"...\"}");
  }
  if (typeof target !== 'object' || target === null) {
    throw new Error('config.target must be an object with a "k" of "label" or "cheapest"');
  }
  const t = target as Record<string, unknown>;
  if (t.k === 'cheapest') return { k: 'cheapest' };
  if (t.k === 'label') {
    const label = t.label;
    if (typeof label !== 'string' || label.length === 0) {
      throw new Error('config.target.label must be a non-empty string when k is "label"');
    }
    return { k: 'label', label };
  }
  throw new Error('config.target.k must be "label" or "cheapest"');
}

export function parseConfig(raw: Raw): Config {
  const str = (k: string, d?: string): string => {
    const v = raw[k];
    if (typeof v === 'string' && v.length > 0) return v;
    if (d !== undefined) return d;
    throw new Error(`config.${k} must be a non-empty string`);
  };
  const optionalStr = (k: string): string | null => {
    const v = raw[k];
    return typeof v === 'string' && v.length > 0 ? v : null;
  };
  const mode = raw.mode;
  if (mode !== 'live' && mode !== 'rehearse' && mode !== 'park') throw new Error("config.mode must be 'rehearse', 'park' or 'live'");
  if (mode === 'live') {
    throw new Error('live mode is disabled in this build. every run is rehearse, park or nothing; nothing dispatches a pay click.');
  }
  const maxTotalMinor = raw.maxTotalMinor;
  if (typeof maxTotalMinor !== 'number' || !Number.isSafeInteger(maxTotalMinor) || maxTotalMinor <= 0) {
    throw new Error('config.maxTotalMinor must be a positive integer number of cents');
  }
  const port = typeof raw.port === 'number' ? raw.port : 9222;
  if (port === 0) throw new Error('config.port 0 reads as automation to Chromium, pick a specific port');
  const openAt = optionalStr('openAt');
  return {
    eventUrl: str('eventUrl'),
    eventId: str('eventId'),
    target: parseTarget(raw),
    cardSelector: optionalStr('cardSelector'),
    maxTotalMinor,
    accessCode: optionalStr('accessCode'),
    paymentMethodId: str('paymentMethodId'),
    mode: { k: mode },
    openAtIso: openAt === null ? null : iso(openAt),
    chromePath: optionalStr('chromePath'),
    profileDir: str('profileDir'),
    outDir: str('outDir', 'out'),
    port,
  };
}

export function loadConfig(path: string): Config {
  const c = parseConfig(JSON.parse(readFileSync(path, 'utf8')) as Raw);
  return {
    ...c,
    profileDir: resolve(c.profileDir),
    outDir: resolve(c.outDir),
    chromePath: c.chromePath === null ? null : resolve(c.chromePath),
  };
}

export function planFromConfig(c: Config, at: Date): Plan {
  const id = iso(at);
  return {
    attemptId: attemptId(`${c.eventId}-${at.getTime().toString(36)}`),
    eventId: eventId(c.eventId),
    eventUrl: c.eventUrl,
    target: c.target.k === 'label' ? { k: 'label', label: c.target.label, observedAt: id } : { k: 'cheapest', observedAt: id },
    accessCode: c.accessCode,
    payment: { k: 'savedCard', methodId: c.paymentMethodId },
    maxTotal: eur(c.maxTotalMinor),
    mode: c.mode,
    armedAt: id,
  };
}
