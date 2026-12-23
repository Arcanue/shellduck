/**
 * Cell-space geometry shared by every engine layer.
 *
 * Units are terminal cells unless a name says otherwise (`px` means pixel-layer pixels). Coordinates
 * are zero-based; x grows to the right and y grows down. Rects are half-open: a rect covers the
 * columns `[x, x + width)` and the rows `[y, y + height)`, so two rects that touch do not overlap and
 * splitting a rect never double-counts a cell.
 *
 * Every helper is pure and returns a new frozen-shape object. None of them belong in per-cell hot
 * loops: they are for layout (sidebar vs game viewport, letterboxing), clipping and hit-testing.
 */

/** A position in cells (or in pixels where a name says so). */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** A size in cells. Both values are non-negative integers. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/** A half-open rectangle in cells: columns `[x, x + width)`, rows `[y, y + height)`. */
export interface Rect extends Point, Size {}

/** Per-edge distances in cells, used to shrink a rect (padding, borders). */
export interface Insets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** The empty rect at the origin. Intersections that do not overlap return an empty rect. */
export const EMPTY_RECT: Rect = Object.freeze({ x: 0, y: 0, width: 0, height: 0 });

/**
 * Builds a rect. Coordinates are truncated to integers and negative sizes clamp to 0, so callers can
 * pass the result of layout arithmetic (for example `cols - sidebar`) without guarding it first.
 */
export function rect(x: number, y: number, width: number, height: number): Rect {
  return { x: Math.trunc(x), y: Math.trunc(y), width: Math.max(0, Math.trunc(width)), height: Math.max(0, Math.trunc(height)) };
}

/** True when the rect covers no cell. */
export function rectIsEmpty(r: Rect): boolean {
  return r.width <= 0 || r.height <= 0;
}

/** True when the cell `(x, y)` lies inside the rect (half-open on the right and bottom edges). */
export function rectContains(r: Rect, x: number, y: number): boolean {
  return x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
}

/** True when both rects cover exactly the same cells (all empty rects are equal). */
export function rectEquals(a: Rect, b: Rect): boolean {
  if (rectIsEmpty(a) && rectIsEmpty(b)) return true;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * The overlap of two rects. When they do not overlap the result is empty, positioned at the clamped
 * corner so it still lies inside `a`'s bounds (views created from it stay anchored sensibly).
 */
export function rectIntersect(a: Rect, b: Rect): Rect {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  return rect(x0, y0, x1 - x0, y1 - y0);
}

/** The rect moved by `(dx, dy)`. */
export function rectTranslate(r: Rect, dx: number, dy: number): Rect {
  return rect(r.x + dx, r.y + dy, r.width, r.height);
}

/**
 * The rect shrunk by insets (a number applies to every edge). Over-large insets give an empty rect
 * rather than a negative one.
 */
export function rectInset(r: Rect, insets: number | Partial<Insets>): Rect {
  const i = typeof insets === 'number' ? { top: insets, right: insets, bottom: insets, left: insets } : insets;
  const top = i.top ?? 0;
  const right = i.right ?? 0;
  const bottom = i.bottom ?? 0;
  const left = i.left ?? 0;
  return rect(r.x + left, r.y + top, r.width - left - right, r.height - top - bottom);
}

/**
 * A rect of `size` centred inside `outer` and clipped to it. Games use this to letterbox a fixed
 * playfield inside whatever viewport the host gives them (decision O4: the viewport shrinks when the
 * sessions sidebar is open). Odd leftovers go to the right and bottom.
 */
export function centerRect(outer: Rect, size: Size): Rect {
  const width = Math.min(Math.max(0, Math.trunc(size.width)), outer.width);
  const height = Math.min(Math.max(0, Math.trunc(size.height)), outer.height);
  const x = outer.x + Math.floor((outer.width - width) / 2);
  const y = outer.y + Math.floor((outer.height - height) / 2);
  return rect(x, y, width, height);
}
