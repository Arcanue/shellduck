/**
 * claude-game palette, v2 ("Ember").
 * Warm Claude orange on a deep, slightly warm night background, with bright, saturated game accents.
 * Text tiers are tuned for contrast on dark terminals: text > soft > dim > faint.
 */
export const colors = {
  claude: '#E2825F',
  claudeLight: '#F4B392',
  claudeDark: '#B05A36',
  ember: '#FF9A5C',
  cream: '#FAF6EE',
  text: '#EDE7DD',
  /** Secondary text that still needs to be read (descriptions, labels). */
  soft: '#C9C0B4',
  dim: '#A39A8F',
  faint: '#5E5650',
  border: '#7A6A5E',
  /** Panel and card backgrounds, darkest to lightest. */
  bg: '#14110F',
  surface: '#221C18',
  surface2: '#2D2520',
  surfaceHi: '#3D3028',
  success: '#7FD88F',
  danger: '#FF6B7A',
  warning: '#FFCB6B',
  info: '#6FC3FF',
  purple: '#C792EA',
  cyan: '#5EE0D6',
  pink: '#FF8FC8',
  blue: '#6C9BFF',
  green: '#5FD97A',
  yellow: '#FFE066',
  red: '#FF5C57',
  orange: '#FF9F43',
  gold: '#FFC857',
  white: '#FFFFFF',
  black: '#000000',
} as const;

/** The Claude Code "thinking" glyph cycle. */
export const spinnerFrames = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];

/** Linear interpolate between two #RRGGBB colors. */
export function mix(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  const c = pa.map((v, i) => Math.round(v + (pb[i]! - v) * Math.max(0, Math.min(1, t))));
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** A color darkened toward black (t=0 unchanged, t=1 black). */
export const shade = (c: string, t: number): string => mix(c, '#000000', t);
/** A color lightened toward white. */
export const tint = (c: string, t: number): string => mix(c, '#FFFFFF', t);

/** Perceived brightness 0..1, to pick black or white text on a colored background. */
export function luminance(c: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
  return 0.299 * r! + 0.587 * g! + 0.114 * b!;
}
export const onColor = (bg: string): string => (luminance(bg) > 0.55 ? '#1A1410' : colors.cream);

/** Smooth 0..1..0 pulse for frame counter f with the given period (in frames). */
export const pulse = (f: number, period = 20): number => (Math.sin((f / period) * Math.PI * 2) + 1) / 2;

/** Rainbow-ish hue cycle for celebrations. */
export const PARTY = ['#FF5C57', '#FF9F43', '#FFE066', '#5FD97A', '#5EE0D6', '#6C9BFF', '#C792EA', '#FF8FC8'];

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h) return `${h}h ${m % 60}m`;
  if (m) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${s}s`;
}
