export const BINDING = '__ticketBot';

export type InjectTarget =
  | { readonly k: 'label'; readonly label: string }
  | { readonly k: 'cheapest' };

export interface InjectConfig {
  readonly target: InjectTarget;
  readonly maxTotalMinor: number;
  readonly cardSelector?: string;
}

export function injectSource(cfg: InjectConfig): string {
  const cfgJson = JSON.stringify(cfg);
  return `(() => {
  if (window.top !== window) return;
  if (window.__ticketBotInstalled) return;
  if (typeof window[${JSON.stringify(BINDING)}] !== 'function') return;
  window.__ticketBotInstalled = true;
  const cfg = ${cfgJson};
  const send = (m) => { try { window[${JSON.stringify(BINDING)}](JSON.stringify(m)); } catch (e) {} };
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const priceRe = /(\\d+)[.,](\\d{2})\\s*€|€\\s*(\\d+)[.,](\\d{2})/;
  const readPrice = (text) => {
    const m = priceRe.exec(text);
    if (!m) return null;
    const whole = m[1] != null ? m[1] : m[3];
    const cents = m[2] != null ? m[2] : m[4];
    return Number(whole) * 100 + Number(cents);
  };
  const cardSelectors = cfg.cardSelector
    ? [cfg.cardSelector]
    : [
        '[data-testid*="ticket"]', '[data-testid*="tier"]', '[class*="ticket"]',
        '[class*="tier"]', 'button', 'a[role="button"]'
      ];
  const findCards = () => {
    const seen = new Set();
    const out = [];
    for (const sel of cardSelectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (seen.has(el)) continue;
        seen.add(el);
        const t = norm(el.innerText);
        if (t.length === 0 || t.length > 300) continue;
        out.push({ el, text: t });
      }
    }
    return out;
  };
  const isSoldOut = (text) => /sold out|ausverkauft|agotado|épuisé|esaurito/i.test(text);
  const offers = () => findCards().map(({ el, text }) => {
    const r = el.getBoundingClientRect();
    return { label: text, minor: readPrice(text), soldOut: isSoldOut(text), box: { x: r.x, y: r.y, w: r.width, h: r.height } };
  });
  const centre = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  };
  const pick = (cards) => {
    if (cfg.target.k === 'label') {
      const hit = cards.find((c) => c.text === cfg.target.label || c.text.startsWith(cfg.target.label + ' '));
      return hit ? { card: hit } : null;
    }
    const priced = cards
      .filter((c) => !isSoldOut(c.text))
      .map((c) => ({ card: c, minor: readPrice(c.text) }))
      .filter((x) => x.minor != null);
    if (priced.length === 0) return null;
    let best = priced[0];
    for (const p of priced) if (p.minor < best.minor) best = p;
    const tied = priced.filter((p) => p.minor === best.minor);
    if (tied.length > 1) return { ambiguous: true };
    return { card: best.card, minor: best.minor };
  };
  let clicked = false;
  const tryMatch = () => {
    if (clicked) return;
    const picked = pick(findCards());
    if (!picked) return;
    if (picked.ambiguous) {
      clicked = true;
      send({ t: 'refuse', why: 'ambiguous' });
      return;
    }
    const match = picked.card;
    clicked = true;
    const price = readPrice(match.text);
    if (price != null && price > cfg.maxTotalMinor) {
      send({ t: 'refuse', why: 'overBudget', seen: price });
      return;
    }
    const at = centre(match.el);
    const hit = document.elementFromPoint(at.x, at.y);
    const inside = hit && (hit === match.el || match.el.contains(hit));
    if (!inside) {
      send({ t: 'refuse', why: 'boxMoved', box: centre(match.el) });
      return;
    }
    const t0 = performance.now();
    match.el.click();
    const b = match.el.getBoundingClientRect();
    send({ t: 'clicked', path: 'inPage', label: match.text, box: { x: b.x, y: b.y, w: b.width, h: b.height }, minor: price, ms: performance.now() - t0 });
  };
  const observe = () => {
    const mo = new MutationObserver(() => tryMatch());
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    return mo;
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { send({ t: 'ready' }); tryMatch(); observe(); }, { once: true });
  } else {
    send({ t: 'ready' });
    tryMatch();
    observe();
  }
  send({ t: 'booted', webdriver: navigator.webdriver });
  window.__ticketBotOffers = offers;
})();`;
}
