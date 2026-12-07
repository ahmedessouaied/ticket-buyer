import type { Offer, TargetMatch, TicketTarget } from '../model/domain.ts';
import { type Eur, minor } from '../model/primitives.ts';

export function matchTarget(
  target: TicketTarget,
  offers: readonly Offer[],
  maxTotal: Eur,
): TargetMatch {
  switch (target.k) {
    case 'label':
      return matchByLabel(target.label, offers, maxTotal);
    case 'cheapest':
      return matchCheapest(offers, maxTotal);
  }
}

function matchByLabel(label: string, offers: readonly Offer[], maxTotal: Eur): TargetMatch {
  const labeled = offers.filter((o) => o.label === label);
  if (labeled.length === 0) return { k: 'noMatch', seen: offers };
  if (labeled.length > 1) return { k: 'ambiguous', candidates: labeled };
  const offer = labeled[0] as Offer;
  if (minor(offer.unitPrice) > minor(maxTotal)) return { k: 'noMatch', seen: offers };
  return { k: 'exact', offer };
}

function matchCheapest(offers: readonly Offer[], maxTotal: Eur): TargetMatch {
  const buyable = offers.filter((o) => !o.soldOut);
  if (buyable.length === 0) return { k: 'noMatch', seen: offers };
  let cheapest: Offer | null = null;
  for (const o of buyable) {
    if (cheapest === null || minor(o.unitPrice) < minor(cheapest.unitPrice)) cheapest = o;
  }
  if (cheapest === null) return { k: 'noMatch', seen: offers };
  if (minor(cheapest.unitPrice) > minor(maxTotal)) return { k: 'noMatch', seen: offers };
  const tied = buyable.filter((o) => minor(o.unitPrice) === minor(cheapest.unitPrice));
  if (tied.length > 1) return { k: 'ambiguous', candidates: tied };
  return { k: 'exact', offer: cheapest };
}
