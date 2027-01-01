/**
 * The UI host's public API (`src/tui`): React 19 on our own react-reconciler 0.34 host, laid out by
 * yoga-layout 3.2, painted into the engine's Surface (no Ink, no DOM). Synthesis §2.1 and §4.
 *
 * Shape of a frame in the hub:
 *
 *   input ─▶ UiRoot.dispatch ─▶ React state ─▶ commit ─▶ yoga layout ─▶ UiRoot.paint(root surface)
 *                                                                        │ skips slot interiors
 *   game session / demo ─────────────────────────────▶ paint into root.view(slot rect)
 *                                                                        ▼
 *                                                            engine presenter (one write per frame)
 *
 * Rules:
 * - **React never renders inside a slot.** `<Surface slot="game">` (host element 'sudocade-surface')
 *   only reserves a rect. Its owner (the engine game session, or the preview's demo runner) paints
 *   that rect directly through `root.view(rect)`, at its own rate, without a React commit. A game
 *   frame therefore costs no reconciliation, no layout and no allocation in React.
 * - The UI paints only cells it changed (damage per node); the presenter diffs as usual.
 * - Overlays ('overlay' layer: toasts, dialogs, the palette) sit above slots. Because a slot owner
 *   repaints its rect every frame, the host calls `paintOverlays` after each slot paint while
 *   `overlaysOverSlots()` says one overlaps, so the overlay stays on top. Frame order: UI paint (when
 *   dirty) → game slot → preview slot → `paintOverlays` → present.
 * - Keys: the hub-global keymap (keymap.ts) first, then the game slot when a game runs and has
 *   focus, then the UI's focus chain (focused element → ancestors' keymaps → the section's context
 *   → `nav` → `global`). Mouse: the topmost hit target; a click inside a live game slot goes to the
 *   game with slot-local coordinates.
 * - Colours are theme token paths ('text.primary') resolved at paint time, so a theme change is one
 *   repaint, not a re-render.
 * - Text is drawn with `Surface.text`, which drops control characters: untrusted strings (session
 *   titles, peer names) cannot inject escape sequences.
 */

import type {
  ActionId,
  BorderStyle,
  Color,
  ColorDepth,
  CursorRequest,
  GlyphMeasure,
  GlyphTier,
  InputEvent,
  KeyEvent,
  Keymap,
  MouseButton,
  Rect,
  Size,
  Surface,
  ThemeTokens,
  WheelDirection,
} from '../../engine/contracts/index.js';

// ─── Host elements ───────────────────────────────────────────────────────────────────────────────

/** Host element type names (prefixed so they never clash with DOM/SVG JSX names such as 'text'). */
export const HOST_ELEMENTS = Object.freeze(['sudocade-box', 'sudocade-text', 'sudocade-surface', 'sudocade-scroll', 'sudocade-input', 'sudocade-canvas'] as const);

/** A host element type. */
export type HostElementType = (typeof HOST_ELEMENTS)[number];

/** The slot a running game is painted into. */
export const SLOT_GAME = 'game';
/** The slot the picker's live preview is painted into. */
export const SLOT_PREVIEW = 'preview';

// ─── Colours ─────────────────────────────────────────────────────────────────────────────────────

type TokenGroup = Exclude<keyof ThemeTokens, 'players'>;

/** A theme token path: 'text.primary', 'session.needsYou', 'players.0', … */
export type ThemeColorToken = { [G in TokenGroup]: `${G}.${keyof ThemeTokens[G] & string}` }[TokenGroup] | `players.${0 | 1 | 2 | 3}`;

/** A colour prop: a token path (preferred) or a packed engine colour. */
export type ColorRef = ThemeColorToken | Color;

/** The colour a ColorRef names in `tokens`, or undefined for an unknown path. */
export function resolveColorRef(ref: ColorRef, tokens: ThemeTokens): Color | undefined {
  if (typeof ref === 'number') return ref;
  const dot = ref.indexOf('.');
  if (dot <= 0) return undefined;
  const group = ref.slice(0, dot);
  const key = ref.slice(dot + 1);
  if (group === 'players') {
    const i = Number(key);
    return Number.isInteger(i) && i >= 0 && i <= 3 ? tokens.players[i] : undefined;
  }
  const table = (tokens as unknown as Record<string, Record<string, Color> | undefined>)[group];
  if (table === undefined || typeof table !== 'object' || Array.isArray(table)) return undefined;
  const value = table[key];
  return typeof value === 'number' ? value : undefined;
}

