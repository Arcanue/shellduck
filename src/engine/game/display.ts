/**
 * The seams between the game host and the rest of the engine. The host never touches the terminal:
 * it draws into a view of whatever surface the embedder hands it, asks the embedder to present, and
 * listens to an event source. `sudocade play` wires these to a TerminalSession, a RootSurface and a
 * CellPresenter; the hub (Phase 1) composes its chrome and the sessions sidebar around the same
 * session; tests use fakes.
 */

import type { CursorRequest, DecodedEvent, FenceAck, FrameStats, Presenter, Rect, RootSurface, Surface } from '../contracts/index.js';

/** Where a session or demo draws and how its frames reach the terminal. */
export interface GameDisplay {
  /**
   * The surface the viewport rect is relative to, read on every frame because the root is
   * reallocated on resize (old views go stale). Usually the root surface itself.
   */
  surface(): Surface;
  /**
   * The picture of a `meta.scenic` game stands in `rect`, and nothing is drawn over it yet (the
   * pause menu): the host fits its colours to the terminal here.
   */
  drawn?(rect: Rect): void;
  /**
   * Called after the session drew its view: compose anything else (hub chrome, sidebar) and present.
   * Returns the presenter's stats for the quality ladder, or undefined when this call did not present
   * (the hub may coalesce a preview into its own frame).
   */
  present(): FrameStats | undefined;
  /** True while the presenter has a fence out; the session then skips the frame (LoopHooks.ready). */
  readonly backpressure: boolean;
}

/**
 * A source of decoded events. `TerminalSession` satisfies it directly; the hub's router supplies one
 * per receiver. Term replies are ignored by sessions (fence acks go through `GameSession.fenceAck`).
 * Mouse coordinates are root (screen) cells: the session converts them to its own view.
 */
export interface InputSource {
  onEvent(listener: (event: DecodedEvent) => void): () => void;
}

/** Options for `presenterDisplay`. */
export interface PresenterDisplayOptions {
  /** Draws whatever else belongs in the frame (chrome, sidebar) right before presenting. */
  readonly compose?: (root: RootSurface) => void;
  /** Cursor state for every frame (default: hidden, as games want). */
  readonly cursor?: CursorRequest | null;
}

/** A GameDisplay over a real root surface and presenter (`sudocade play`, the hub). */
export function presenterDisplay(root: RootSurface, presenter: Presenter, options: PresenterDisplayOptions = {}): GameDisplay {
  const cursor = options.cursor === undefined ? null : options.cursor;
  return {
    surface: () => root,
    present() {
      options.compose?.(root);
      return presenter.present(root, { cursor });
    },
    get backpressure() {
      return presenter.backpressure;
    },
  };
}

/** Something that wants to hear about fence acks (a GameSession). */
export interface FenceAckListener {
  fenceAck(ack: FenceAck): void;
}

/**
 * Routes `CSI 0 n` fence replies from `source` to `presenter.acknowledge()` and every matched ack to
 * `listener`, so pacing follows the terminal (present.ts). Returns the unsubscribe function. Only the
 * owner of the presenter should do this, once: a second subscriber would acknowledge twice.
 */
export function connectFenceAcks(source: InputSource, presenter: Pick<Presenter, 'acknowledge'>, listener: FenceAckListener, now: () => number): () => void {
  return source.onEvent((event) => {
    if (event.type !== 'reply' || event.kind !== 'dsr' || event.status !== 0) return;
    const ack = presenter.acknowledge(now());
    if (ack !== undefined) listener.fenceAck(ack);
  });
}
