/**
 * `createUiRoot`: one React tree painting into a Surface (hub.md §9). Ties the reconciler, layout,
 * focus, pointer routing and the painter together, and keeps the frame contract: React renders only
 * when state changes, a paint redraws only the damaged region, slot interiors belong to their owners.
 */

import type { ReactNode } from 'react';

import type { ActionId, ColorDepth, CursorRequest, GlyphMeasure, GlyphTier, HintChip, InputEvent, Keymap, MouseInputEvent, Rect, Size, Surface, ThemeTokens } from '../../engine/contracts/index.js';
import { compileChain, resolveMouse, type CompiledChain } from '../../engine/input/index.js';
import type { CanvasProps, InputProps, ScreenTransition, ScrollProps, UiDispatchResult, UiPaintResult, UiRoot, UiRootOptions } from '../../hub/contracts/index.js';
import { Store, withEnv, type UiEnv } from './context.js';
import { Damage, RectList } from './damage.js';
import { FocusManager } from './focus.js';
import { hitAt } from './hit.js';
import { inputView } from './input-edit.js';
import { buildChain, chainHints, focusPath, textFieldConsumes } from './keychain.js';
import { NOT_HANDLED, deliverAction, dispatchKey, dispatchPaste, type DispatchHost } from './dispatch.js';
import { childClipOf, createCollections, runLayout } from './layout.js';
import { UiNode, paintPropsChanged, propsOf, samePropValue, type AnyProps, type Edges } from './node.js';
import { OverlayCache, overlaysReachSlots, recordOverlayCells, slotsTouched } from './overlay-cache.js';
import { paintPlaceholder, paintTree, type PaintEnv } from './paint.js';
import { PointerRouter } from './pointer.js';
import { ConcurrentRoot, discrete, reconciler, type HostRoot } from './reconciler.js';
import { measureLines, textCacheOf, type WrapMode } from './text.js';
import { applyTransition, startTransition, type RunningTransition } from './transition.js';
import { MeasureMode } from './yoga.js';

/** `UiPaintResult` plus what slot owners must repaint. */
export interface SudocadePaintResult extends UiPaintResult {
  /**
   * Slots whose interior this paint drew over or uncovered (a placeholder, an overlay or scrim that
   * moved or closed): their owners should repaint them in full before presenting.
   */
  readonly damagedSlots: ReadonlySet<string>;
  /** While `animating`: ms until the next frame that can differ (the host may sleep that long). */
  readonly nextFrameMs?: number;
}

/** The UiRoot this package returns, with a few additions over the hub contract. */
export interface SudocadeUiRoot extends UiRoot {
  paint(target: Surface): SudocadePaintResult;
  /** Commits pending React work and runs layout and focus without painting. */
  flush(): void;
  /** Fires an action through the focused element's keymap chain, as if its key were pressed. */
  fire(action: ActionId): UiDispatchResult;
  /**
   * The hint chips for the focused element's keymap chain right now (the same list `useHints`
   * gives components): actions shadowed by an inner binding or by a focused text field are left out.
   */
  hints(): readonly HintChip[];
  /** The root of the node tree (tests and tools). */
  readonly container: UiNode;
  /** A screen is rippling into the next one (`UiEnv.transition`). */
  readonly transitioning: boolean;
  /**
   * Runs `present` with the frame as the player should see it: while a ripple runs, `target` shows
   * the old screen where the wave has not been, and only for the length of the call.
   */
  presentThrough<T>(target: Surface, present: () => T): T;
}

const NO_SLOTS: ReadonlySet<string> = new Set();

/** Creates a UI root (the factory the hub contract names `CreateUiRoot`). */
export function createUiRoot(options: UiRootOptions): SudocadeUiRoot {
  return new Root(options);
}

interface SlotMemo {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  placeholder: unknown;
}

