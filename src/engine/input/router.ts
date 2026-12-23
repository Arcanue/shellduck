/**
 * The input router: the one place decoded events go after the decoder.
 *
 * - TermReplies go to the reply sink (`term/` and the presenter's fence acknowledgement), never to a
 *   game or widget.
 * - Focus, visibility and resize go to the system sink (pause reasons, viewport) and to the receiver,
 *   whose tracker releases every hold when focus leaves or the window hides.
 * - Clicks are synthesized from down/up pairs over the same hit target (or cell), with double and
 *   triple counts, and delivered right after the 'up'. A click on a registered hit target (a hint
 *   chip, a tab) goes to `onHit` first, which may consume it.
 * - Everything else goes to the current receiver (the running game, or the focused widget), with
 *   mouse coordinates rewritten relative to its viewport, through its ActionTracker.
 *
 * Switching receivers releases everything the old one held, so a key held across the switch can
 * never stay stuck down in the receiver that lost focus.
 */

import type {
  ActionId,
  ActionTracker,
  DecodedEvent,
  FocusInputEvent,
  HitRegistry,
  HitTarget,
  InputEvent,
  InputReceiver,
  InputRouter,
  MouseInputEvent,
  Rect,
  ResizeEvent,
  Size,
  TermReply,
  VisibilityEvent,
} from '../contracts/index.js';
import type { InputActionTracker } from './actions.js';
import { createClickSynthesizer } from './clicks.js';

/** System events: the host turns them into pause reasons and viewport changes. */
export type SystemEvent = FocusInputEvent | ResizeEvent | VisibilityEvent;

/** Router wiring. */
export interface InputRouterOptions {
  /** Where terminal replies go. Without it they are dropped. */
  readonly onReply?: (reply: TermReply) => void;
  /** Focus, visibility and resize, before the receiver sees them. */
  readonly onSystem?: (ev: SystemEvent) => void;
  /** This frame's clickable regions (root cells). */
  readonly hits?: HitRegistry;
  /** A click on a hit target. Return true to consume it (the receiver then never sees the click). */
  readonly onHit?: (target: HitTarget, click: MouseInputEvent) => boolean | void;
  /** Max time between presses for a multi-click (default MULTI_CLICK_MS). */
  readonly multiClickMs?: number;
  /** Cell size in pixels while 1016 is on, to rewrite pixel positions relative to the viewport. */
  readonly cellPx?: Size;
}

export type { InputReceiver, InputRouter } from '../contracts/index.js';

function hasTick(tracker: ActionTracker | InputActionTracker): tracker is InputActionTracker {
  return typeof (tracker as Partial<InputActionTracker>).tick === 'function';
}

/** Creates a router. */
export function createInputRouter(options: InputRouterOptions = {}): InputRouter {
  let receiver: InputReceiver | undefined;
  let cellPx: Size | undefined = options.cellPx;
  const clicks = createClickSynthesizer({
    ...(options.multiClickMs !== undefined ? { multiClickMs: options.multiClickMs } : {}),
    ...(options.hits ? { targetAt: (x: number, y: number) => options.hits!.hitTest(x, y) } : {}),
  });

  const deliver = (ev: InputEvent): void => {
    if (!receiver) return;
    const actions = receiver.tracker?.feed(ev) ?? [];
    receiver.onInput?.(ev, actions);
  };

  const relative = (ev: MouseInputEvent, viewport: Rect): MouseInputEvent => {
    const out: { -readonly [K in keyof MouseInputEvent]: MouseInputEvent[K] } = { ...ev, x: ev.x - viewport.x, y: ev.y - viewport.y };
    if (cellPx && ev.px !== undefined) out.px = ev.px - viewport.x * cellPx.width;
    if (cellPx && ev.py !== undefined) out.py = ev.py - viewport.y * cellPx.height;
    return out;
  };

  const routeMouse = (ev: MouseInputEvent): void => {
    const click = clicks.feed(ev);
    if (receiver) deliver(relative(ev, receiver.viewport));
    if (!click) return;
    const target = options.hits?.hitTest(click.x, click.y);
    if (target && options.onHit?.(target, click) === true) return;
    if (receiver) deliver(relative(click, receiver.viewport));
  };

  return {
    get receiver(): InputReceiver | undefined {
      return receiver;
    },

    dispatch(events: readonly DecodedEvent[]): void {
      for (const ev of events) {
        switch (ev.type) {
          case 'reply':
            options.onReply?.(ev);
            break;
          case 'focus':
          case 'visibility':
          case 'resize':
            if ((ev.type === 'focus' && !ev.focused) || (ev.type === 'visibility' && !ev.visible)) clicks.cancel();
            options.onSystem?.(ev);
            deliver(ev);
            break;
          case 'mouse':
            routeMouse(ev);
            break;
          default:
            deliver(ev);
        }
      }
    },

    setReceiver(next: InputReceiver | undefined, now: number): void {
      if (receiver && receiver !== next) receiver.tracker?.releaseAll(now);
      clicks.cancel();
      receiver = next;
    },

    tick(now: number): readonly ActionId[] {
      const tracker = receiver?.tracker;
      return tracker && hasTick(tracker) ? tracker.tick(now) : [];
    },

    setCellPx(next: Size | undefined): void {
      cellPx = next;
    },
  };
}
