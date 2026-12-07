import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';

const page = (open: boolean) => `<!doctype html><html><body style="font-family:sans-serif;padding:40px">
<h1>Local rehearsal event</h1>
<div id="list">${open
  ? '<button class="tier" style="display:block;width:320px;padding:24px;font-size:18px">Early Bird · 25,00 €</button>'
  : '<p>Sales closed</p>'}<div>`
;

const server = createServer((req, res) => {
  const open = req.url?.startsWith('/favicon.ico') ? true : Date.now() - start > 1500;
  res.setHeader('content-type', req.url?.startsWith('/favicon.ico') ? 'image/x-icon' : 'text/html; charset=utf-8');
  res.end(req.url?.startsWith('/favicon.ico') ? '' : page(open));
});
const start = Date.now();
server.listen(8099, () => console.log('serving on 8099'));

setTimeout(() => {
  server.close();
  process.exit(0);
}, 45_000);

writeFileSync('ticket.config.local.json', JSON.stringify({
  mode: 'rehearse',
  eventUrl: 'http://127.0.0.1:8099/event',
  eventId: 'local-rehearsal',
  target: { k: 'label', label: 'Early Bird · 25,00 €' },
  maxTotalMinor: 6000,
  accessCode: null,
  paymentMethodId: 'pm_local',
  openAt: null,
  chromePath: null,
  profileDir: '.tmp/profile',
  outDir: '.tmp/out',
  port: 9333,
}, null, 2));
