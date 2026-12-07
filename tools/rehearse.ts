import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { project } from '../src/core/project.ts';
import type { AttemptEvent } from '../src/core/journal-types.ts';

const targetLabel = 'Early Bird · 25,00 €';
const budget = 6000;
const cardSelector = '[data-testid="ticket-tier"]';

const tier = `<div data-testid="ticket-tier" role="button" tabindex="0" style="display:block;width:320px;padding:24px;font-size:18px;border:1px solid #ccc;cursor:pointer"><span style="font-weight:600">${targetLabel}</span></div>`;

const page = (open: boolean) => `<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:sans-serif;padding:40px">
<h1>Local rehearsal event</h1>
<section aria-label="Tickets">${open
  ? `<button class="cta" style="display:block;margin-bottom:16px;padding:14px 20px;font-size:16px">TICKETS NOW AT €25.00</button>${tier}`
  : '<p>Sales closed</p>'}</section>`;

const started = Date.now();
const server = createServer((req, res) => {
  const icon = req.url?.startsWith('/favicon.ico') === true;
  const open = icon || Date.now() - started > 1500;
  res.setHeader('content-type', icon ? 'image/x-icon' : 'text/html; charset=utf-8');
  res.end(icon ? '' : page(open));
});

function listen(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
}

const work = mkdtempSync(join(tmpdir(), 'ticket-rehearse-'));
const port = 9600 + Math.floor(Math.random() * 300);
const cdpPort = port + 400;
const configPath = join(work, 'config.json');
mkdirSync(join(work, 'out'), { recursive: true });

let exitCode = 1;
try {
  await listen(port);
  const base = `http://127.0.0.1:${port}`;
  const { writeFileSync } = await import('node:fs');
  writeFileSync(configPath, JSON.stringify({
    mode: 'rehearse',
    eventUrl: `${base}/event`,
    eventId: 'local-rehearsal',
    target: { k: 'label', label: targetLabel },
    cardSelector,
    maxTotalMinor: budget,
    accessCode: null,
    paymentMethodId: 'pm_local',
    openAt: null,
    chromePath: null,
    profileDir: join(work, 'profile'),
    outDir: join(work, 'out'),
    port: cdpPort,
  }));

  const child = spawn(process.execPath, ['src/supervisor.ts', configPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d.toString()));
  child.stderr.on('data', (d) => (out += d.toString()));
  const done = new Promise<number>((r) => child.on('exit', (c) => r(c ?? 1)));
  const code = await Promise.race([done, delay(40000).then(() => -1)]);
  if (code === -1) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    await done;
  }
  console.log(out.trim());

  const file = (await import('node:fs/promises')).then;
  const dir = join(work, 'out');
  const name = existsSync(dir) ? (await import('node:fs')).readdirSync(dir)[0] : undefined;
  if (name === undefined) throw new Error('no journal written');
  const events = readFileSync(join(dir, name), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as AttemptEvent);
  const final = project(events);
  console.log(`\nfinal phase: ${final?.k ?? 'none'}`);
  if (final?.k === 'rehearsed') {
    console.log('PASS: reached the fence in rehearse mode, no click dispatched');
    exitCode = 0;
  } else {
    console.log('FAIL: expected rehearsed');
  }
  void file;
} finally {
  server.close();
  await delay(100);
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    // chrome may still hold a file on win32, ignore
  }
}
process.exitCode = exitCode;