// ─── Props ───────────────────────────────────────────────────────────────────────────────────────

/** A length in cells, a percentage of the parent, or 'auto'. */
export type Dimension = number | `${number}%` | 'auto';

/** Yoga's flexbox subset, in cells. */
export interface LayoutProps {
  readonly width?: Dimension;
  readonly height?: Dimension;
  readonly minWidth?: Dimension;
  readonly minHeight?: Dimension;
  readonly maxWidth?: Dimension;
  readonly maxHeight?: Dimension;
  readonly flexDirection?: 'row' | 'column' | 'row-reverse' | 'column-reverse';
  readonly flexGrow?: number;
  readonly flexShrink?: number;
  readonly flexBasis?: Dimension;
  readonly flexWrap?: 'nowrap' | 'wrap';
  readonly alignItems?: 'flex-start' | 'center' | 'flex-end' | 'stretch';
  readonly alignSelf?: 'auto' | 'flex-start' | 'center' | 'flex-end' | 'stretch';
  readonly justifyContent?: 'flex-start' | 'center' | 'flex-end' | 'space-between' | 'space-around' | 'space-evenly';
  readonly gap?: number;
  readonly rowGap?: number;
  readonly columnGap?: number;
  readonly padding?: number;
  readonly paddingX?: number;
  readonly paddingY?: number;
  readonly paddingTop?: number;
  readonly paddingBottom?: number;
  readonly paddingLeft?: number;
  readonly paddingRight?: number;
  readonly margin?: number;
  readonly marginX?: number;
  readonly marginY?: number;
  readonly marginTop?: number;
  readonly marginBottom?: number;
  readonly marginLeft?: number;
  readonly marginRight?: number;
  readonly position?: 'relative' | 'absolute';
  readonly top?: Dimension;
  readonly left?: Dimension;
  readonly right?: Dimension;
  readonly bottom?: Dimension;
  /** 'hidden' clips children to the box (default 'visible' still clips to the root). */
  readonly overflow?: 'visible' | 'hidden';
  readonly display?: 'flex' | 'none';
}

/** Cell paint. */
export interface StyleProps {
  readonly fg?: ColorRef;
  /** Background; on a box it fills the whole box. */
  readonly bg?: ColorRef;
  readonly bold?: boolean;
  readonly dim?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean | 'single' | 'double' | 'curly' | 'dotted' | 'dashed';
  readonly inverse?: boolean;
  readonly strike?: boolean;
  /** An OSC 8 hyperlink target (http, https, file only; validated by the host). */
  readonly link?: string;
}

/** A pointer event delivered to a UI handler. */
export interface UiPointerEvent {
  /** Root coordinates. */
  readonly x: number;
  readonly y: number;
  /** Coordinates relative to the handling element's top-left. */
  readonly localX: number;
  readonly localY: number;
  readonly button: MouseButton;
  /** Engine Mod bits. */
  readonly mods: number;
  /** 1 for a click, 2 for a double click, … */
  readonly clickCount: number;
  readonly wheel?: WheelDirection;
  /** Wheel notches in this event: a swipe on a trackpad comes as one event with many. */
  readonly notches?: number;
  /** Stops the event bubbling to ancestors. */
  stopPropagation(): void;
}

/** Pointer, focus and key behaviour. Events bubble from the target to its ancestors. */
export interface InteractiveProps {
  readonly onClick?: (ev: UiPointerEvent) => void;
  readonly onDoubleClick?: (ev: UiPointerEvent) => void;
  /** Right click (engine `nav.back` also binds it; a handler here takes precedence). */
  readonly onContextMenu?: (ev: UiPointerEvent) => void;
  /** Hover needs any-motion mouse tracking; the host enables it only while some element wants hover. */
  readonly onPointerEnter?: (ev: UiPointerEvent) => void;
  readonly onPointerLeave?: (ev: UiPointerEvent) => void;
  readonly onWheel?: (ev: UiPointerEvent) => void;
  /** Paint applied over the element while hovered (no re-render: the host restyles). */
  readonly hoverStyle?: StyleProps;
  /** A click fires this action through the same path as its key (hint chips, buttons). */
  readonly action?: ActionId;
  /** Takes keyboard focus (Tab order = tree order within the focus scope). */
  readonly focusable?: boolean;
  readonly autoFocus?: boolean;
  /** Stable id for `UiRoot.focus(id)` and focus restore. */
  readonly focusId?: string;
  /** Paint applied while focused (default: the theme focus ring on the border, or inverse). */
  readonly focusStyle?: StyleProps;
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
  /** A keymap consulted while this element or a descendant has focus (innermost first). */
  readonly keymap?: Keymap;
  /** Actions from this element's keymap chain; return true when handled (stops the chain). */
  readonly onAction?: (action: ActionId, ev: KeyEvent | UiPointerEvent) => boolean | void;
  /** Raw keys before the keymap; return true when handled. Text fields use it. */
  readonly onKey?: (ev: KeyEvent) => boolean | void;
  readonly disabled?: boolean;
}

