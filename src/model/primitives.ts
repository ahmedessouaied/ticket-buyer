declare const eurBrand: unique symbol;
declare const isoBrand: unique symbol;
declare const msBrand: unique symbol;
declare const attemptBrand: unique symbol;
declare const eventBrand: unique symbol;
declare const orderBrand: unique symbol;
declare const ticketBrand: unique symbol;
declare const fenceBrand: unique symbol;

export type Eur = { readonly [eurBrand]: true; readonly minor: number };

export function eur(minor: number): Eur {
  if (!Number.isSafeInteger(minor) || minor < 0) {
    throw new Error(`bad amount: ${String(minor)}`);
  }
  return { minor } as Eur;
}

export function minor(a: Eur): number {
  return a.minor;
}

export type Iso = string & { readonly [isoBrand]: true };
export type Ms = number & { readonly [msBrand]: true };

export function iso(raw: string | Date): Iso {
  const d = raw instanceof Date ? raw : new Date(raw);
  if (Number.isNaN(d.getTime())) throw new Error(`bad iso: ${String(raw)}`);
  return d.toISOString() as Iso;
}

export function ms(n: number): Ms {
  if (!Number.isFinite(n)) throw new Error('bad ms');
  return n as Ms;
}

export function nowIso(): Iso {
  return new Date().toISOString() as Iso;
}

export type AttemptId = string & { readonly [attemptBrand]: true };
export type EventId = string & { readonly [eventBrand]: true };
export type OrderId = string & { readonly [orderBrand]: true };
export type TicketId = string & { readonly [ticketBrand]: true };
export type FenceId = string & { readonly [fenceBrand]: true };

export function attemptId(raw: string): AttemptId {
  return raw as AttemptId;
}
export function eventId(raw: string): EventId {
  return raw as EventId;
}
export function orderId(raw: string): OrderId {
  return raw as OrderId;
}
export function ticketId(raw: string): TicketId {
  return raw as TicketId;
}
export function fenceId(raw: string): FenceId {
  return raw as FenceId;
}
