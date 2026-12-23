/**
 * The capability probe (report 02 §3): query batches, the facts the replies establish, and the
 * collector that turns TermReplies into those facts.
 *
 * **Where replies come from.** The one input decoder (`src/engine/input`) owns stdin and splits the
 * terminal's answers off as TermReplies (it is the only parser that sees every byte, so it is the only
 * one that can tell a reply from typing, keep a late-reply swallow window and resolve `CSI 1;5 R`
 * as CPR or Ctrl+F3). `term/` therefore never parses raw bytes: the session hands every TermReply
 * from the decoder to `ReplyCollector.accept`, which is the reply-matching hook. This module is pure
 * (no I/O, no clock), so recorded replies from any terminal can be replayed through it in tests.
 *
 * **Batches.** Every batch ends with DA1 (`CSI c`), which every terminal answers, and replies arrive
 * in order: once DA1 is in, every earlier query has answered or never will. The session keeps
 * collectors in a FIFO, one per batch, so replies to a batch that timed out still land on it (and
 * upgrade the caps late) instead of being mistaken for the next batch's.
 *
 * **Facts, not caps.** Collectors record what the terminal *said* (ProbeFacts, JSON-safe, cached in
 * terminals.json). `derive.ts` turns facts plus environment plus profile into TerminalCaps, so a
 * cached record is re-derived with today's rules and today's overrides.
 */

import { KITTY_FLAGS_GAME, Seq, kittyPush } from '../contracts/index.js';
import type { Size, TermReply, TermReplyKind } from '../contracts/index.js';

/** DECRPM values: 0 not recognized, 1 set, 2 reset, 3 permanently set, 4 permanently reset. */
export type DecrpmValue = 0 | 1 | 2 | 3 | 4;

/** Widths in cells measured with cursor position reports (report 02 §3.3 #3). */
export interface WidthFacts {
  /** `▀` U+2580, East-Asian-Ambiguous: 2 in CJK ambiguous-wide mode. */
  readonly ambiguous: number;
  /** `🦆` U+1F986, Wide. */
  readonly emoji: number;
  /** `❤️` U+2764 U+FE0F, a VS16 sequence. */
  readonly vs16: number;
  /** `👩‍💻`, a ZWJ sequence: 2 when joined. */
  readonly zwj: number;
}

/** One measured width. */
export type WidthKey = keyof WidthFacts;

/** What the terminal answered, as JSON-safe data (cached per terminal in terminals.json). */
export interface ProbeFacts {
  /** The DA1 sentinel of the identify batch came back. */
  readonly answered: boolean;
  /** Identify batch: first query to DA1 (or the timeout). */
  readonly durationMs: number;
  /** Timeout the identify batch used. */
  readonly timeoutMs: number;
  readonly da1?: readonly number[];
  readonly da2?: readonly number[];
  readonly xtversion?: string;
  /** Reply to the plain kitty query (`CSI ? u`): its presence means the protocol is there. */
  readonly kittyFlags?: number;
  /** Flags read back right after pushing KITTY_FLAGS_GAME: what the terminal honours. */
  readonly kittyHonoured?: number;
  /** DECRPM replies by mode number. A mode with no entry went unanswered: unknown, never "no". */
  readonly modes: Readonly<Record<string, DecrpmValue>>;
  /** Default foreground and background as 0xRRGGBB (OSC 10/11). */
  readonly fg?: number;
  readonly bg?: number;
  /** Cell size in pixels (`CSI 6 ; h ; w t`). */
  readonly cellPx?: Size;
  /** Text-area size in pixels (`CSI 4 ; h ; w t`), for terminals that do not answer 16 t. */
  readonly textPx?: Size;
  /** XTGETTCAP "RGB" answered: 24-bit colour. */
  readonly rgb?: boolean;
  /** The kitty graphics query answered OK. */
  readonly kittyGraphics?: boolean;
  readonly widths?: WidthFacts;
}

/** Facts before anything was asked. */
export const NO_FACTS: ProbeFacts = Object.freeze({ answered: false, durationMs: 0, timeoutMs: 0, modes: Object.freeze({}) });

/** A batch of queries ready to write, with the reply kinds it may produce (for `decoder.expect`). */
export interface QueryBatch {
  readonly bytes: string;
  readonly expects: readonly TermReplyKind[];
}

