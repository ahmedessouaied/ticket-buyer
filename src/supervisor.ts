import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Cdp } from './cdp/connection.ts';
import { Tab } from './cdp/tab.ts';
import { chromeArgs, findChrome, launchChrome } from './cdp/launch.ts';
import { loadConfig, planFromConfig, type Config } from './config.ts';
import type { Durable, Offer } from './model/domain.ts';
import { iso, ms, nowIso } from './model/primitives.ts';
import { Journal, replay } from './core/journal.ts';
import { transition, type Trigger } from './core/transition.ts';
import { isTerminal } from './core/states.ts';
import { injectSource, BINDING } from './inject/script.ts';
import { sampleBounds, intersectAll, width, type Sample, type ClockBounds } from './core/clock.ts';
import { matchTarget } from './core/matcher.ts';
import { reconcile } from './core/reconcile.ts';
import { eur, minor } from './model/primitives.ts';

const argv = process.argv.slice(2);
const configPath = argv.find((a) => !a.startsWith('--')) ?? 'ticket.config.json';
const dryRun = argv.includes('--dry-run');

function log(msg: string): void {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

async function main(): Promise<void> {
  if (!existsSync(configPath)) {
    console.error(`no config at ${configPath}. copy ticket.config.example.json and fill it in.`);
    process.exitCode = 2;
    return;
  }
  const cfg = loadConfig(configPath);
  mkdirSync(cfg.outDir, { recursive: true });
  mkdirSync(cfg.profileDir, { recursive: true });
  const startedAt = new Date();
  const plan = planFromConfig(cfg, startedAt);
  const journalPath = join(cfg.outDir, `${plan.attemptId}.jsonl`);

  const prior = existsSync(journalPath) ? replay(readFileSync(journalPath, 'utf8')) : null;
  const recovery = reconcile(prior);
  if (recovery.k === 'blocked') {
    console.error(`unresolved money from ${recovery.phase.k}: ${recovery.why}. inspect ${journalPath} before arming again.`);
    process.exitCode = 3;
    return;
  }

  if (dryRun) {
    console.log(`dry run: attempt ${plan.attemptId}, target ${plan.target.k === 'label' ? `"${plan.target.label}"` : 'cheapest'}, mode ${plan.mode.k}`);
    console.log(`chrome args: ${chromeArgs({ chromePath: '', profileDir: cfg.profileDir, port: cfg.port, eventUrl: cfg.eventUrl }).join(' ')}`);
    return;
  }

  const journal = await Journal.openExisting(journalPath, plan.attemptId);
  const state: { phase: Durable } = { phase: { k: 'setup', plan } };

  const commit = async (next: Durable): Promise<boolean> => {
    await journal.append({ at: nowIso(), monotonicMs: ms(Date.now() - startedAt.getTime()), body: { t: 'phase', to: next } });
    state.phase = next;
    log(`phase -> ${next.k === 'needsHuman' ? `needsHuman(${next.blocker.k})` : next.k}`);
    return !isTerminal(next);
  };

  const step = async (trig: Trigger, now = new Date()): Promise<boolean> => {
    const r = transition(state.phase, trig, now);
    if (r.k === 'refused') {
      log(`refused ${trig.t}: ${r.why}`);
      return true;
    }
    return commit(r.next);
  };

  const chromePath = cfg.chromePath ?? findChrome(process.platform, process.env);
  if (chromePath === null) throw new Error('Chrome not found. set chromePath in config.');
  const chrome = await launchChrome({ chromePath, profileDir: cfg.profileDir, port: cfg.port, eventUrl: cfg.eventUrl });
  const cdp = await Cdp.attach(cfg.port);
  const tab = await Tab.open(cdp, cfg.eventUrl);

  try {
    const bounds = await measureClock(tab);
    log(`clock width ${width(bounds).toFixed(0)} ms`);

    await step({
      t: 'preflightGreen',
      consent: { attemptId: plan.attemptId, maxTotal: plan.maxTotal, signedAt: iso(startedAt), ack: 'no-refund-on-dated-tickets' },
      openAt: cfg.openAtIso === null ? { k: 'unknown' } : { k: 'typed', at: cfg.openAtIso },
    });
    if (!(await step({ t: 'warmStarted' }))) return;
    await sleepUntilWarm(cfg);

    await tab.injectOnNewDocument(injectSource({ target: cfg.target, maxTotalMinor: minor(plan.maxTotal), ...(cfg.cardSelector !== null ? { cardSelector: cfg.cardSelector } : {}) }));
    await tab.addBinding(BINDING);

    tab.onBinding(async (payload) => {
      await journal.append({ at: nowIso(), monotonicMs: ms(Date.now() - startedAt.getTime()), body: { t: 'observation', note: `binding ${payload.slice(0, 300)}` } });
      const m = JSON.parse(payload) as { t: string; [k: string]: unknown };
      if (m.t === 'booted' && m.webdriver === true) await step({ t: 'blocked', blocker: { k: 'botChallenge' } });
      else if (m.t === 'ready') {
        if (!isTerminal(state.phase)) await step({ t: 'pageReady' });
      }
      else if (m.t === 'clicked') await onInPageClick(m, state, plan, cfg, step);
      else if (m.t === 'refuse') {
        const blocker = m.why === 'overBudget'
          ? { k: 'amountMismatch', expected: plan.maxTotal, actual: eur(Number(m.seen)) } as const
          : { k: 'clickRefused', path: 'inPage', box: { x: 0, y: 0, w: 0, h: 0 } } as const;
        await step({ t: 'blocked', blocker });
      }
    });

    await tab.reload();

    const deadline = Date.now() + 20 * 60_000;
    while (!isTerminal(state.phase) && Date.now() < deadline) {
      await sleep(250);
      if (state.phase.k !== 'watching') continue;
      const offers = await readOffers(tab);
      const match = matchTarget(plan.target, offers, plan.maxTotal);
      if (match.k === 'ambiguous') await step({ t: 'targetAmbiguous', candidates: match.candidates });
      else if (match.k === 'exact') await step({ t: 'offerMatched', offer: match.offer });
    }

    if (!isTerminal(state.phase)) await step({ t: 'kill', at: nowIso() });
    log(`final ${state.phase.k}`);
  } finally {
    await journal.close();
    await tab.close().catch(() => undefined);
    cdp.close();
    chrome.kill();
  }
}

async function onInPageClick(
  m: { [k: string]: unknown },
  state: { phase: Durable },
  plan: ReturnType<typeof planFromConfig>,
  cfg: Config,
  step: (t: Trigger, now?: Date) => Promise<boolean>,
): Promise<void> {
  const offer = readOfferFromPayload(m);
  if (offer === null) return;
  if (state.phase.k === 'setup' || state.phase.k === 'armed' || state.phase.k === 'warming') {
    if (!(await step({ t: 'pageReady' }))) return;
  }
  if (state.phase.k !== 'selecting' && state.phase.k !== 'reserved' && !isTerminal(state.phase)) {
    if (!(await step({ t: 'offerMatched', offer }))) return;
  }
  log(`in-page click reported for "${offer.label}" at ${String(m.ms)} ms`);
  if (plan.mode.k === 'rehearse') {
    await step({ t: 'reachedFence', hold: { total: offer.unitPrice, expiresAt: null, asOf: iso(new Date()) } });
    return;
  }
  void cfg;
}

function readOfferFromPayload(m: { [k: string]: unknown }): Offer | null {
  const box = m.box as Offer['box'] | undefined;
  const label = m.label;
  const minorv = m.minor;
  if (box === undefined || typeof label !== 'string' || typeof minorv !== 'number' || !Number.isFinite(minorv)) return null;
  return { label, unitPrice: eur(minorv), remaining: null, soldOut: false, box, asOf: iso(new Date()) };
}

async function readOffers(tab: Tab): Promise<Offer[]> {
  const raw = await tab.evalInPage<string>(`JSON.stringify(window.__ticketBotOffers ? window.__ticketBotOffers() : [])`);
  const rows = JSON.parse(raw) as Array<{ label: string; minor: number | null; soldOut?: boolean; box: Offer['box'] }>;
  return rows.map((r) => ({ label: r.label, unitPrice: eur(r.minor ?? 0), remaining: null, soldOut: r.soldOut ?? false, box: r.box, asOf: iso(new Date()) }));
}

async function measureClock(tab: Tab): Promise<ClockBounds> {
  const samples: Sample[] = [];
  for (let i = 0; i < 20; i++) {
    const expr = `(async () => { const t0 = performance.now(); const r = await fetch('/favicon.ico', { cache: 'no-store' }); const t1 = performance.now(); return JSON.stringify({ t0, t1, d: r.headers.get('date') }); })()`;
    const out = JSON.parse(await tab.evalInPage<string>(expr)) as { t0: number; t1: number; d: string };
    const s = sampleBounds({ sentAt: ms(out.t0), receivedAt: ms(out.t1), dateHeader: out.d });
    if (!('k' in s)) samples.push({ sentAt: ms(out.t0), receivedAt: ms(out.t1), dateHeader: out.d });
    await sleep(150 + ((i * 97) % 600));
  }
  const b = intersectAll(samples);
  if (b === null) throw new Error('clock samples did not intersect');
  return b;
}

function sleep(msv: number): Promise<void> {
  return new Promise((r) => setTimeout(r, msv));
}

async function sleepUntilWarm(cfg: Config): Promise<void> {
  if (cfg.openAtIso === null) return;
  const wait = new Date(cfg.openAtIso).getTime() - 90_000 - Date.now();
  if (wait > 0) await sleep(wait);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
