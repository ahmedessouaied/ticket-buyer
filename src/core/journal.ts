import { open, type FileHandle } from 'node:fs/promises';
import type { AttemptEvent, EventBody } from './journal-types.ts';
import type { AttemptId, Iso, Ms } from '../model/primitives.ts';
import type { Durable } from '../model/domain.ts';
import { project } from './project.ts';

export interface AppendInput {
  readonly at: Iso;
  readonly monotonicMs: Ms;
  readonly body: EventBody;
}

export class Journal {
  private handle: FileHandle | null = null;
  private seq = 0;
  private readonly attempt: AttemptId;

  constructor(attempt: AttemptId) {
    this.attempt = attempt;
  }

  static async openExisting(path: string, attempt: AttemptId): Promise<Journal> {
    const j = new Journal(attempt);
    j.handle = await open(path, 'a');
    return j;
  }

  async append(input: AppendInput): Promise<AttemptEvent> {
    if (this.handle === null) throw new Error('journal not open');
    this.seq += 1;
    const event: AttemptEvent = {
      seq: this.seq,
      attemptId: this.attempt,
      at: input.at,
      monotonicMs: input.monotonicMs,
      body: input.body,
    };
    await this.handle.write(JSON.stringify(event) + '\n');
    await this.handle.datasync();
    return event;
  }

  async close(): Promise<void> {
    await this.handle?.close();
    this.handle = null;
  }
}

export function replay(text: string): Durable | null {
  const events: AttemptEvent[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    events.push(JSON.parse(line) as AttemptEvent);
  }
  return project(events);
}