/** 'sudocade-box': a flex container. */
export interface BoxProps extends LayoutProps, StyleProps, InteractiveProps {
  readonly border?: BorderStyle | 'none';
  readonly borderColor?: ColorRef;
  readonly title?: string;
  readonly titleAlign?: 'left' | 'center' | 'right';
  /** 'overlay' paints after every base layer and above slots (dialogs, toasts, the palette). */
  readonly layer?: 'base' | 'overlay';
  /** Dims everything under an overlay box (theme `surface.scrim`). */
  readonly scrim?: boolean;
  /** Tab and focus stay inside this box while it is mounted (dialogs, the palette). */
  readonly focusScope?: boolean;
  readonly children?: unknown;
}

/** 'sudocade-text': a run of text; nested 'sudocade-text' children are styled spans. */
export interface TextProps extends StyleProps, InteractiveProps, Pick<LayoutProps, 'width' | 'maxWidth' | 'flexGrow' | 'flexShrink' | 'alignSelf' | 'margin' | 'marginX' | 'marginY'> {
  /** Long lines: wrap at word boundaries (default), cut with '…' at the end, middle or start, or clip. */
  readonly wrap?: 'wrap' | 'truncate' | 'truncate-middle' | 'truncate-start' | 'clip';
  readonly align?: 'left' | 'center' | 'right';
  readonly children?: unknown;
}

/** 'sudocade-surface': a rect reserved for a slot owner (the game session, the preview demo). */
export interface SurfaceSlotProps extends LayoutProps, InteractiveProps {
  /** SLOT_GAME, SLOT_PREVIEW or another owner's name; unique among mounted slots. */
  readonly slot: string;
  /** Painted by the UI while the owner has not painted yet (or has nothing). */
  readonly placeholder?: StyleProps & { readonly text?: string };
}

/** 'sudocade-scroll': a clipped column whose content scrolls vertically. */
export interface ScrollProps extends BoxProps {
  /** Rows scrolled (controlled). */
  readonly offset: number;
  readonly onScroll: (offset: number) => void;
  /** Keeps the focused descendant visible (default true). */
  readonly followFocus?: boolean;
  /** Shows a one-column scrollbar when content overflows (default true). */
  readonly scrollbar?: boolean;
}

/** 'sudocade-input': a one-line text field (engine `text` context while focused). */
export interface InputProps extends LayoutProps, StyleProps, InteractiveProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit?: (value: string) => void;
  readonly placeholder?: string;
  readonly maxLength?: number;
  /** Shows '•' instead of the characters. */
  readonly secret?: boolean;
}

/** What a canvas draws with besides its pixels. */
export interface CanvasContext {
  /** The root's animation clock in ms (0 with reduced motion: scenes then show one still). */
  readonly t: number;
  readonly theme: ThemeTokens;
  readonly reducedMotion: boolean;
}

/**
 * 'sudocade-canvas': a picture in half-block pixels, painted under whatever comes after it in the tree.
 * It starts from the cells already there, so untouched pixels stay see-through. Drawn only where
 * pictures work (block glyphs and RGB colours); elsewhere it paints nothing.
 */
export interface CanvasProps extends LayoutProps, InteractiveProps {
  /** Draws the picture. `pixels` is a `PixelPainter` (src/tui/pixel); the contract keeps it opaque. */
  readonly draw: (pixels: any, ctx: CanvasContext) => void;
  /** The picture changes when this does. */
  readonly rev?: number | string;
  /** Redraws this often while mounted and visible (default 0: only when `rev` changes). */
  readonly fps?: number;
}

