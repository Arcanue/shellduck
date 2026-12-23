/**
 * The in-process command/notice bus (app.ts `HubBus`): small enough to be part of the contract, so
 * the shell, the host and their tests share one implementation.
 *
 * A handler that throws does not stop the others; its error goes to `onError` (the host logs it).
 * A command or notice sent while handlers run is queued and delivered after them, in order, so
 * reentrancy never reorders events.
 */

import type { HubBus, HubCommand, HubNotice } from './app.js';

/** Options of `createHubBus`. */
export interface HubBusOptions {
  onError?(error: unknown, what: HubCommand | HubNotice): void;
}

/** A new bus. */
export function createHubBus(options: HubBusOptions = {}): HubBus {
  const commandHandlers = new Set<(cmd: HubCommand) => void>();
  const noticeListeners = new Set<(notice: HubNotice) => void>();
  const queue: Array<() => void> = [];
  let draining = false;

  const drain = (): void => {
    if (draining) return;
    draining = true;
    try {
      for (let job = queue.shift(); job !== undefined; job = queue.shift()) job();
    } finally {
      draining = false;
    }
  };

  const deliver = <T extends HubCommand | HubNotice>(handlers: ReadonlySet<(x: T) => void>, item: T): void => {
    for (const h of [...handlers]) {
      try {
        h(item);
      } catch (error) {
        options.onError?.(error, item);
      }
    }
  };

  return {
    command(cmd) {
      queue.push(() => deliver(commandHandlers, cmd));
      drain();
    },
    onCommand(handler) {
      commandHandlers.add(handler);
      return () => commandHandlers.delete(handler);
    },
    notify(notice) {
      queue.push(() => deliver(noticeListeners, notice));
      drain();
    },
    onNotice(listener) {
      noticeListeners.add(listener);
      return () => noticeListeners.delete(listener);
    },
  };
}
