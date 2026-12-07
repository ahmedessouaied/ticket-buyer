import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { Cdp } from '../src/cdp/connection.ts';
import { Tab } from '../src/cdp/tab.ts';
import { launchChrome, findChrome } from '../src/cdp/launch.ts';

const configPath = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'ticket.config.json';
const cfg = loadConfig(configPath);

const walk = `(() => {
  const priceRe = /(\\d+)[.,](\\d{2})\\s*€|€\\s*(\\d+)[.,](\\d{2})/;
  const readPrice = (t) => {
    const m = priceRe.exec(t);
    if (!m) return null;
    const whole = m[1] != null ? m[1] : m[3];
    const cents = m[2] != null ? m[2] : m[4];
    return Number(whole) * 100 + Number(cents);
  };
  const path = (el) => {
    const parts = [];
    let n = el;
    while (n && n.nodeType === 1 && n !== document.body) {
      let sel = n.tagName.toLowerCase();
      if (n.id) { parts.unshift(sel + '#' + n.id); break; }
      const ti = n.getAttribute('data-testid');
      if (ti) { parts.unshift('[data-testid="' + ti + '"]'); break; }
      const cls = n.getAttribute('class');
      if (cls) sel += '.' + cls.trim().split(/\\s+/).slice(0, 2).join('.');
      parts.unshift(sel);
      n = n.parentElement;
    }
    return parts.join(' > ');
  };
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const out = { url: location.href, title: document.title, candidates: [], accessCode: null, ctas: [] };
  for (const el of document.querySelectorAll('[data-testid], [role="button"], button, a, li, div')) {
    const t = norm(el.innerText);
    if (t.length === 0 || t.length > 240) continue;
    const minor = readPrice(t);
    const looksLikeTier = /sold out|from |access|tier|\b(mon|tue|wed|thu|fri|sat|sun)\b|\bday\b/i.test(t);
    if (minor != null || looksLikeTier) {
      out.candidates.push({ label: t, minor, selector: path(el), tag: el.tagName.toLowerCase(), testid: el.getAttribute('data-testid') });
    }
    if (/tickets now|buy ticket|on sale|see tickets/i.test(t)) out.ctas.push({ label: t, selector: path(el) });
  }
  for (const input of document.querySelectorAll('input')) {
    const hay = ((input.getAttribute('placeholder') || '') + ' ' + (input.getAttribute('name') || '') + ' ' + (input.getAttribute('type') || '')).toLowerCase();
    if (/code|access|password/.test(hay)) out.accessCode = { selector: path(input), placeholder: input.getAttribute('placeholder') };
  }
  const seen = new Set();
  out.candidates = out.candidates.filter((c) => (seen.has(c.selector) ? false : (seen.add(c.selector), true)));
  return JSON.stringify(out);
})()`;

async function main(): Promise<void> {
  const chromePath = cfg.chromePath ?? findChrome(process.platform, process.env);
  if (chromePath === null) throw new Error('Chrome not found. set chromePath in config.');
  const chrome = await launchChrome({ chromePath, profileDir: cfg.profileDir, port: cfg.port, eventUrl: cfg.eventUrl });
  const cdp = await Cdp.attach(cfg.port);
  const tab = await Tab.open(cdp, cfg.eventUrl);
  try {
    await tab.nav(cfg.eventUrl);
    const raw = JSON.parse(await tab.evalInPage<string>(walk)) as {
      url: string;
      title: string;
      candidates: Array<{ label: string; minor: number; selector: string; tag: string; testid: string | null }>;
      accessCode: { selector: string; placeholder: string | null } | null;
      ctas: Array<{ label: string; selector: string }>;
    };
    const shot = await tab.screenshot();
    if (raw.url.startsWith('chrome-error://') || raw.url === 'about:blank') {
      throw new Error(`Chrome could not load ${cfg.eventUrl} (landed on ${raw.url}). check the URL and that any local server is running.`);
    }
    mkdirSync(cfg.outDir, { recursive: true });
    const report = {
      capturedAt: new Date().toISOString(),
      url: raw.url,
      title: raw.title,
      ctas: raw.ctas,
      accessCode: raw.accessCode,
      candidates: raw.candidates,
      targetHit: cfg.target.k === 'label' ? raw.candidates.filter((c) => c.label === cfg.target.label) : [],
    };
    const jsonPath = join(cfg.outDir, 'capture.json');
    const pngPath = join(cfg.outDir, 'capture.png');
    writeFileSync(jsonPath, JSON.stringify(report, null, 2));
    writeFileSync(pngPath, Buffer.from(shot, 'base64'));
    console.log(`captured ${raw.candidates.length} priced candidates from ${raw.url}`);
    console.log(`ctas: ${raw.ctas.map((c) => c.label).join(' | ') || 'none'}`);
    console.log(`access-code input: ${raw.accessCode?.selector ?? 'none'}`);
    console.log(`target ${cfg.target.k === 'label' ? `"${cfg.target.label}"` : 'cheapest'} hit ${report.targetHit.length} time(s)`);
    for (const c of report.candidates) console.log(`  ${c.minor}  ${c.selector}  ${c.label.slice(0, 60)}`);
    console.log(`\nreport: ${jsonPath}\nscreenshot: ${pngPath}`);
  } finally {
    await tab.close().catch(() => undefined);
    cdp.close();
    chrome.kill();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
