import WebSocket from 'ws';
import type { RawData } from 'ws';

type EventHandler = (params: any, sessionId?: string) => void;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

const TIMEOUT_MS = 30_000;

export class Cdp {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly handlers = new Map<string, Set<EventHandler>>();
  private closed = false;

  constructor(url: string) {
    this.ws = new WebSocket(url, { perMessageDeflate: false });
    this.ws.on('message', (data: RawData) => this.dispatch(data.toString()));
    this.ws.on('close', () => this.failAll());
    this.ws.on('error', () => this.failAll());
  }

  static async attach(port: number): Promise<Cdp> {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`);
    if (!res.ok) throw new Error(`/json/version returned ${res.status}`);
    const info = (await res.json()) as { webSocketDebuggerUrl?: string };
    const url = info.webSocketDebuggerUrl;
    if (!url) throw new Error('/json/version had no webSocketDebuggerUrl');

    const cdp = new Cdp(url);
    await new Promise<void>((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onErr = (e: Error) => {
        cleanup();
        reject(e);
      };
      const cleanup = () => {
        cdp.ws.off('open', onOpen);
        cdp.ws.off('error', onErr);
      };
      cdp.ws.on('open', onOpen);
      cdp.ws.on('error', onErr);
    });
    return cdp;
  }

  send<T = unknown>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    if (this.closed) return Promise.reject(new Error('cdp socket closed'));
    const id = this.nextId++;
    const msg: Record<string, unknown> = { id, method, params };
    if (sessionId !== undefined) msg.sessionId = sessionId;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout ${method}`));
      }, TIMEOUT_MS);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.ws.send(JSON.stringify(msg), (err) => {
        if (!err) return;
        const p = this.pending.get(id);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(id);
        reject(err);
      });
    });
  }

  on(method: string, handler: EventHandler): void {
    let set = this.handlers.get(method);
    if (!set) {
      set = new Set();
      this.handlers.set(method, set);
    }
    set.add(handler);
  }

  off(method: string, handler: EventHandler): void {
    this.handlers.get(method)?.delete(handler);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll();
    this.ws.close();
  }

  private dispatch(text: string): void {
    let msg: { id?: number; method?: string; params?: unknown; sessionId?: string; result?: unknown; error?: { message?: string } };
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }

    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message ?? 'cdp error'));
      else p.resolve(msg.result);
      return;
    }

    if (typeof msg.method === 'string') {
      const set = this.handlers.get(msg.method);
      if (!set) return;
      for (const h of set) {
        try {
          h(msg.params, msg.sessionId);
        } catch {
          // a subscriber throwing must not break the socket
        }
      }
    }
  }

  private failAll(): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('cdp socket closed'));
    }
    this.pending.clear();
  }
}