class Root implements SudocadeUiRoot, HostRoot {
  readonly container = new UiNode('root', '#root', {});
  readonly #damage = new Damage();
  readonly #focus: FocusManager;
  readonly #pointer: PointerRouter;
  readonly #dispatchHost: DispatchHost;
  readonly #col = createCollections();
  readonly #overlays = new OverlayCache();
  readonly #overSlots = new RectList();
  readonly #env: UiEnv;
  readonly #options: UiRootOptions;
  readonly #fiber: ReturnType<typeof reconciler.createContainer>;
  readonly #measure: GlyphMeasure;
  readonly #errors: unknown[] = [];
  readonly #slotMemo = new Map<UiNode, SlotMemo>();
  readonly #animations = new Map<number, number>();
  readonly #region: Edges = { x0: 0, y0: 0, x1: 0, y1: 0 };
  #size: Size;
  #tokens: ThemeTokens;
  #tier: GlyphTier;
  #reduced: boolean;
  #needsLayout = true;
  #commits = 0;
  #painting = false;
  #unmounted = false;
  #target: Surface | undefined;
  #targetW = -1;
  #targetH = -1;
  #targetGen = -1;
  #slotMap: ReadonlyMap<string, Rect> = new Map();
  #touchedSlots: ReadonlySet<string> = NO_SLOTS;
  #cursor: CursorRequest | null = null;
  #idle: SudocadePaintResult | undefined;
  #nextAnimation = 1;
  #transition: RunningTransition | undefined;
  #chainKey: readonly (Keymap | undefined)[] = [];
  #chain: Keymap[] = [];
  #compiled: CompiledChain = compileChain([]);
  #hintsFocus: UiNode | null | undefined = undefined;
  #hintsCommit = -1;
  #hintsTier: GlyphTier | -1 = -1;
  #followed: UiNode | null = null;
  #followedTop = 0;
  readonly #inputListeners = new Set<(event: InputEvent) => void>();

