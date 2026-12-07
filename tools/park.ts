import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Cdp } from '../src/cdp/connection.ts';
import { Tab } from '../src/cdp/tab.ts';
import { loadConfig, planFromConfig } from '../src/config.ts';
import type { Durable, Offer } from '../src/model/domain.ts';
import { eur, iso, minor, ms, nowIso } from '../src/model/primitives.ts';
import { Journal } from '../src/core/journal.ts';
import { transition, type Trigger } from '../src/core/transition.ts';
import { isTerminal } from '../src/core/states.ts';
import { injectSource, BINDING } from '../src/inject/script.ts';
import { matchTarget } from '../src/core/matcher.ts';

const argv = process.argv.slice(2);
const configPath = argv.find((a) => !a.startsWith('--')) ?? 'ticket.config.json';
const deadlineMin = Number(process.env.PARK_DEADLINE_MIN ?? 120);

function log(msg: string): void {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

async function main(): Promise<void> {
  const cfg = loadConfig(configPath);
  if (cfg.mode.k !== 'park') {
    console.error(`park.ts needs config.mode "park", got "${cfg.mode.k}".`);
    process.exitCode = 2;
    return;
  }
  mkdirSync(cfg.outDir, { recursive: true });
  const startedAt = new Date();
  const plan = planFromConfig(cfg, startedAt);
  const journal = await Journal.openExisting(join(cfg.outDir, `${plan.attemptId}.jsonl`), plan.attemptId);

  const state: { phase: Durable } = { phase: { k: 'setup', plan } };

  const step = async (trig: Trigger, now = new Date()): Promise<boolean> => {
    const r = transition(state.phase, trig, now);
    if (r.k === 'refused') {
      log(`refused ${trig.t}: ${r.why}`);
      return true;
    }
    await journal.append({ at: nowIso(), monotonicMs: ms(Date.now() - startedAt.getTime()), body: { t: 'phase', to: r.next } });
    state.phase = r.next;
    log(`phase -> ${r.next.k === 'needsHuman' ? `needsHuman(${r.next.blocker.k})` : r.next.k}`);
    return !isTerminal(r.next);
  };

  let cdp: Cdp | null = null;
  try {
    cdp = await Cdp.attach(cfg.port);
    const tab = await Tab.attachExisting(cdp, (u) => u.includes(new URL(cfg.eventUrl).hostname));

    await step({
      t: 'preflightGreen',
      consent: { attemptId: plan.attemptId, maxTotal: plan.maxTotal, signedAt: iso(startedAt), ack: 'no-refund-on-dated-tickets' },
      openAt: cfg.openAtIso === null ? { k: 'unknown' } : { k: 'typed', at: cfg.openAtIso },
    });
    if (!(await step({ t: 'warmStarted' }))) return;

    const source = injectSource({ target: cfg.target, maxTotalMinor: minor(plan.maxTotal), ...(cfg.cardSelector !== null ? { cardSelector: cfg.cardSelector } : {}) });
    await tab.injectOnNewDocument(source);
    await tab.addBinding(BINDING);

    tab.onBinding(async (payload) => {
      await journal.append({ at: nowIso(), monotonicMs: ms(Date.now() - startedAt.getTime()), body: { t: 'observation', note: `binding ${payload.slice(0, 300)}` } });
      const m = JSON.parse(payload) as { t: string; [k: string]: unknown };
      if (m.t === 'ready') {
        if (state.phase.k === 'warming') await step({ t: 'pageReady' });
      } else if (m.t === 'clicked') {
        const offer = readOfferFromPayload(m);
        if (offer === null) return;
        if (state.phase.k === 'watching') {
          if (!(await step({ t: 'offerMatched', offer }))) return;
        }
        log(`in-page click reported for "${offer.label}" at ${String(m.ms)} ms`);
        await step({ t: 'cartAdded', offer });
      } else if (m.t === 'refuse') {
        if (m.why === 'overBudget') {
          await step({ t: 'blocked', blocker: { k: 'amountMismatch', expected: plan.maxTotal, actual: eur(Number(m.seen)) } });
        } else {
          log(`in-page click refused: ${String(m.why)}`);
        }
      }
    });

    // the waiting-room tab is already loaded and park must not reload it, so the new-document
    // registration alone would never boot the watcher on the current page
    await tab.evalInPage(source, false).catch(() => undefined);

    const deadline = Date.now() + deadlineMin * 60_000;
    while (!isTerminal(state.phase) && Date.now() < deadline) {
      await sleep(250);
      if (state.phase.k !== 'watching') continue;
      const offers = await readOffers(tab);
      const match = matchTarget(plan.target, offers, plan.maxTotal);
      if (match.k === 'ambiguous') await step({ t: 'targetAmbiguous', candidates: match.candidates });
      else if (match.k === 'exact') await step({ t: 'offerMatched', offer: match.offer });
    }

    if (state.phase.k === 'parked') {
      const offer = state.phase.offer;
      console.log('');
      console.log('============================================================');
      console.log(`  TICKET IN BASKET: "${offer.label}"  ${(offer.unitPrice.minor / 100).toFixed(2)} EUR`);
      console.log('  Go to the Chrome window now and complete payment.');
      console.log('  This tab is left open on purpose. Do NOT close it.');
      console.log('============================================================');
      console.log('');
    } else {
      log(`timeout after ${deadlineMin} min, phase ${state.phase.k}; no ticket added; tab left open`);
    }
  } finally {
    // drop the debug socket so the process exits; the tab and browser stay open so the human can pay
    cdp?.close();
    await journal.close();
  }
}

function readOfferFromPayload(m: { [k: string]: unknown }): Offer | null {
  const box = m.box as Offer['box'] | undefined;
  const label = m.label;
  const v = m.minor;
  if (box === undefined || typeof label !== 'string' || typeof v !== 'number' || !Number.isFinite(v)) return null;
  return { label, unitPrice: eur(v), remaining: null, soldOut: false, box, asOf: iso(new Date()) };
}

async function readOffers(tab: Tab): Promise<Offer[]> {
  const raw = await tab.evalInPage<string>(`JSON.stringify(window.__ticketBotOffers ? window.__ticketBotOffers() : [])`);
  const rows = JSON.parse(raw) as Array<{ label: string; minor: number | null; soldOut?: boolean; box: Offer['box'] }>;
  return rows.map((r) => ({ label: r.label, unitPrice: eur(r.minor ?? 0), remaining: null, soldOut: r.soldOut ?? false, box: r.box, asOf: iso(new Date()) }));
}

function sleep(msv: number): Promise<void> {
  return new Promise((r) => setTimeout(r, msv));
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
