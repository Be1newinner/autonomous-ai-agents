import type { ServerFrame } from '@crew/shared/types';

type Listener = (frame: ServerFrame) => void;

/** In-process pub/sub between the Hub's services and WebSocket clients. */
export class Bus {
  private listeners = new Map<string, Set<Listener>>();

  subscribe(channel: string, fn: Listener): () => void {
    let set = this.listeners.get(channel);
    if (!set) this.listeners.set(channel, (set = new Set()));
    set.add(fn);
    return () => {
      set!.delete(fn);
      if (set!.size === 0) this.listeners.delete(channel);
    };
  }

  publish(channel: string, frame: ServerFrame) {
    for (const fn of this.listeners.get(channel) ?? []) {
      try {
        fn(frame);
      } catch (err) {
        console.error('[bus] listener failed', err);
      }
    }
  }
}