  constructor(options: UiRootOptions) {
    this.#options = options;
    this.#size = options.size;
    this.#tokens = options.theme;
    this.#tier = options.glyphTier;
    this.#reduced = options.reducedMotion === true;
    this.#measure = options.measure;
    this.#focus = new FocusManager(this.#damage);
    this.#env = {
      theme: new Store(options.theme),
      tier: new Store(options.glyphTier),
      colors: new Store(options.colorDepth ?? 'truecolor'),
      size: new Store(options.size),
      reducedMotion: new Store(this.#reduced),
      focusedId: new Store<string | undefined>(undefined),
      hints: new Store<readonly HintChip[]>([]),
      frameTime: new Store(options.now()),
      animate: (interval) => {
        const id = this.#nextAnimation++;
        this.#animations.set(id, interval);
        this.#requestPaint();
        return () => void this.#animations.delete(id);
      },
      transition: (spec) => this.#startTransition(spec),
      focusRect: () => {
        const f = this.#focus.focused;
        return f === null || f === undefined || !f.visible ? undefined : { x: f.x, y: f.y, width: f.width, height: f.height };
      },
      focus: (id) => this.focus(id),
      fire: (action) => deliverAction(this.#dispatchHost, action, undefined, this.#focusPath(), false),
      now: () => options.now(),
      portal: this,
      measure: options.measure,
      onInput: (listener) => {
        this.#inputListeners.add(listener);
        return () => void this.#inputListeners.delete(listener);
      },
    };
    this.#dispatchHost = {
      focus: this.#focus,
      measure: this.#measure,
      damage: this.#damage,
      focusPath: () => this.#focusPath(),
      compiledFor: (path) => this.#compiledFor(path),
      onUnhandledAction: (action) => this.#options.onUnhandledAction?.(action),
    };
    this.#pointer = new PointerRouter({
      damage: this.#damage,
      hitAt: (x, y) => hitAt(this.container, this.#col.overlayRoots, this.#focus.activeScope(), x, y),
      focusNode: (node) => {
        if (this.#focus.canFocus(node)) this.#focus.set(node);
      },
      fireAction: (action, ev) => deliverAction(this.#dispatchHost, action, ev, this.#focusPath(), false),
      resolveMouse: (ev) => resolveMouse(this.#compiledFor(this.#focusPath()), ev).map((f) => f.action),
    });
    this.#fiber = reconciler.createContainer(
      this,
      ConcurrentRoot,
      null,
      false,
      null,
      'sudocade',
      (error) => void this.#errors.push(error),
      () => undefined,
      () => undefined,
      () => undefined,
      null,
    );
  }

  // ─── HostRoot (called by the reconciler) ───────────────────────────────────────────────────────

  created(): void {}

  updated(node: UiNode, prev: AnyProps, repaint = false): void {
    node.applyProps(prev);
    this.#needsLayout = true;
    const p = node.props;
    if (node.kind === 'text' && p.wrap !== prev.wrap) node.yoga?.markDirty();
    if (node.kind === 'input' && (p.value !== prev.value || p.placeholder !== prev.placeholder)) node.yoga?.markDirty();
    // A re-render gives every element new props; only a prop that paints differently is damage
    // (a move or a resize is the layout pass's to report).
    if (!repaint && !paintPropsChanged(prev, p)) return;
    if (node.kind === 'span') {
      const owner = node.textOwner();
      if (owner !== undefined) this.#damage.addEdges(owner.bounds);
      return;
    }
    this.#damage.addEdges(node.bounds);
  }

  textChanged(owner: UiNode): void {
    owner.textVersion++;
    if (owner.yoga !== undefined && !owner.detached) owner.yoga.markDirty();
    this.#damage.addEdges(owner.bounds);
    this.#needsLayout = true;
  }

  removing(node: UiNode): void {
    const owner = node.kind === 'span' || node.kind === 'raw' ? node.textOwner() : node;
    if (owner !== undefined && owner.laidOut) this.#damage.addEdges(owner.bounds);
    this.#needsLayout = true;
  }

  attached(node: UiNode): void {
    this.#needsLayout = true;
    // A node that was laid out before is being moved among its siblings: it may keep its rect and
    // still paint in a new order (overlapping absolute boxes), so its area repaints.
    if (node.laidOut) this.#damage.addEdges(node.bounds);
  }

  mounted(node: UiNode): void {
    if (node.props.autoFocus === true) this.#focus.requestAutoFocus(node);
  }

  committed(): void {
    this.#commits++;
    this.#needsLayout = true;
    this.#requestPaint();
  }

  measure(node: UiNode, width: number, mode: MeasureMode): { width: number; height: number } {
    if (node.kind === 'input') {
      const p = propsOf<InputProps>(node);
      const natural = this.#measure.width(p.value !== '' ? p.value : (p.placeholder ?? '')) + 1;
      return { width: mode === MeasureMode.Undefined ? natural : Math.max(0, Math.floor(width)), height: 1 };
    }
    const cache = textCacheOf(node, this.#measure, this.#tier);
    const wrap: WrapMode = node.kind === 'loose' ? 'wrap' : ((node.props.wrap as WrapMode | undefined) ?? 'wrap');
    const max = mode === MeasureMode.Undefined || !Number.isFinite(width) ? undefined : Math.max(0, Math.floor(width));
    const r = measureLines(cache, max, wrap);
    return { width: mode === MeasureMode.Exactly && max !== undefined ? max : r.width, height: r.height };
  }

  // ─── UiRoot ────────────────────────────────────────────────────────────────────────────────────

  render(element: unknown): void {
    this.#alive();
    reconciler.updateContainerSync(withEnv(this.#env, element as ReactNode), this.#fiber, null, null);
    this.#flushReact();
    this.#throwErrors();
  }

  flush(): void {
    this.#alive();
    this.#flushReact();
    this.#settle();
    this.#throwErrors();
  }

  paint(target: Surface): SudocadePaintResult {
    this.#alive();
    this.#painting = true;
    try {
      return this.#paint(target);
    } finally {
      this.#painting = false;
      this.#throwErrors();
    }
  }

  paintOverlays(target: Surface): void {
    if (this.#unmounted || !this.overlaysOverSlots()) return;
    if (this.#overlays.restore(target, this.#tokens.surface.scrim)) return;
    // No cache for this target: repaint the overlay layer over each slot the slow way.
    for (const slot of this.#col.slots) paintTree(this.container, this.#col.overlayRoots, this.#paintEnv(target, slot.clip), true);
  }

  /** A screen is rippling into the next one. */
  get transitioning(): boolean {
    return this.#transition !== undefined;
  }

  /**
   * Presents through the ripple: while one runs, `target` holds the old screen where the wave has not
   * been during `present`, and the new screen again afterwards (slot owners repaint only parts of
   * their slots, so the old cells must never stay). Without one it just calls `present`.
   */
  presentThrough<T>(target: Surface, present: () => T): T {
    const tr = this.#transition;
    if (tr === undefined) return present();
    const undo = applyTransition(target, tr, this.#options.now(), this.#tokens.accent.secondary);
    try {
      return present();
    } finally {
      undo();
    }
  }

  overlaysOverSlots(): boolean {
    if (this.#overlays.valid) return this.#overlays.active;
    return overlaysReachSlots(this.#col.overlayRoots, this.#col.slots, this.#col.scrims);
  }

  dispatch(event: InputEvent): UiDispatchResult {
    if (this.#unmounted) return NOT_HANDLED;
    if (event.type === 'key' || event.type === 'mouse' || event.type === 'paste') for (const l of [...this.#inputListeners]) l(event);
    this.#flushReact();
    this.#settle();
    let result: UiDispatchResult = NOT_HANDLED;
    discrete(() => {
      switch (event.type) {
        case 'key':
          result = dispatchKey(this.#dispatchHost, event);
          break;
        case 'mouse':
          result = this.#mouse(event);
          break;
        case 'paste':
          result = dispatchPaste(this.#dispatchHost, event);
          break;
        case 'focus':
          if (!event.focused) this.#pointer.reset();
          break;
        case 'resize':
          this.resize({ width: event.cols, height: event.rows });
          result = { handled: true, actions: [] };
          break;
        default:
          break;
      }
    });
    this.#flushReact();
    this.#settle();
    if (this.dirty) this.#requestPaint();
    this.#throwErrors();
    return result;
  }

  fire(action: ActionId): UiDispatchResult {
    if (this.#unmounted) return NOT_HANDLED;
    this.#flushReact();
    this.#settle();
    const handled = discrete(() => deliverAction(this.#dispatchHost, action, undefined, this.#focusPath(), false));
    this.#flushReact();
    this.#settle();
    if (this.dirty) this.#requestPaint();
    this.#throwErrors();
    return { handled, actions: [action] };
  }

  resize(size: Size): void {
    if (size.width === this.#size.width && size.height === this.#size.height) return;
    this.#size = { width: size.width, height: size.height };
    this.#transition = undefined;
    this.#env.size.set(this.#size);
    this.#needsLayout = true;
    this.#damage.all();
    this.#overlays.invalidate();
    this.#requestPaint();
  }

  setTheme(theme: ThemeTokens): void {
    if (theme === this.#tokens) return;
    this.#tokens = theme;
    this.#env.theme.set(theme);
    this.#damage.all();
    this.#requestPaint();
  }

  setColorDepth(depth: ColorDepth): void {
    if (this.#env.colors.get() === depth) return;
    this.#env.colors.set(depth);
    this.#damage.all();
    this.#requestPaint();
  }

  setGlyphTier(tier: GlyphTier): void {
    if (tier === this.#tier) return;
    this.#tier = tier;
    this.#env.tier.set(tier);
    const visit = (n: UiNode): void => {
      if (n.kind === 'text' || n.kind === 'loose') {
        n.textVersion++;
        n.yoga?.markDirty();
      }
      for (const c of n.children) visit(c);
    };
    visit(this.container);
    this.#needsLayout = true;
    this.#damage.all();
    this.#requestPaint();
  }

  setReducedMotion(reduced: boolean): void {
    if (reduced === this.#reduced) return;
    this.#reduced = reduced;
    this.#env.reducedMotion.set(reduced);
    // Pictures switch between moving and still.
    for (const c of this.#col.canvases) this.#damage.addEdges(c.clip);
    if (reduced && this.#transition !== undefined) this.#transition = undefined;
    this.#requestPaint();
  }

  get dirty(): boolean {
    return this.#needsLayout || !this.#damage.empty || this.#animating();
  }

  slots(): ReadonlyMap<string, Rect> {
    return this.#slotMap;
  }

  focused(): string | undefined {
    this.#sync();
    return this.#focus.focused?.props.focusId as string | undefined;
  }

  focus(id: string): boolean {
    this.#flushReact();
    this.#settle();
    const node = this.#col.focusables.find((n) => n.props.focusId === id);
    if (node === undefined || !this.#focus.canFocus(node)) return false;
    this.#focus.set(node);
    this.#syncStores();
    if (this.dirty) this.#requestPaint();
    return true;
  }

  hitTest(x: number, y: number): { readonly focusId?: string; readonly slot?: string } | undefined {
    this.#sync();
    for (let n = hitAt(this.container, this.#col.overlayRoots, this.#focus.activeScope(), x, y); n !== null; n = n.parent) {
      if (n.kind === 'surface') return { slot: n.props.slot as string };
      if (typeof n.props.focusId === 'string') return { focusId: n.props.focusId };
    }
    return undefined;
  }

  hints(): readonly HintChip[] {
    this.#sync();
    return this.#env.hints.get();
  }

  wantsHover(): boolean {
    this.#sync();
    return this.#col.hoverables > 0;
  }

  textInputFocused(): boolean {
    this.#sync();
    return this.#focus.focused?.kind === 'input';
  }

  unmount(): void {
    if (this.#unmounted) return;
    reconciler.updateContainerSync(null, this.#fiber, null, null);
    this.#flushReact();
    this.#unmounted = true;
    this.#focus.clear();
    this.#animations.clear();
    this.container.dispose();
    this.#throwErrors();
  }

  // ─── Internals ─────────────────────────────────────────────────────────────────────────────────

  /** Brings layout and focus up to date for a query (no-op when nothing changed). */
  #sync(): void {
    if (this.#unmounted || this.#painting) return;
    this.#flushReact();
    if (this.#needsLayout) this.#settle();
  }

  #alive(): void {
    if (this.#unmounted) throw new Error('This UI root was unmounted');
  }

  #requestPaint(): void {
    if (!this.#painting) this.#options.requestPaint();
  }

  #throwErrors(): void {
    if (this.#errors.length === 0) return;
    const first = this.#errors[0];
    this.#errors.length = 0;
    throw first;
  }

  /** Runs pending sync React work and passive effects; true when something committed. */
  #flushReact(): boolean {
    const before = this.#commits;
    for (let i = 0; i < 8; i++) {
      reconciler.flushSyncWork();
      if (!reconciler.flushPassiveEffects()) break;
    }
    return this.#commits !== before;
  }

  #animating(): boolean {
    if (this.#reduced) return false;
    if (this.#transition !== undefined || this.#animations.size > 0) return true;
    return this.#col.canvases.some((c) => canvasFps(c) > 0);
  }

  #startTransition(spec: ScreenTransition): void {
    if (this.#reduced || this.#unmounted) return;
    this.#transition = startTransition(this.#target, spec, this.#options.now(), this.#transition, this.#tokens.accent.secondary);
    if (this.#transition !== undefined) this.#requestPaint();
  }

  /** Pictures whose next frame is due; a ripple whose time is up. */
  #tickPictures(now: number): void {
    if (this.#transition !== undefined && now - this.#transition.start >= this.#transition.ms) this.#transition = undefined;
    if (this.#reduced) return;
    for (const c of this.#col.canvases) {
      const fps = canvasFps(c);
      if (fps <= 0) continue;
      const tick = Math.floor((now * fps) / 1000);
      if (tick === c.canvasTick) continue;
      c.canvasTick = tick;
      this.#damage.addEdges(c.clip);
    }
  }

  /** Ms from `now` to the next tick of any running animation. */
  #nextFrameMs(now: number): number {
    if (this.#transition !== undefined) return 0;
    let next = 1000;
    for (const interval of this.#animations.values()) next = Math.min(next, interval - (now % interval));
    for (const c of this.#col.canvases) {
      const fps = canvasFps(c);
      if (fps > 0) next = Math.min(next, 1000 / fps - (now % (1000 / fps)));
    }
    return Math.max(0, next);
  }

  /** Layout, focus and layout callbacks until the tree stops changing (bounded). */
  #settle(): void {
    for (let i = 0; i < 4; i++) {
      if (this.#needsLayout) {
        this.#needsLayout = false;
        runLayout(this.container, this.#size.width, this.#size.height, this.#damage, this.#col);
        this.#focus.focusables = this.#col.focusables;
        this.#focus.scopes = this.#col.scopes;
        this.#focus.reconcile();
        this.#pointer.prune();
        this.#pointer.rehover();
        this.#updateSlots();
        discrete(() => this.#afterLayout());
      }
      this.#followFocus();
      this.#syncStores();
      if (!this.#flushReact() && !this.#needsLayout) break;
    }
  }

  #afterLayout(): void {
    for (const node of this.#col.layoutChanged) {
      const cb = node.props.onLayout as ((rect: Rect) => void) | undefined;
      if (cb !== undefined && !node.detached) cb({ x: node.x, y: node.y, width: node.width, height: node.height });
    }
    // A controlled offset past the content: hand the clamped value back so state cannot drift.
    for (const node of this.#col.clamped) if (!node.detached) propsOf<ScrollProps>(node).onScroll(node.scrollOffset);
  }

  /** Keeps the focused element visible in scroll views that follow focus. */
  #followFocus(): void {
    const f = this.#focus.focused;
    if (f === null) {
      this.#followed = null;
      return;
    }
    let scroll: UiNode | null = null;
    for (let n = f.parent; n !== null; n = n.parent) {
      if (n.kind === 'scroll' && n.props.followFocus !== false) {
        scroll = n;
        break;
      }
    }
    if (scroll === null) return;
    const top = f.y + scroll.scrollOffset;
    if (f === this.#followed && top === this.#followedTop) return;
    this.#followed = f;
    this.#followedTop = top;
    const inner = childClipOf(scroll);
    let offset = scroll.scrollOffset;
    if (f.y + f.height > inner.y1) offset += f.y + f.height - inner.y1;
    if (f.y - (offset - scroll.scrollOffset) < inner.y0) offset -= inner.y0 - (f.y - (offset - scroll.scrollOffset));
    offset = Math.max(0, Math.min(scroll.scrollMax, offset));
    if (offset !== scroll.scrollOffset) discrete(() => propsOf<ScrollProps>(scroll).onScroll(offset));
  }

  /** Focus id and hint chips for hooks. */
  #syncStores(): void {
    const f = this.#focus.focused;
    this.#env.focusedId.set(f?.props.focusId as string | undefined);
    if (f === this.#hintsFocus && this.#commits === this.#hintsCommit && this.#tier === this.#hintsTier) return;
    this.#hintsFocus = f;
    this.#hintsCommit = this.#commits;
    this.#hintsTier = this.#tier;
    const compiled = this.#compiledFor(this.#focusPath());
    const next = chainHints(this.#chain, compiled, this.#tier, f?.kind === 'input' ? textFieldConsumes : undefined);
    if (!sameHints(next, this.#env.hints.get())) this.#env.hints.set(next);
  }

  #updateSlots(): void {
    const slots = this.#col.slots;
    let same = slots.length === this.#slotMap.size;
    if (same) {
      for (const s of slots) {
        const r = this.#slotMap.get(s.props.slot as string);
        if (r === undefined || r.x !== s.clip.x0 || r.y !== s.clip.y0 || r.width !== s.clip.x1 - s.clip.x0 || r.height !== s.clip.y1 - s.clip.y0) {
          same = false;
          break;
        }
      }
    }
    if (same) return;
    const map = new Map<string, Rect>();
    for (const s of slots) map.set(s.props.slot as string, { x: s.clip.x0, y: s.clip.y0, width: s.clip.x1 - s.clip.x0, height: s.clip.y1 - s.clip.y0 });
    this.#slotMap = map;
    for (const node of [...this.#slotMemo.keys()]) if (!slots.includes(node)) this.#slotMemo.delete(node);
  }

  #paintEnv(target: Surface, region: Edges): PaintEnv {
    return {
      target,
      tokens: this.#tokens,
      tier: this.#tier,
      region,
      slots: this.#col.slots,
      focused: this.#focus.focused,
      hovered: this.#pointer.hovered,
      time: this.#reduced ? 0 : this.#env.frameTime.get(),
      reducedMotion: this.#reduced,
      links: (target as { readonly storage?: { readonly links?: PaintEnv['links'] } }).storage?.links,
      cursor: null,
    };
  }

  #paint(target: Surface): SudocadePaintResult {
    this.#flushReact();
    const gen = (target as { readonly storage?: { readonly generation: number } }).storage?.generation ?? 0;
    if (target !== this.#target || target.width !== this.#targetW || target.height !== this.#targetH || gen !== this.#targetGen) {
      this.#target = target;
      this.#targetW = target.width;
      this.#targetH = target.height;
      this.#targetGen = gen;
      this.#damage.all();
      this.#overlays.invalidate();
      this.#slotMemo.clear();
    }
    if (this.#animating()) this.#env.frameTime.set(this.#options.now());
    this.#flushReact();
    this.#settle();
    const now = this.#options.now();
    this.#tickPictures(now);

    // Slots that need their placeholder: new, moved, or a new placeholder.
    let placeholders: UiNode[] | undefined;
    for (const s of this.#col.slots) {
      const m = this.#slotMemo.get(s);
      const c = s.clip;
      if (m !== undefined && !this.#damage.full && m.x0 === c.x0 && m.y0 === c.y0 && m.x1 === c.x1 && m.y1 === c.y1 && samePropValue(m.placeholder, s.props.placeholder)) continue;
      if (m === undefined) this.#slotMemo.set(s, { x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, placeholder: s.props.placeholder });
      else {
        m.x0 = c.x0;
        m.y0 = c.y0;
        m.x1 = c.x1;
        m.y1 = c.y1;
        m.placeholder = s.props.placeholder;
      }
      (placeholders ??= []).push(s);
      this.#damage.addEdges(c);
    }

    const animating = this.#animating();
    const nextFrameMs = animating ? this.#nextFrameMs(now) : 0;
    if (this.#damage.empty) {
      this.#cursor = this.#cursorNow();
      // Idle frames reuse one result object (no allocation in the steady state).
      const idle = this.#idle;
      if (idle !== undefined && !animating && idle.slots === this.#slotMap && idle.cursor === this.#cursor && idle.animating === animating) return idle;
      this.#idle = Object.freeze({ changed: false, slots: this.#slotMap, cursor: this.#cursor, animating, damagedSlots: NO_SLOTS, ...(animating ? { nextFrameMs } : {}) });
      return this.#idle;
    }

    const width = Math.min(this.#size.width, target.width);
    const height = Math.min(this.#size.height, target.height);
    let region = this.#damage.clipTo(width, height, this.#region);
    const inRegion = (c: Edges): boolean => c.x0 < region.x1 && region.x0 < c.x1 && c.y0 < region.y1 && region.y0 < c.y1;
    // An overlay drew inside this slot last time and that area repaints now (the overlay closed,
    // moved or changed, or the picture around the slot ticked): what the owner had there comes back
    // from the overlay cache, so the slot never shows its placeholder in between. The region grows to
    // the whole slot: the overlay's other cells inside it go too, and must be painted again. Without
    // kept cells (a cleared grapheme pool) the placeholder wipes the slot, because nothing else would
    // when the owner has no frame to paint (a game still loading).
    const kept = this.#overlays.usable(target);
    const scrim = this.#col.scrims > 0;
    this.#overSlots.clear();
    if (this.#col.slots.length > 0 && this.#col.overlayRoots.length > 0) recordOverlayCells(this.#col.overlayRoots, this.#col.slots, this.#overSlots);
    // The owner paints in full again when an overlay came, went or moved; one that only changed what
    // it says, or stands on a moving picture, leaves the owner's cells as they were.
    const settled = kept && placeholders === undefined && this.#overlays.sameRects(this.#overSlots, scrim);
    // All slots an overlay reached go through this, or none: the cache keeps their cells together.
    let renew = !settled;
    const back: UiNode[] = [];
    for (let grown = true; grown; ) {
      grown = false;
      for (const s of this.#col.slots) {
        if (!this.#touchedSlots.has(s.props.slot as string) || back.includes(s) || placeholders?.includes(s) === true) continue;
        if (!renew && !inRegion(s.clip)) continue;
        renew = true;
        if (kept) back.push(s);
        else (placeholders ??= []).push(s);
        this.#damage.addEdges(s.clip);
        grown = true;
      }
      if (grown) region = this.#damage.clipTo(width, height, this.#region);
    }
    const touchedNow = slotsTouched(this.#col.overlayRoots, this.#col.slots, this.#col.scrims);
    let damaged: Set<string> | undefined;
    for (const s of this.#col.slots) {
      const name = s.props.slot as string;
      if ((!settled && inRegion(s.clip) && (this.#touchedSlots.has(name) || touchedNow.has(name))) || placeholders?.includes(s) === true) (damaged ??= new Set()).add(name);
    }
    this.#touchedSlots = touchedNow;

    const env = this.#paintEnv(target, region);
    const covers = this.#overSlots.count > 0 || (scrim && this.#col.slots.length > 0);
    if (back.length > 0) this.#overlays.giveBack(target, back);
    paintTree(this.container, this.#col.overlayRoots, env, false, () => {
      if (placeholders !== undefined) for (const s of placeholders) paintPlaceholder(target, s, this.#tokens, this.#tier);
      if (covers && renew) this.#overlays.keep(target, this.#overSlots, this.#col.slots, scrim);
    });
    if (!covers) this.#overlays.invalidate();
    else if (renew) this.#overlays.save(target, this.#overSlots, this.#col.slots, scrim);
    this.#damage.reset();
    this.#cursor = this.#cursorNow();
    return { changed: true, slots: this.#slotMap, cursor: this.#cursor, animating, damagedSlots: damaged ?? NO_SLOTS, ...(animating ? { nextFrameMs } : {}) };
  }

  /** The hardware cursor for a focused text field (null when none or it is clipped away). */
  #cursorNow(): CursorRequest | null {
    const f = this.#focus.focused;
    if (f === null || f.kind !== 'input' || !f.visible || f.props.disabled === true) return null;
    const view = inputView(f, this.#measure, this.#tier, true);
    const x = f.x + view.cursorColumn - view.scroll;
    const y = f.y;
    const c = f.clip;
    if (x < c.x0 || x >= c.x1 || y < c.y0 || y >= c.y1) return null;
    const prev = this.#cursor;
    if (prev !== null && prev.x === x && prev.y === y) return prev;
    return { x, y, visible: true, shape: 'bar' };
  }

  #mouse(ev: MouseInputEvent): UiDispatchResult {
    const r = this.#pointer.handle(ev);
    return r.handled || r.actions.length > 0 ? { handled: r.handled, actions: r.actions } : NOT_HANDLED;
  }

  #focusPath(): UiNode[] {
    return focusPath(this.#focus.focused, this.#focus.activeScope(), this.container);
  }

  /** The compiled keymap chain for a focus path (cached while the keymaps are the same). */
  #compiledFor(path: readonly UiNode[]): CompiledChain {
    const chain = buildChain(path, (ctx) => this.#options.keymap(ctx));
    const key = this.#chainKey;
    if (chain.length === key.length && chain.every((m, i) => m === key[i])) return this.#compiled;
    this.#chainKey = chain;
    this.#chain = chain;
    this.#compiled = compileChain(chain);
    return this.#compiled;
  }
}

/** How often a canvas redraws by itself (0: only when its `rev` changes). */
function canvasFps(node: UiNode): number {
  const fps = propsOf<CanvasProps>(node).fps;
  return typeof fps === 'number' && fps > 0 ? Math.min(60, fps) : 0;
}

/** Same chips in the same order (keeps the hints store stable across commits). */
function sameHints(a: readonly HintChip[], b: readonly HintChip[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.action !== y.action || x.chip !== y.chip || x.label !== y.label || x.group !== y.group || x.priority !== y.priority) return false;
  }
  return true;
}
