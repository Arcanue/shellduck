/**
 * Sudocade's UI host (`src/tui`): React 19 on our own react-reconciler 0.34 host, laid out by
 * yoga-layout 3.2 and painted into the engine's Surface. Implements the hub contract in
 * `src/hub/contracts/ui.ts` (`CreateUiRoot`); the shell (`src/hub/app`) imports only this file.
 *
 * Layout defaults (yoga, in cells): `Box` lays out in a **row** (CSS and Ink), `Column` and `Scroll`
 * in a column, the root in a column; nothing grows (`flexGrow: 0`); `alignItems` is `stretch`.
 * Shrinking approximates CSS `min-height: auto` (yoga has none): in a row everything may shrink
 * (text truncates); in a column boxes and text keep their content height and only scroll views,
 * slots and `overflow: 'hidden'` boxes give up height (so `overflow: 'hidden'` plays the part of
 * CSS `min-height: 0`); content inside a scroll view never shrinks. An explicit `flexShrink` wins.
 * Text wraps at word boundaries unless `wrap` says otherwise. Strings placed directly in a `Box`
 * become wrapping text. `sudocade-box` inside `sudocade-text` is an error.
 *
 * Updates: every React update is applied synchronously before the next paint (sync lane, also
 * for updates from effects), so a frame never shows half-applied state; `deferred` (host) and
 * transitions opt out. Hooks: `useTheme`, `useGlyphTier`, `useUiSize`, `useFrame` (animation
 * ticks on the root's frame clock; none with reduced motion), `useHints`, `useIsFocused`.
 *
 * Paint order: base layer in tree order (slot interiors untouched), slot placeholders, then
 * `layer: 'overlay'` boxes in tree order (scrims dim what is under them). Focus and hover styles are
 * restyles applied after an element's subtree. A focused element without `focusStyle` gets the theme
 * focus ring on its border, or the selection colours (reverse video at glyph tier 0) on one row.
 *
 * Input: `dispatch` routes keys through `onKey` (focused element outwards), the focused text field,
 * then the keymap chain (focused element's keymap, `text` for fields, ancestors' keymaps up to the
 * focus scope, their parents, then `nav` and `global`); actions go to `onAction` innermost first,
 * then built-ins (arrow keys move focus spatially, Enter clicks, Tab cycles focus, Esc in a field
 * means Back), then `onUnhandledAction`. Mouse: hover, click-to-focus, click, double click, right
 * click (Back), wheel (scroll views, then `nav.up/down`), drag with capture.
 */

export { createUiRoot, type SudocadePaintResult, type SudocadeUiRoot } from './host/root.js';
export { createFrameScheduler, type FrameScheduler, type FrameSchedulerOptions } from './host/scheduler.js';
export {
  UiEnvContext,
  useElapsed,
  useFocusedId,
  useFrame,
  useColorDepth,
  useGlyphTier,
  useHints,
  useInputListener,
  useIsFocused,
  useMeasure,
  usePictures,
  useReducedMotion,
  useTheme,
  useUiEnv,
  useUiSize,
  type UiEnv,
} from './host/context.js';
export { cleanInputText } from './host/input-edit.js';
export { deferred, discrete } from './host/reconciler.js';
export { dimCells, picturesWork } from './host/paint.js';
export { safeLink } from './host/style.js';
export {
  Box,
  Canvas,
  Column,
  Input,
  Scroll,
  Slot,
  SelectedRowContext,
  Spacer,
  Text,
  h,
  type BoxElementProps,
  type CanvasElementProps,
  type DrawPicture,
  type HostExtraProps,
  type InputElementProps,
  type ScrollElementProps,
  type SlotElementProps,
  type TextElementProps,
} from './components/primitives.js';
export { Portal } from './components/portal.js';

export { Button, Slider, Toggle, snapValue, type ButtonProps, type ButtonVariant, type SliderProps, type ToggleProps } from './widgets/controls.js';
export {
  Badge,
  Card,
  KeyChip,
  ProgressBar,
  Sparkline,
  Spinner,
  StateIcon,
  barCells,
  sparkText,
  toastLook,
  type BadgeTone,
  type CardProps,
  type KeyChipProps,
  type ProgressBarProps,
  type SessionState,
  type SparklineProps,
} from './widgets/display.js';
export { List, ScrollBar, followSelection, LIST_WHEEL_ROWS, type ListItemState, type ListProps } from './widgets/list.js';
export { Grid, gridColumns, type GridProps } from './widgets/grid.js';
export { Shelf, Tabs, chipCells, type ShelfProps, type TabItem, type TabsProps } from './widgets/tabs.js';
export { ScrollView, type ScrollViewProps } from './widgets/scroll-view.js';
export { TextInput, type TextInputProps } from './widgets/text-input.js';
export { Confirm, Modal, type ConfirmProps, type ModalProps } from './widgets/modal.js';
export { ToastStack, type ToastStackProps } from './widgets/toast.js';
export { HINT_BAR_GAP, HintBar, layoutHints, type HintBarProps } from './widgets/hint-bar.js';
export { CommandPalette, highlight, type CommandPaletteProps, type PaletteCommand } from './widgets/palette.js';
export { fuzzyFilter, fuzzyMatch, type FuzzyMatch } from './widgets/fuzzy.js';
export { EIGHTHS, GLYPHS, SPARK_ASCII, SPARK_BLOCKS, SPINNER_ASCII, SPINNER_BRAILLE } from './widgets/glyphs.js';

export {
  BUILTIN_THEMES,
  CLAUDE_EMBER_THEME,
  CODEX_THEME,
  DUCK,
  DUCK_THEME,
  GAMEBOY_THEME,
  GLYPH_CONTRAST,
  HIGH_CONTRAST_THEME,
  TEXT_CONTRAST,
  contrastRatio,
  progressTrack,
  readableOn,
  themedAccent,
  R36S_DARK_THEME,
  THEME_IDS,
  ansi16Tokens,
  builtinTheme,
  tokensFor,
  withTerminalBackground,
  type Ansi16Accents,
} from './themes/index.js';
