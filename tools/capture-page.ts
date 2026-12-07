import { createServer } from 'node:http';

const label = 'Early Bird · 25,00 €';
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Shotgun-shaped event</title></head>
<body style="font-family:sans-serif;padding:40px">
<h1>Festival 2026</h1>
<section aria-label="Tickets">
  <button class="cta" style="display:block;margin-bottom:16px;padding:14px 20px">TICKETS NOW AT €25.00</button>
  <div data-testid="ticket-tier" role="button" tabindex="0" style="width:320px;padding:24px;border:1px solid #ccc"><span style="font-weight:600">${label}</span></div>
  <div data-testid="ticket-tier" role="button" tabindex="0" style="width:320px;padding:24px;border:1px solid #ccc"><span style="font-weight:600">Standard · 35,00 €</span></div>
  <label>Access code <input name="accessCode" placeholder="Access code" /></label>
</section>`;

const server = createServer((req, res) => {
  const icon = req.url?.startsWith('/favicon.ico') === true;
  res.setHeader('content-type', icon ? 'image/x-icon' : 'text/html; charset=utf-8');
  res.end(icon ? '' : html);
});
server.listen(9777, '127.0.0.1', () => console.log('capture page on 9777'));
setTimeout(() => process.exit(0), 30000);
