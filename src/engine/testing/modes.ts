/**
 * ModeTracker: follows the terminal state an app's output leaves behind (DEC private modes, kitty
 * keyboard stacks per screen, SGR attributes, the title stack) by parsing the byte stream the way a
 * terminal does. The restore check (restore.ts) reads its final state; the emulator wrapper runs
 * one beside @xterm/headless, which does not expose cursor visibility or kitty flags.
 *
 * It parses only what restoring the terminal depends on: CSI sequences, `ESC c` (full reset) and
 * the string sequences (OSC, DCS, APC, PM, SOS), which it skips so their payloads are never
 * mistaken for commands.
 */

/** DEC private modes that must be off (or back at their default) when an app has exited. */
export const RESTORE_MODES: Readonly<Record<number, string>> = Object.freeze({
  1: 'application cursor keys (DECCKM)',
  9: 'X10 mouse reporting',
  25: 'cursor visible',
  47: 'alternate screen (47)',
  66: 'application keypad (DECNKM)',
  1000: 'mouse button reporting',
  1002: 'mouse drag reporting',
  1003: 'mouse motion reporting',
  1004: 'focus reporting',
  1005: 'UTF-8 mouse encoding',
  1006: 'SGR mouse encoding',
  1015: 'urxvt mouse encoding',
  1016: 'SGR pixel mouse',
  1047: 'alternate screen (1047)',
  1049: 'alternate screen (1049)',
  2004: 'bracketed paste',
  2026: 'synchronized output',
  2031: 'colour-scheme reports',
  2033: 'visibility reports',
  2048: 'in-band resize reports',
  9001: 'win32-input-mode',
});

/** Modes that are on before any app touches them. */
const DEFAULT_ON: ReadonlySet<number> = new Set([7, 25]);

/** SGR state that matters for "the shell prompt is not left coloured". */
export interface SgrState {
  readonly fg: boolean;
  readonly bg: boolean;
  readonly underlineColor: boolean;
  /** Attribute names currently on (bold, dim, italic, underline, blink, inverse, hidden, strike, overline). */
  readonly attrs: readonly string[];
}

/** A copy of the tracked state. */
export interface ModeState {
  /** Every DEC private mode the stream set or reset, with its current value. */
  readonly modes: ReadonlyMap<number, boolean>;
  readonly altScreen: boolean;
  readonly cursorVisible: boolean;
  /** Kitty keyboard flag stacks: main screen and alternate screen (the terminal keeps one each). */
  readonly kitty: { readonly main: readonly number[]; readonly alt: readonly number[] };
  readonly sgr: SgrState;
  /** Title pushes minus pops (`CSI 22 t` / `CSI 23 t`), never below 0. */
  readonly titleDepth: number;
  /** Synchronized-output brackets closed (`CSI ? 2026 l`). */
  readonly syncFrames: number;
  /** DSR fences sent (`CSI 5 n`). */
  readonly fences: number;
  /** DCS and APC strings sent (never allowed to Terminal.app). */
  readonly dcs: number;
  readonly apc: number;
}

/** Parser states (plain numbers: the engine's tsconfig forbids enums). */
const GROUND = 0;
const ESC = 1;
const CSI = 2;
const STR = 3;
const STR_ESC = 4;
type ParserState = typeof GROUND | typeof ESC | typeof CSI | typeof STR | typeof STR_ESC;

const SGR_ATTR_ON: Readonly<Record<number, string>> = { 1: 'bold', 2: 'dim', 3: 'italic', 4: 'underline', 5: 'blink', 6: 'blink', 7: 'inverse', 8: 'hidden', 9: 'strike', 21: 'underline', 53: 'overline' };
const SGR_ATTR_OFF: Readonly<Record<number, readonly string[]>> = {
  22: ['bold', 'dim'],
  23: ['italic'],
  24: ['underline'],
  25: ['blink'],
  27: ['inverse'],
  28: ['hidden'],
  29: ['strike'],
  55: ['overline'],
};

