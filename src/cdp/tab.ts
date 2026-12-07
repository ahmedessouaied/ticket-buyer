import type { Cdp } from './connection.ts';

type Listener = (...args: unknown[]) => void;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Tab {
  private readonly cdp: Cdp;
  readonly targetId: string;
  readonly sessionId: string;
  private bindingName: string | null = null;
  private levelOnBinding: Listener | null = null;

  private constructor(cdp: Cdp, targetId: string, sessionId: string) {
    this.cdp = cdp;
    this.targetId = targetId;
    this.sessionId = sessionId;
  }

  static async open(cdp: Cdp, url: string): Promise<Tab> {
    const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url });
    return Tab.attach(cdp, targetId);
  }

  static async attachExisting(cdp: Cdp, match: (url: string) => boolean): Promise<Tab> {
    const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>('Target.getTargets');
    const hit = targetInfos.find((t) => t.type === 'page' && match(t.url));
    if (hit === undefined) throw new Error('no open tab matches; open the event page in the profile first');
    return Tab.attach(cdp, hit.targetId);
  }

  private static async attach(cdp: Cdp, targetId: string): Promise<Tab> {
    const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    const tab = new Tab(cdp, targetId, sessionId);
    await tab.send('Page.enable');
    await tab.send('Network.enable');
    await tab.send('Runtime.enable');
    return tab;
  }

  private send<T = unknown>(method: string, params: object = {}): Promise<T> {
    return this.cdp.send<T>(method, params, this.sessionId);
  }

  async nav(url: string): Promise<void> {
    await this.send('Page.navigate', { url });
    await this.settle();
  }

  private async settle(): Promise<void> {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      try {
        if ((await this.evalInPage<string>('document.readyState', false)) === 'complete') return;
      } catch {
        // the old document is gone mid-navigation, retry against the new one
      }
      await sleep(50);
    }
    throw new Error('page did not reach readyState complete within 30s');
  }

  async evalInPage<T>(expr: string, awaitPromise = true): Promise<T> {
    const res = await this.send<{
      result: { value?: T };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise });
    if (res.exceptionDetails) {
      const d = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'evaluation failed';
      throw new Error(d);
    }
    return res.result.value as T;
  }

  async addBinding(name: string): Promise<void> {
    await this.send('Runtime.addBinding', { name });
    this.bindingName = name;
  }

  onBinding(handler: (payload: string) => void): void {
    const name = this.bindingName;
    if (name === null) throw new Error('addBinding must run before onBinding');
    const listener: Listener = (params, sid) => {
      if (sid !== this.sessionId) return;
      const p = params as { name?: string; payload?: string };
      if (p.name !== name) return;
      handler(p.payload ?? '');
    };
    if (this.levelOnBinding) this.cdp.off('Runtime.bindingCalled', this.levelOnBinding);
    this.levelOnBinding = listener;
    this.cdp.on('Runtime.bindingCalled', listener);
  }

  async injectOnNewDocument(source: string): Promise<string> {
    const { identifier } = await this.send<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', { source });
    return identifier;
  }

  async reload(): Promise<void> {
    await this.send('Page.reload');
    await this.settle();
  }

  async clickAt(x: number, y: number): Promise<void> {
    // moved, pressed, released as separate events, each awaited, so the renderer sees the same
    // ordering a real pointer produces. A synthetic in-page click was shown to be refused by some
    // controls under 2.2, and only a trusted sequence lands in cross-origin iframes.
    const base = { x, y, button: 'left' as const, clickCount: 1 };
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
  }

  async screenshot(): Promise<string> {
    const { data } = await this.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    return data;
  }

  requests(match: (url: string) => boolean): { start(): void; stop: () => number } {
    const cdp = this.cdp;
    const sessionId = this.sessionId;
    let count = 0;
    let listening = false;
    const handler: Listener = (params, sid) => {
      if (sid !== sessionId) return;
      const url = (params as { request?: { url?: string } }).request?.url;
      if (typeof url === 'string' && match(url)) count++;
    };
    return {
      start() {
        if (listening) return;
        listening = true;
        cdp.on('Network.requestWillBeSent', handler);
      },
      stop() {
        if (listening) {
          cdp.off('Network.requestWillBeSent', handler);
          listening = false;
        }
        return count;
      },
    };
  }

  async close(): Promise<void> {
    if (this.levelOnBinding) this.cdp.off('Runtime.bindingCalled', this.levelOnBinding);
    this.levelOnBinding = null;
    await Promise.race([this.cdp.send('Target.closeTarget', { targetId: this.targetId }), sleep(5_000)]);
  }
}
