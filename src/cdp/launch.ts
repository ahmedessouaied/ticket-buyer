import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export interface LaunchOptions {
  chromePath: string;
  profileDir: string;
  port: number;
  eventUrl: string;
  userDataRoot?: string;
}

export function chromeArgs(o: LaunchOptions): string[] {
  if (o.port === 0) throw new Error('remote debugging port must be nonzero (port 0 reads as automation)');
  return [
    `--remote-debugging-port=${o.port}`,
    `--user-data-dir=${o.profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--window-size=1280,900',
    o.eventUrl,
  ];
}

function candidates(platform: string, env: Record<string, string | undefined>): string[] {
  if (platform === 'win32') {
    const roots: string[] = [];
    if (env.PROGRAMFILES) roots.push(env.PROGRAMFILES);
    if (env['PROGRAMFILES(X86)']) roots.push(env['PROGRAMFILES(X86)']);
    if (env.LOCALAPPDATA) roots.push(env.LOCALAPPDATA);
    return roots.map((r) => join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      env.HOME ? join(env.HOME, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome') : '',
    ].filter((p) => p !== '');
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ];
}

export function findChrome(platform: string, env: Record<string, string | undefined>): string | null {
  if (env.CHROME_PATH && existsSync(env.CHROME_PATH)) return env.CHROME_PATH;
  for (const p of candidates(platform, env)) {
    if (existsSync(p)) return p;
  }
  return null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function versionReady(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`);
    return res.ok;
  } catch {
    return false;
  }
}

export async function launchChrome(o: LaunchOptions): Promise<{ pid: number; kill(): void }> {
  const child = spawn(o.chromePath, chromeArgs(o), { detached: true, stdio: 'ignore', shell: false });
  child.unref();
  const pid = child.pid;
  if (pid === undefined) throw new Error(`failed to spawn ${o.chromePath}`);

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await versionReady(o.port)) {
      return {
        pid,
        kill() {
          if (process.platform === 'win32') {
            spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
            return;
          }
          try {
            process.kill(-pid);
          } catch {
            try {
              process.kill(pid);
            } catch {
              // already gone
            }
          }
        },
      };
    }
    await sleep(100);
  }
  throw new Error(`Chrome did not answer on port ${o.port} within 20s (pid ${pid})`);
}
