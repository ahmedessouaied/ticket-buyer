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
const verbose = argv.includes('--verbose');

function log(msg: string): void {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function describeOffers(offers: readonly Offer[]): string {
  if (offers.length === 0) return 'no ticket cards on the page yet';
  const priced = offers.filter((o) => o.unitPrice.minor > 0);
  const live = priced.filter((o) => !o.soldOut);
  const cheapest = live.length === 0 ? null : live.reduce((a, b) => (b.unitPrice.minor < a.unitPrice.minor ? b : a));
  const liveText = live.map((o) => `${o.label.slice(0, 40)} ${(o.unitPrice.minor / 100).toFixed(2)}`).join(' | ');
  return `${offers.length} cards, ${live.length} live${cheapest === null ? '' : `, cheapest ${(cheapest.unitPrice.minor / 100).toFixed(2)}`}${liveText === '' ? '' : ` [${liveText}]`}`;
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
    log(`config ${configPath}: mode=${cfg.mode.k} target=${cfg.target.k} budget=${(cfg.maxTotalMinor / 100).toFixed(2)} EUR deadline=${deadlineMin}min`);
    log(`connecting to Chrome on 127.0.0.1:${cfg.port} ...`);
    try {
      cdp = await Cdp.attach(cfg.port);
    } catch (e) {
      log(`ERROR cannot reach Chrome on port ${cfg.port}. Is Chrome on that port already running?`);
      log(`start it with --remote-debugging-port=${cfg.port}, then keep that window open. (${e instanceof Error ? e.message : String(e)})`);
      process.exitCode = 4;
      return;
    }
    const host = new URL(cfg.eventUrl).hostname;
    log(`connected. looking for an open ${host} tab ...`);
    let tab: Tab;
    try {
      tab = await Tab.attachExisting(cdp, (u) => u.includes(host));
    } catch (e) {
      log(`ERROR ${e instanceof Error ? e.message : String(e)}`);
      log('open the event page in that Chrome window, then run park again.');
      process.exitCode = 5;
      return;
    }
    log(`attached to tab ${tab.targetId}`);

    await step({
      t: 'preflightGreen',
      consent: { attemptId: plan.attemptId, maxTotal: plan.maxTotal, signedAt: iso(startedAt), ack: 'no-refund-on-dated-tickets' },
      openAt: cfg.openAtIso === null ? { k: 'unknown' } : { k: 'typed', at: cfg.openAtIso },
    });
    if (!(await step({ t: 'warmStarted' }))) return;

    const source = injectSource({ target: cfg.target, maxTotalMinor: minor(plan.maxTotal), ...(cfg.cardSelector !== null ? { cardSelector: cfg.cardSelector } : {}) });
    await tab.injectOnNewDocument(source);
    await tab.addBinding(BINDING);
    log('watcher armed (survives navigation, no reload)');

    tab.onBinding(async (payload) => {
      await journal.append({ at: nowIso(), monotonicMs: ms(Date.now() - startedAt.getTime()), body: { t: 'observation', note: `binding ${payload.slice(0, 300)}` } });
      const m = JSON.parse(payload) as { t: string; [k: string]: unknown };
      if (m.t === 'ready') {
        log('the watcher booted in the page');
        if (state.phase.k === 'warming') await step({ t: 'pageReady' });
      } else if (m.t === 'booted') {
        if (m.webdriver === true) log('WARN page reports navigator.webdriver=true; bot protection may block this.');
      } else if (m.t === 'clicked') {
        const offer = readOfferFromPayload(m);
        if (offer === null) {
          log(`WARN page reported a click with an unreadable payload: ${payload.slice(0, 200)}`);
          return;
        }
        if (state.phase.k === 'watching') {
          if (!(await step({ t: 'offerMatched', offer }))) return;
        }
        log(`CLICKED "${offer.label}" ${(offer.unitPrice.minor / 100).toFixed(2)} EUR at ${String(m.ms)} ms`);
        await step({ t: 'cartAdded', offer });
      } else if (m.t === 'refuse') {
        if (m.why === 'overBudget') {
          log(`REFUSED: cheapest ticket ${(Number(m.seen) / 100).toFixed(2)} EUR is over your ${(plan.maxTotal.minor / 100).toFixed(2)} EUR budget`);
          await step({ t: 'blocked', blocker: { k: 'amountMismatch', expected: plan.maxTotal, actual: eur(Number(m.seen)) } });
        } else if (m.why === 'ambiguous') {
          log('REFUSED: two live tickets tie on price, not guessing. Raise the budget or name one tier.');
          await step({ t: 'blocked', blocker: { k: 'ambiguousTarget', candidates: [] } });
        } else if (m.why === 'boxMoved') {
          log('REFUSED: the ticket card moved before the click. It will retry on the next change.');
        } else {
          log(`REFUSED: ${String(m.why)}`);
        }
      }
    });

    // the waiting-room tab is already loaded and park must not reload it, so the new-document
    // registration alone would never boot the watcher on the current page
    const boot = await tab.evalInPage(source, false).then(() => null).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    if (boot !== null) {
      log(`WARN could not boot the watcher in the current page: ${boot}`);
      log('it will still try after the next navigation. If nothing happens, reload the tab once.');
    }

    const startedWatching = state.phase.k === 'watching';
    if (!startedWatching) log('waiting for the page watcher to report ready ...');
    const deadline = Date.now() + deadlineMin * 60_000;
    let lastHeartbeat = Date.now();
    let lastSummary = '';
    while (!isTerminal(state.phase) && Date.now() < deadline) {
      await sleep(250);
      if (state.phase.k !== 'watching') continue;
      let offers: Offer[];
      try {
        offers = await readOffers(tab);
      } catch (e) {
        log(`WARN could not read the page this cycle: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      const match = matchTarget(plan.target, offers, plan.maxTotal);
      const summary = describeOffers(offers);
      if (verbose || summary !== lastSummary) {
        log(`page: ${summary}${match.k === 'exact' ? ` -> target matched "${match.offer.label}"` : ''}`);
        lastSummary = summary;
      }
      if (match.k === 'ambiguous') await step({ t: 'targetAmbiguous', candidates: match.candidates });
      else if (match.k === 'exact') await step({ t: 'offerMatched', offer: match.offer });
      if (Date.now() - lastHeartbeat >= 30_000) {
        const left = Math.max(0, Math.round((deadline - Date.now()) / 1000));
        log(`heartbeat: watching, ${left}s left of the ${deadlineMin}min window`);
        lastHeartbeat = Date.now();
      }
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
      log('parked: stopping. Chrome stays open.');
    } else {
      log(`TIMEOUT after ${deadlineMin} min in phase ${state.phase.k}; no ticket added.`);
      log('Chrome is still open. If tickets appear later, buy by hand, or rerun park.');
    }
  } finally {
    // drop the debug socket so the process exits; the tab and browser stay open so the human can pay
    cdp?.close();
    await journal.close();
  }
}

function readOfferFromPayload(m: { [k: string]: unknown }): Offer | null {
  const label = m.label;
  const v = m.minor;
  if (typeof label !== 'string' || typeof v !== 'number' || !Number.isFinite(v)) return null;
  const box = m.box as Offer['box'] | undefined;
  return { label, unitPrice: eur(v), remaining: null, soldOut: false, box: box ?? { x: 0, y: 0, w: 0, h: 0 }, asOf: iso(new Date()) };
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
  log(`FATAL ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