/**
 * Modes asked about with DECRQM. 1003/1004/1006/2004/2026 are enabled even when unanswered (they
 * are harmless where unknown); 1016, 2031, 2033 and 2048 need a positive answer (report 02 §3.1 #5).
 * 2027 is only read: Shellduck never turns grapheme clustering on, so the teardown need not undo it.
 */
export const PROBED_MODES: readonly number[] = Object.freeze([1003, 1004, 1006, 1016, 2004, 2026, 2027, 2031, 2033, 2048]);

/** win32-input-mode (Windows Terminal before 1.25, ConPTY hosts). Asked about on Windows only. */
export const WIN32_INPUT_MODE = 9001;

/** What the identify batch may send, decided from the environment before anyone has answered. */
export interface IdentifyPlan {
  /** DA1 only: the Linux console and vt100-class terminals misparse private-parameter queries. */
  readonly minimal: boolean;
  /** Ask about modes (DECRQM). Not where the query itself is printed. */
  readonly modes: boolean;
  /** Send XTGETTCAP "RGB" (DCS). Only for terminals positively known to be DCS-safe. */
  readonly dcs: boolean;
  /** Send the kitty graphics query (APC). Only for terminals positively known to be APC-safe. */
  readonly apc: boolean;
  /** Ask about win32-input-mode (9001). */
  readonly win32: boolean;
}

/** `CSI ? mode $ p`. */
export function decrqm(mode: number): string {
  return `\x1b[?${mode}$p`;
}

/** XTGETTCAP for one capability name (hex-encoded per xterm). */
export function xtgettcap(name: string): string {
  const hex = [...name].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('').toUpperCase();
  return `\x1bP+q${hex}\x1b\\`;
}

/** The kitty graphics support query from the kitty spec: a 1×1 direct image, query only. */
export const KITTY_GRAPHICS_QUERY = '\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\';
/** DA2 (`CSI > c`): names Alacritty over SSH together with DA1. */
export const DA2_QUERY = '\x1b[>c';
/** XTVERSION (`CSI > 0 q`); the reply is DCS but the query is CSI, so it is safe everywhere. */
export const XTVERSION_QUERY = '\x1b[>0q';
/** Default foreground and background colour queries (OSC 10/11, ST-terminated). */
export const PALETTE_QUERY = '\x1b]10;?\x1b\\\x1b]11;?\x1b\\';
/** Cell size, then text-area size, in pixels (`CSI 16 t`, `CSI 14 t`). */
export const CELL_SIZE_QUERY = '\x1b[16t\x1b[14t';

/**
 * Round 1 (report 02 §3.2): one write, DA1 last. On `minimal` terminals only DA1 is sent, which
 * still tells a live terminal from a dead one.
 */
export function identifyBatch(plan: IdentifyPlan): QueryBatch {
  if (plan.minimal) return { bytes: Seq.da1, expects: ['da1'] };
  const modes = !plan.modes ? [] : plan.win32 ? [...PROBED_MODES, WIN32_INPUT_MODE] : PROBED_MODES;
  const parts = [Seq.kittyQuery, ...modes.map(decrqm), XTVERSION_QUERY, PALETTE_QUERY, CELL_SIZE_QUERY];
  const expects: TermReplyKind[] = ['kittyKeyboard', ...(plan.modes ? (['decrpm'] as const) : []), 'xtversion', 'osc', 'window'];
  if (plan.dcs) {
    parts.push(xtgettcap('RGB'));
    expects.push('xtgettcap');
  }
  if (plan.apc) {
    parts.push(KITTY_GRAPHICS_QUERY);
    expects.push('kittyGraphics');
  }
  parts.push(DA2_QUERY, Seq.da1);
  expects.push('da2', 'da1');
  return { bytes: parts.join(''), expects };
}

/**
 * Round 2 for the kitty protocol (report 02 §3.3 #1): push the game flags, read back what is
 * honoured (this catches partial implementations such as zellij), and pop again in the same write,
 * so the main screen's stack is untouched whatever happens next. Pushing and popping on the main
 * screen is safe because the pair is balanced inside one write; gameplay pushes go on the alternate
 * screen (`enter()`), where the read-back is repeated.
 */
