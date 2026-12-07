import type { Durable, Fence } from '../model/domain.ts';
import type { AttemptId, Iso, Ms } from '../model/primitives.ts';

export type EventBody =
  | { readonly t: 'phase'; readonly to: Durable }
  | { readonly t: 'fence'; readonly fence: Fence }
  | { readonly t: 'observation'; readonly note: string };

export interface AttemptEvent {
  readonly seq: number;
  readonly attemptId: AttemptId;
  readonly at: Iso;
  readonly monotonicMs: Ms;
  readonly body: EventBody;
}