/** Incremental parser; feed it output chunks in order. */
export class ModeTracker {
  private state: ParserState = GROUND;
  private csi: number[] = [];
  private strDcsLike = false;
  private readonly modes = new Map<number, boolean>();
  private alt = false;
  private kittyMain: number[] = [];
  private kittyAlt: number[] = [];
  private fg = false;
  private bg = false;
  private ulColor = false;
  private readonly attrs = new Set<string>();
  private titleDepth = 0;
  private syncFrames = 0;
  private fences = 0;
  private dcs = 0;
  private apc = 0;

  /** Consumes a chunk of app output. */
  feed(bytes: Uint8Array): void {
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!;
      switch (this.state) {
        case GROUND:
          if (b === 0x1b) this.state = ESC;
          break;
        case ESC:
          if (b === 0x5b) {
            this.state = CSI;
            this.csi = [];
          } else if (b === 0x5d || b === 0x50 || b === 0x5f || b === 0x5e || b === 0x58) {
            this.state = STR;
            this.strDcsLike = b !== 0x5d;
            if (b === 0x50) this.dcs++;
            if (b === 0x5f) this.apc++;
          } else if (b === 0x63) {
            this.reset();
            this.state = GROUND;
          } else if (b >= 0x20 && b <= 0x2f) {
            // intermediate byte: stay until the final byte
          } else if (b === 0x1b) {
            this.state = ESC;
          } else {
            this.state = GROUND;
          }
          break;
        case CSI:
          if (b >= 0x40 && b <= 0x7e) {
            this.dispatchCsi(this.csi, b);
            this.state = GROUND;
          } else if (b === 0x1b) {
            this.state = ESC;
          } else if (b >= 0x20) {
            if (this.csi.length < 256) this.csi.push(b);
          }
          break;
        case STR:
          if (b === 0x1b) this.state = STR_ESC;
          else if (b === 0x07 && !this.strDcsLike) this.state = GROUND;
          break;
        case STR_ESC:
          // ST ends the string; anything else is an ESC inside it (kept by some terminals) or a new
          // sequence starting: treat it as the start of a new escape like xterm does.
          if (b === 0x5c) this.state = GROUND;
          else if (b === 0x1b) this.state = STR_ESC;
          else {
            this.state = ESC;
            i--;
          }
          break;
      }
    }
  }

  private reset(): void {
    this.modes.clear();
    this.alt = false;
    this.kittyMain = [];
    this.kittyAlt = [];
    this.fg = this.bg = this.ulColor = false;
    this.attrs.clear();
  }

  private dispatchCsi(body: readonly number[], final: number): void {
    let prefix = '';
    let start = 0;
    const first = body[0];
    if (first === 0x3f || first === 0x3e || first === 0x3c || first === 0x3d) {
      prefix = String.fromCharCode(first);
      start = 1;
    }
    let inter = '';
    let end = body.length;
    while (end > start && body[end - 1]! >= 0x20 && body[end - 1]! <= 0x2f) {
      inter = String.fromCharCode(body[end - 1]!) + inter;
      end--;
    }
    const paramText = String.fromCharCode(...body.slice(start, end));
    const params = paramText === '' ? [] : paramText.split(';');
    const num = (idx: number, def: number): number => {
      const raw = params[idx];
      if (raw === undefined || raw === '') return def;
      const v = Number.parseInt(raw.split(':')[0]!, 10);
      return Number.isNaN(v) ? def : v;
    };
    const f = String.fromCharCode(final);
    if (inter !== '') return;
    if (prefix === '?' && (f === 'h' || f === 'l')) {
      for (const p of params) {
        const mode = Number.parseInt(p, 10);
        if (!Number.isNaN(mode)) this.setMode(mode, f === 'h');
      }
      return;
    }
    if (f === 'u' && prefix !== '' && prefix !== '?') {
      const stack = this.alt ? this.kittyAlt : this.kittyMain;
      if (prefix === '>') stack.push(num(0, 0) & 0x1f);
      else if (prefix === '<') stack.splice(Math.max(0, stack.length - Math.max(1, num(0, 1))));
      else if (prefix === '=') {
        const flags = num(0, 0) & 0x1f;
        const how = num(1, 1);
        const cur = stack.length ? stack[stack.length - 1]! : 0;
        const next = how === 1 ? flags : how === 2 ? cur | flags : how === 3 ? cur & ~flags : cur;
        if (stack.length) stack[stack.length - 1] = next;
        else stack.push(next);
      }
      return;
    }
    if (prefix !== '') return;
    if (f === 'm') this.sgr(params);
    else if (f === 'n' && num(0, 0) === 5) this.fences++;
    else if (f === 't') {
      const op = num(0, 0);
      if (op === 22) this.titleDepth++;
      else if (op === 23) this.titleDepth = Math.max(0, this.titleDepth - 1);
    }
  }

  private setMode(mode: number, on: boolean): void {
    if (mode === 47 || mode === 1047 || mode === 1049) this.alt = on;
    if (mode === 2026 && !on && this.modes.get(2026) === true) this.syncFrames++;
    this.modes.set(mode, on);
  }

  private sgr(params: readonly string[]): void {
    if (params.length === 0) params = ['0'];
    for (let i = 0; i < params.length; i++) {
      const raw = params[i]!;
      const head = raw.split(':')[0]!;
      const p = head === '' ? 0 : Number.parseInt(head, 10);
      if (Number.isNaN(p)) continue;
      if (p === 0) {
        this.fg = this.bg = this.ulColor = false;
        this.attrs.clear();
      } else if (p === 4 && raw.includes(':')) {
        if (raw.split(':')[1] === '0') this.attrs.delete('underline');
        else this.attrs.add('underline');
      } else if (SGR_ATTR_ON[p] !== undefined) this.attrs.add(SGR_ATTR_ON[p]!);
      else if (SGR_ATTR_OFF[p] !== undefined) for (const a of SGR_ATTR_OFF[p]!) this.attrs.delete(a);
      else if ((p >= 30 && p <= 37) || (p >= 90 && p <= 97)) this.fg = true;
      else if (p === 39) this.fg = false;
      else if ((p >= 40 && p <= 47) || (p >= 100 && p <= 107)) this.bg = true;
      else if (p === 49) this.bg = false;
      else if (p === 59) this.ulColor = false;
      else if (p === 38 || p === 48 || p === 58) {
        if (p === 38) this.fg = true;
        else if (p === 48) this.bg = true;
        else this.ulColor = true;
        // Semicolon form: skip the colour's own parameters (5;n or 2;r;g;b).
        if (!raw.includes(':')) {
          const kind = params[i + 1];
          i += kind === '5' ? 2 : kind === '2' ? 4 : 0;
        }
      }
    }
  }

  /** True when DEC private mode `mode` is on. */
  mode(mode: number): boolean {
    return this.modes.get(mode) ?? DEFAULT_ON.has(mode);
  }

  /** A copy of the current state. */
  snapshot(): ModeState {
    return {
      modes: new Map(this.modes),
      altScreen: this.alt,
      cursorVisible: this.mode(25),
      kitty: { main: [...this.kittyMain], alt: [...this.kittyAlt] },
      sgr: { fg: this.fg, bg: this.bg, underlineColor: this.ulColor, attrs: [...this.attrs].sort() },
      titleDepth: this.titleDepth,
      syncFrames: this.syncFrames,
      fences: this.fences,
      dcs: this.dcs,
      apc: this.apc,
    };
  }
}

/** Runs a ModeTracker over a whole stream. */
export function trackModes(bytes: Uint8Array): ModeState {
  const t = new ModeTracker();
  t.feed(bytes);
  return t.snapshot();
}

/** Whether `mode` is at its power-on default in `state`. */
export function modeIsDefault(state: ModeState, mode: number): boolean {
  const v = state.modes.get(mode);
  return v === undefined || v === DEFAULT_ON.has(mode);
}