export function kittyConfirmBatch(): QueryBatch {
  return { bytes: kittyPush(KITTY_FLAGS_GAME) + Seq.kittyQuery + Seq.kittyPop + Seq.da1, expects: ['kittyKeyboard', 'da1'] };
}

/** The glyphs measured by the width probe, in the order their CPR replies arrive. */
export const WIDTH_SENTINELS: readonly { readonly key: WidthKey; readonly text: string }[] = Object.freeze([
  { key: 'ambiguous', text: '\u2580' },
  { key: 'emoji', text: '\u{1F986}' },
  { key: 'vs16', text: '\u2764\uFE0F' },
  { key: 'zwj', text: '\u{1F469}\u200D\u{1F4BB}' },
]);

/**
 * The CPR width probe (report 02 §3.3 #3), for the alternate screen: each sentinel is drawn
 * concealed at the top-left inside a sync block, followed by a cursor position request; the row is
 * cleared afterwards. Width = reported column (zero-based) since each glyph starts at column 0.
 * No DA1 here: the caller appends it to the batch.
 */
export function widthProbeBytes(): string {
  const cells = WIDTH_SENTINELS.map((s) => `\x1b[1;1H${s.text}\x1b[6n`).join('');
  return `${Seq.syncBegin}\x1b[8m${cells}${Seq.sgrReset}\x1b[1;1H\x1b[2K${Seq.syncEnd}`;
}

/** Re-reads the default colours after a 2031 colour-scheme report. */
export function paletteBatch(): QueryBatch {
  return { bytes: PALETTE_QUERY + Seq.da1, expects: ['osc', 'da1'] };
}

// ─── Reply values ────────────────────────────────────────────────────────────────────────────────

/**
 * Parses an X11 colour spec as terminals report it: `rgb:R/G/B` with 1–4 hex digits per channel
 * (`rgba:` too), or `#RGB` … `#RRRRGGGGBBBB`. Returns 0xRRGGBB, or undefined.
 */
export function parseColorSpec(spec: string): number | undefined {
  const scale = (hex: string): number => Math.round((Number.parseInt(hex, 16) / (16 ** hex.length - 1)) * 255);
  const rgb = /^rgba?:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})(?:\/[0-9a-f]{1,4})?$/i.exec(spec.trim());
  if (rgb !== null) {
    return (scale(rgb[1] ?? '0') << 16) | (scale(rgb[2] ?? '0') << 8) | scale(rgb[3] ?? '0');
  }
  const hash = /^#([0-9a-f]+)$/i.exec(spec.trim());
  if (hash !== null) {
    const digits = hash[1] ?? '';
    if (digits.length % 3 !== 0 || digits.length < 3 || digits.length > 12) return undefined;
    const n = digits.length / 3;
    return (scale(digits.slice(0, n)) << 16) | (scale(digits.slice(n, 2 * n)) << 8) | scale(digits.slice(2 * n));
  }
  return undefined;
}

/** Relative luminance (WCAG) of 0xRRGGBB, 0–1. */
export function luminance(rgb: number): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((rgb >> 16) & 0xff) + 0.7152 * lin((rgb >> 8) & 0xff) + 0.0722 * lin(rgb & 0xff);
}

const MAX_PX = 100_000;

function pxSize(params: readonly number[]): Size | undefined {
  const [h, w] = params;
  if (h === undefined || w === undefined) return undefined;
  if (!Number.isInteger(h) || !Number.isInteger(w) || h <= 0 || w <= 0 || h > MAX_PX || w > MAX_PX) return undefined;
  return { width: w, height: h };
}

// ─── Collecting ──────────────────────────────────────────────────────────────────────────────────

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Facts a batch produced: only the fields it learned. */
export type PartialFacts = Partial<Mutable<Omit<ProbeFacts, 'modes' | 'widths'>>> & {
  modes?: Record<string, DecrpmValue>;
  widths?: Partial<Mutable<WidthFacts>>;
};

/** How a batch's replies map onto facts. */
export interface CollectorSpec {
  /** Short name for logs and tests ('identify', 'kitty', 'enter', 'palette'). */
  readonly label: string;
  /** Which field a kitty flags reply fills. */
  readonly kitty: 'kittyFlags' | 'kittyHonoured';
  /** The widths the batch's CPR replies measure, in order. */
  readonly widths?: readonly WidthKey[];
}