/** How one screen gives way to the next (`UiEnv.transition`). */
export interface ScreenTransition {
  /** 'open': the new screen spreads as a ripple from `origin`; 'close': the old one drains back into it. */
  readonly kind: 'open' | 'close';
  /** Where the ripple starts, root cells (default: the middle). */
  readonly origin?: { readonly x: number; readonly y: number };
  readonly ms?: number;
  /** Rows at the top the ripple leaves alone: they are the same on both screens (the hub's tabs). */
  readonly keep?: number;
}

// ─── The root ────────────────────────────────────────────────────────────────────────────────────

/** How the UI host is created. */
export interface UiRootOptions {
  readonly size: Size;
  readonly theme: ThemeTokens;
  readonly glyphTier: GlyphTier;
  /** Default: 24-bit colour. */
  readonly colorDepth?: ColorDepth;
  /** Text widths (the root surface's measure). */
  readonly measure: GlyphMeasure;
  readonly reducedMotion?: boolean;
  /** Keymaps by context, for chains (the engine registry). */
  keymap(context: string): Keymap | undefined;
  /** Called when the UI needs a paint (state changed, an animation ticks). The host batches. */
  requestPaint(): void;
  /** Actions nobody in the focus chain handled (the shell's global handlers). */
  onUnhandledAction?(action: ActionId): void;
  /** Epoch ms (animations, double-click timing). */
  now(): number;
}

/** What one paint did. */
export interface UiPaintResult {
  /** Any cell changed. */
  readonly changed: boolean;
  /** Slot rects in root cells, for the owners to paint (only mounted, visible slots). */
  readonly slots: ReadonlyMap<string, Rect>;
  /** Hardware cursor (a focused text field), or null for hidden. */
  readonly cursor: CursorRequest | null;
  /** An animation wants another paint soon. */
  readonly animating: boolean;
}

/** What dispatching one event did. */
export interface UiDispatchResult {
  readonly handled: boolean;
  /** Actions fired (handled or not), in order. */
  readonly actions: readonly ActionId[];
}

/** One mounted React tree painting into a Surface. */
export interface UiRoot {
  /** Renders (or updates) the tree; commits synchronously, like `root.render` in legacy mode. */
  render(element: unknown): void;
  /** Lays out if needed and paints into `target` (the root surface). Slot interiors are left alone. */
  paint(target: Surface): UiPaintResult;
  /**
   * Re-applies the cells of every mounted 'overlay' layer box that intersects a slot (a toast over
   * the game, a dialog over the preview), from what the last `paint` drew: no React, no layout, no
   * allocation. Slot owners paint at their own rate and would otherwise wipe those cells, so the host
   * calls this after every slot paint while `overlaysOverSlots()` is true, before presenting.
   */
  paintOverlays(target: Surface): void;
  /** Some overlay box intersects a slot rect (after the last layout). */
  overlaysOverSlots(): boolean;
  /** Delivers a key, mouse, paste or focus event (after the hub-global keymap and the game slot). */
  dispatch(event: InputEvent): UiDispatchResult;
  resize(size: Size): void;
  setTheme(theme: ThemeTokens): void;
  setGlyphTier(tier: GlyphTier): void;
  setColorDepth(depth: ColorDepth): void;
  setReducedMotion(reduced: boolean): void;
  /** A paint would change something. */
  readonly dirty: boolean;
  /** Current slot rects (after the last layout). */
  slots(): ReadonlyMap<string, Rect>;
  /** The focused element's focusId, if any. */
  focused(): string | undefined;
  /** Moves focus to an element by focusId; false when none matches. */
  focus(id: string): boolean;
  /** The topmost interactive element's focusId (or the slot name) at a root cell. */
  hitTest(x: number, y: number): { readonly focusId?: string; readonly slot?: string } | undefined;
  /** Some mounted element has hover behaviour (the host turns any-motion tracking on or off). */
  wantsHover(): boolean;
  /** A text field has focus (the host stops treating printable keys as shortcuts). */
  textInputFocused(): boolean;
  unmount(): void;
}

/** The factory `src/tui` exports as `createUiRoot`. */
export type CreateUiRoot = (options: UiRootOptions) => UiRoot;