/**
 * Accumulates the replies to one batch until its DA1 arrives. `accept` is the reply-matching hook:
 * it returns false for replies that are not the probe's business (DSR frame fences belong to the
 * presenter), so the caller can route them on.
 */
export class ReplyCollector {
  readonly spec: CollectorSpec;
  /** Engine-clock time the batch was written. */
  readonly startedAt: number;
  private readonly facts: PartialFacts = {};
  private cprIndex = 0;
  private finishedAt: number | undefined;

  constructor(spec: CollectorSpec, startedAt: number) {
    this.spec = spec;
    this.startedAt = startedAt;
  }

  /** The batch's DA1 has arrived. */
  get done(): boolean {
    return this.finishedAt !== undefined;
  }

  /** Time from the write to DA1, or undefined while waiting. */
  get durationMs(): number | undefined {
    return this.finishedAt === undefined ? undefined : this.finishedAt - this.startedAt;
  }

  /** What the batch has learned so far. */
  get partial(): PartialFacts {
    return this.facts;
  }

  /** Records `reply`; returns false when the reply is not part of a probe batch. */
  accept(reply: TermReply): boolean {
    if (this.done) return false;
    const f = this.facts;
    switch (reply.kind) {
      case 'da1':
        f.da1 = [...reply.attrs];
        this.finishedAt = reply.time;
        return true;
      case 'da2':
        f.da2 = [...reply.params];
        return true;
      case 'decrpm':
        f.modes = { ...f.modes, [String(reply.mode)]: reply.value };
        return true;
      case 'kittyKeyboard':
        f[this.spec.kitty] = reply.flags;
        return true;
      case 'xtversion':
        f.xtversion = reply.text;
        return true;
      case 'osc': {
        const color = parseColorSpec(reply.data);
        if (color === undefined) return true;
        if (reply.code === 10) f.fg = color;
        else if (reply.code === 11) f.bg = color;
        return true;
      }
      case 'window': {
        const size = pxSize(reply.params);
        if (size === undefined) return true;
        if (reply.op === 6) f.cellPx = size;
        else if (reply.op === 4) f.textPx = size;
        return true;
      }
      case 'xtgettcap':
        if (reply.ok && 'RGB' in reply.entries) f.rgb = true;
        else if (f.rgb === undefined) f.rgb = false;
        return true;
      case 'kittyGraphics':
        if (/^i=31[;,]/.test(reply.payload)) f.kittyGraphics = /;OK$/.test(reply.payload);
        return true;
      case 'cpr': {
        const key = this.spec.widths?.[this.cprIndex];
        this.cprIndex += 1;
        if (key !== undefined && reply.col >= 0 && reply.col <= 8) f.widths = { ...f.widths, [key]: reply.col };
        return true;
      }
      case 'decrqss':
      case 'colorScheme':
      case 'unknown':
        return true;
      case 'dsr':
        return false;
    }
  }
}

/** Complete width facts, or undefined if any sentinel went unmeasured. */
export function completeWidths(w: Partial<WidthFacts> | undefined): WidthFacts | undefined {
  if (w === undefined) return undefined;
  const { ambiguous, emoji, vs16, zwj } = w;
  if (ambiguous === undefined || emoji === undefined || vs16 === undefined || zwj === undefined) return undefined;
  return { ambiguous, emoji, vs16, zwj };
}

/** Applies what a batch learned to `base`; fields the batch did not learn are kept. */
export function mergeFacts(base: ProbeFacts, update: PartialFacts): ProbeFacts {
  const { modes, widths, ...rest } = update;
  const out: Mutable<ProbeFacts> = { ...base };
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined) (out as unknown as Record<string, unknown>)[key] = value;
  }
  if (modes !== undefined) out.modes = { ...base.modes, ...modes };
  const measured = completeWidths({ ...base.widths, ...widths });
  if (measured !== undefined) out.widths = measured;
  return out;
}

/** DECRPM support for `mode`: 'yes' (1–3), 'no' (0 or 4) or 'unknown' (no reply). */
export function modeSupport(facts: ProbeFacts, mode: number): 'yes' | 'no' | 'unknown' {
  const v = facts.modes[String(mode)];
  if (v === undefined) return 'unknown';
  return v === 1 || v === 2 || v === 3 ? 'yes' : 'no';
}
