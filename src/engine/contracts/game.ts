/**
 * The game contract (synthesis §3.7, report 05 §5.2): what every engine game exports, and what the
 * game host (`src/engine/game`) promises in return.
 *
 * The split that makes replays, attract mode, LAN and rollback share one code path:
 * - **State `S`** is plain data owned by the host. `init` creates it; only `step` changes it.
 * - **`step` is pure and deterministic**: the same state and inputs give the same result on every
 *   machine and runtime. No `Math.random` (use the seeded RNG kept in `S`, rng.ts), no `Date`, no
 *   clocks, no I/O, no iteration over network-arrival order. Lockstep and rollback games also avoid
 *   `Math.sin`/`pow`/… (implementation-approximated) in favour of fixed-point and tables.
 * - **Input `I`** is the game's own small action type. `input()` maps terminal events to it; the host
 *   records, sends or replays `I`s, never raw keys.
 *   Arithmetic: `+ - * /` and `Math.sqrt` are exact-rounded and safe; use fixed.ts for trig.
 * - **Everything that changes lives in `S`**, cosmetic state included (particles, screen shake, a
 *   blinking cursor): advance it in `step` with the state's own RNG, or derive it in `render` from
 *   `frame` and `ctx.timeMs`. Module-level mutable variables break replays, rollback and the
 *   picker preview running next to a real match.
 * - **Input `I`** is the game's own small action type. `input()` and `sample()` map terminal events
 *   and held state to it; the host records, sends or replays `I`s, never raw keys.
 * - **`render` only reads** the state and draws into whatever view it is given. The view can be any
 *   size and shrinks when the sessions sidebar opens (decision O4): centre or crop, never assume the
 *   whole window. A view cannot reach outside itself (surface.ts).
 * - **Games never import the engine's implementations**, only `contracts/`. Sound goes out as cue
 *   events (GameEvents), colours come from `ctx.theme`, randomness from rng.ts, so a game runs the
 *   same in the hub, `sudocade play`, the picker preview, a replay and a headless test.
 * - The session drives the game, never the other way round: the host calls `step` at `meta.simHz`.
 */

import type { CueId, HubCueId, KitCueId, MusicTrackId } from './audio.js';
import type { Tier } from './caps.js';
import type { Color } from './color.js';
import type { Size } from './geometry.js';
import type { PixelMode, TieredGlyph } from './glyph.js';
import type { HeldKeys, InputEvent, PointerState } from './input.js';
import type { ActionId, ActionState, Keymap } from './keymap.js';
import type { Rng } from './rng.js';
import type { Surface } from './surface.js';
import type { OwnTalkView, TalkCue, TalkView } from './talk.js';
import type { ThemeTokens } from './theme.js';

/** Picker shelf a game sits on. */
export type GameKind = 'arcade' | 'action' | 'board' | 'puzzle' | 'word' | 'party' | 'quick';

/**
 * Whether the game runs on the clock or waits for moves. Only turn-based games may declare
 * `minTier: 'D'` (no mouse, no synchronized output, nothing but keys and ASCII).
 */
export type Pacing = 'realtime' | 'turn-based';

/**
 * How a match is played (the Options screen). There is no couch mode (DECISIONS.md O5): multiplayer
 * means one player per computer over LAN, so every seat but the local one is a bot, a provider or a
 * remote peer.
 */
export type PlayMode = 'solo' | 'vs-ai' | 'lan';

/** Local bot strength (report 04 §0.3). The default and the fallback for every AI provider. */
export type BotLevel = 'easy' | 'normal' | 'hard';

/**
 * LAN netcode model (synthesis §3.10):
 * - 'local': no LAN play.
 * - 'turn' (class A): alternating moves, host validates.
 * - 'commit-reveal' (class B): simultaneous blind choices, SHA-256 commitments.
 * - 'host-secret': the host holds hidden information and sends each peer only its view.
 * - 'same-seed' (class C): both play the same seed; scores or ghosts stream.
 * - 'lockstep' (class D1): inputs per tick with a 2-frame delay.
 * - 'rollback': GGPO-style prediction and resimulation (fighter).
 * - 'authoritative' (class D2): host simulates; clients predict and interpolate.
 */
export type NetClass = 'local' | 'turn' | 'commit-reveal' | 'host-secret' | 'same-seed' | 'lockstep' | 'rollback' | 'authoritative';

/** Static facts about a game. Read by the picker, the host and the LAN handshake. */
export interface GameMeta {
  /** Stable kebab-case id: CLI argument, save key, catalog key. Never reuse a retired id. */
  readonly id: string;
  /** Display title (a working title until the trademark search, decision D7). */
  readonly title: string;
  /** One line for the picker's details pane. */
  readonly tagline: string;
  /** A short paragraph for the details pane. */
  readonly description?: string;
  readonly kind: GameKind;
  readonly pacing: Pacing;
  /** Seats a match can have. */
  readonly players: { readonly min: number; readonly max: number };
  /** Modes offered in Options, the first being the default. */
  readonly modes: readonly PlayMode[];
  readonly net: NetClass;
  /** Simulation steps per second (60 for fighters, 30 for most; turn-based games tick for animation). */
  readonly simHz: number;
  /**
   * Lowest terminal tier the game is playable on. 'D' (a bare TTY: `TERM=linux`, screen, no mouse)
   * is allowed only for turn-based games that need nothing but keys and G0 glyphs; the picker shows
   * the rest greyed out with the reason there. Not stdin/stdout being a TTY at all is a separate
   * check: nothing is playable then.
   */
  readonly minTier: Tier;
  /**
   * True when the game cannot work at all without key-release events. Games that merely play better
   * with them set false and ship a Tier B tap/latch/impulse scheme (decision D4), which is expected
   * of every real-time game; the picker hides games that set true on Tier B terminals.
   */
  readonly needsReleaseEvents: boolean;
  /** Smallest viewport (cells) the game can render; below it the host shows a "make it bigger" card. */
  readonly minCols: number;
  readonly minRows: number;
  /**
   * Version tag of the simulation (step rules, tables, RNG use). Bump it on any change that would
   * make an old replay or a peer on the old version diverge; LAN handshakes refuse mismatches.
   */
  readonly simAbi: string;
  /** Version of the `serialize` format. Continue-shelf saves from another version are discarded. */
  readonly saveVersion: number;
  /**
   * Pixel modes the game draws with when the host sets one (`root.setPixelMode`). The quality ladder
   * steps only through these, so a game that always blits one fixed mode lists just that mode and
   * the ladder never spends a step on a pixel change that saves nothing. Default: every mode.
   */
  readonly pixelModes?: readonly PixelMode[];
  /** Accent for the picker card and transitions. */
  readonly accent?: Color;
  /**
   * The picture is a painted scene (a night sky, a card table), not a board whose dark shades must
   * stay apart: on a terminal with 256 colours its dusky colours keep their hue (`fitPicture`)
   * instead of taking the nearest entry, which is a grey.
   */
  readonly scenic?: boolean;
  /**
   * Icon for the picker list, sidebar and Continue shelf: one or two columns, every form as wide as
   * its ASCII form `g0` (two columns leave room for a G3 emoji: `{ g0: '()', g3: '🦆' }`).
   */
  readonly icon?: TieredGlyph;
}

/** Who occupies a seat. */
export type SeatKind = 'local' | 'bot' | 'provider' | 'remote';

/**
 * One seat in a match. Seat indexes are the `player` numbers used everywhere else.
 *
 * `kind` is **peer-relative**: in a LAN match each computer sees its own seat as 'local' and the
 * other as 'remote'. `init` and `step` must therefore never read `kind`, `provider` or `name` (the
 * two peers would diverge); they may read `level`, which both peers agree on.
 */
export interface SeatInfo {
  readonly kind: SeatKind;
  /** Display name (already sanitized for terminal output). */
  readonly name: string;
  /** Bot strength, for 'bot' seats and as the fallback for 'provider' seats. */
  readonly level?: BotLevel;
  /** Provider id for 'provider' seats ('claude', 'codex' or a plugin's id; decision O1, provider.ts). */
  readonly provider?: string;
}

/** A value from the game's Options screen. */
export type OptionValue = string | number | boolean;

/**
 * How a match starts. Everything here is fixed for the match, so `step` may depend on it (except the
 * peer-relative seat fields, see SeatInfo). Both LAN peers build identical opts from the handshake.
 */
export interface GameOpts {
  /** Play mode; 'attract' for picker previews (no sound, bots in every seat). */
  readonly mode: PlayMode | 'attract';
  /** Seats, index = player number. */
  readonly seats: readonly SeatInfo[];
  /**
   * Viewport size at start. Solo games may size their world from it; netplay games must not (peers'
   * windows differ). Later size changes go to `render` and, for solo games, `onViewport`.
   */
  readonly viewport: Size;
  /** Game-specific options chosen in Options (difficulty presets, board size, …). */
  readonly options: Readonly<Record<string, OptionValue>>;
  /** Solo-only perks the duck has unlocked (decision O8). Always empty in multiplayer. */
  readonly perks: readonly string[];
  /** The local player's best score, for "new best" moments. */
  readonly best?: number;
}

/** Input-side capabilities a game may adapt its control scheme to (not its simulation). */
export interface InputCaps {
  /** Real key holds (Tier A). False means Tier B: holds are inferred and only one key repeats. */
  readonly releaseEvents: boolean;
  /** Mouse reports are on (clicks, drags and wheel). */
  readonly mouse: boolean;
  /** Plain pointer motion is reported too (1003 any-event tracking), so hover and mouse-look work. */
  readonly mouseMotion: boolean;
  /** Mouse events carry pixel positions (1016). */
  readonly mousePixels: boolean;
  /** Key events carry base-layout codes (kitty flag 4 or win32-input-mode). */
  readonly baseLayoutKeys: boolean;
  /**
   * Cell size in pixels when known, to turn pixel positions and deltas into sub-cell units. Cells are
   * assumed uniform: the host converts root pixels to view pixels by subtracting
   * `viewport.x × cellPx.width` (and the same for y).
   */
  readonly cellPx?: Size;
}

// ─── Control schemes (Tier B controls, decision D4; implemented in src/engine/input/schemes) ──────

/**
 * How a real-time game turns direction keys into movement. The player can switch between the schemes
 * a game offers; the default follows the terminal (`InputCaps.releaseEvents`):
 * - 'hold': move while a direction is held. Exact on Tier A; on Tier B holds are inferred from key
 *   repeat (a press moves for a short tap impulse, the repeats that follow keep it moving).
 * - 'latch': a tap starts moving that way until another direction, the same one again, or Stop.
 * - 'cruise': Up/Down taps change a speed level, Left/Right steer.
 * - 'turn': turn in place for grid movers: a tap faces a direction, a tap the way you face steps one
 *   cell, holding walks.
 */
export type ControlSchemeId = 'hold' | 'latch' | 'cruise' | 'turn';

/** Every control scheme, in the order Settings lists them. */
export const CONTROL_SCHEME_IDS: readonly ControlSchemeId[] = Object.freeze(['hold', 'latch', 'cruise', 'turn']);

/** Mouse as a control source for a real-time game (the raycaster's look, click-to-move). */
export interface MouseControlSpec {
  /**
   * Pointer motion turns the view (`ControlFrame.lookX/lookY`, angle units of fixed.ts). While such a
   * game is on screen the host asks for plain pointer motion, in pixels where the terminal can.
   * 'sideways': the view has no up and down, so an up-and-down stroke turns nothing, drift included.
   */
  readonly look?: 'sideways' | 'free';
  /** A left press (and drag) sets `ControlFrame.target`. */
  readonly clickToMove?: boolean;
}

/**
 * What a game declares about its controls (`GameModule.controls`). The direction actions must exist
 * in the game's keymap with `repeat: true`, so Tier B auto-repeat reaches the hold inference.
 */
export interface ControlsSpec {
  /** Schemes offered, at least one. */
  readonly schemes: readonly ControlSchemeId[];
  /** Preferred scheme on terminals without key releases (default: latch, turn, cruise, then the first offered). */
  readonly tierB?: ControlSchemeId;
  readonly actions: {
    readonly up: ActionId;
    readonly down: ActionId;
    readonly left: ActionId;
    readonly right: ActionId;
    /** Stops a latch or cruise. */
    readonly stop?: ActionId;
    /** Switches to the next offered scheme mid-game. */
    readonly cycle?: ActionId;
  };
  /** Cruise speed levels (default 0..3; a negative `min` allows reverse). */
  readonly cruise?: { readonly min: number; readonly max: number };
  readonly mouse?: MouseControlSpec;
  /**
   * The sentence that explains `scheme` in this game, when the default one does not fit (a mover
   * that never stops has no "tap again to stop"). `keys(action)` gives the legend of the keys bound
   * to an action. Return undefined to keep the default.
   */
  readonly help?: (scheme: ControlSchemeId, keys: (action: ActionId) => string) => string | undefined;
}

/** One step's control output, read by `sample()` as `ctx.controls` when the game declares `controls`. */
export interface ControlFrame {
  readonly scheme: ControlSchemeId;
  /** Holds are inferred from key repeat (Tier B). */
  readonly inferred: boolean;
  /** Movement this step, each axis -1, 0 or 1 (+y is down): hold, latch, and turn while walking. */
  readonly moveX: -1 | 0 | 1;
  readonly moveY: -1 | 0 | 1;
  /** The way the mover faces: the last direction pressed (turn: what turn-in-place set). */
  readonly facing: 'up' | 'down' | 'left' | 'right';
  /** Turn: step one cell this step (a tap toward the facing). */
  readonly advance: boolean;
  /** Cruise: the speed level, within `ControlsSpec.cruise`; 0 for other schemes. */
  readonly speed: number;
  /** Cruise: steering this step, -1 left, 0 or 1 right. */
  readonly steer: -1 | 0 | 1;
  /** Mouse look this step in angle units (ANGLE_UNITS per turn), clamped per step; integers. */
  readonly lookX: number;
  readonly lookY: number;
  /** Click-to-move: a target set this step, in view cells. */
  readonly target?: { readonly x: number; readonly y: number };
  /**
   * Directions freshly tapped since the last step, in every scheme: a press, never an auto-repeat,
   * also on terminals without key releases (where `steer` stays on while a press may still turn out
   * to be a hold). For games that act once per tap, like a relative turn.
   */
  readonly taps?: readonly ControlFrame['facing'][];
  /**
   * `ControlsSpec.actions.stop` was pressed since the last step, after the `taps` of the same step.
   * A game that keeps a latch of its own reads it here and not from `pressed`: a tap may be confirmed
   * a moment after its press, and a stop that did not wait for it would come first.
   */
  readonly stopped?: true;
}

/** An input together with the seat that produced it. */
export interface SeatInput<I> {
  /** Seat index in `GameOpts.seats`. */
  readonly player: number;
  readonly input: I;
}

/**
 * What `input` and `sample` get besides the event: the game's ActionTracker (keymap.ts) seen from
 * the game. `isHeld`, `pressed` and `released` answer by action, after user remaps.
 */
export interface InputCtx extends ActionState {
  /** The local player's seat (one local player per computer, DECISIONS.md O5). */
  readonly player: number;
  /** The last completed sim step: -1 before the first step, then `steps - 1`. */
  readonly frame: number;
  /** Engine-clock ms. For input-side timing only (double taps); never copy it into state yourself. */
  readonly now: number;
  /** The game's viewport size. Mouse coordinates in events are already relative to it. */
  readonly view: Size;
  /** Actions this event triggered under the game's keymap; empty if none, and always empty in `sample`. */
  readonly actions: readonly ActionId[];
  /** Raw held-key state, by base-layout code. */
  readonly held: HeldKeys;
  /** The pointer relative to the view, with motion and wheel summed since the previous step. */
  readonly pointer: PointerState;
  readonly caps: InputCaps;
  /** This step's control output when the game declares `controls` (set by the host's controls binding). */
  readonly controls?: ControlFrame;
  /**
   * How many times play has been interrupted (pause menu, focus loss, session jump, too small) since
   * the session started. A change between steps means the player was away: the controls binding then
   * drops holds, latches and cruise speed, so nothing moves by itself on resume. A host that leaves it
   * out gets a sampling-gap guess instead.
   */
  readonly pauses?: number;
}

/**
 * A legal move offered to an AI provider (report 04 §0.3): the model picks one by `id`, so it can
 * never make an illegal move, and the engine score keeps a sane fallback.
 */
export interface Candidate<I> {
  /** Short stable id the model answers with ('e2e4', 'c3', 'lob-left'). */
  readonly id: string;
  /** Human- and model-readable description ('Knight to f3'). */
  readonly label: string;
  /** Engine evaluation for the player to move; higher is better. */
  readonly score: number;
  /** The input to apply when this candidate is chosen. */
  readonly input: I;
}

/** Binary encoding of inputs, for LAN packets and replays (strict, fixed-size where possible). */
export interface InputCodec<I> {
  /** Bytes per input when fixed (e.g. 1 for a button mask); 0 when variable. */
  readonly size: number;
  /**
   * The input meaning "nothing pressed". Rollback predicts it for a peer before its first input
   * arrives, lockstep pads with it, and pause is sent as an input rather than a side channel.
   */
  readonly neutral: I;
  /** Writes `input` at `offset` and returns the bytes written. */
  encode(input: I, out: DataView, offset: number): number;
  /** Reads an input at `offset`. Must range-check everything: peers are untrusted (report 05 §4.12). */
  decode(src: DataView, offset: number): { readonly input: I; readonly size: number };
}

/** JSON-safe data, for Continue-shelf saves. */
export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/**
 * What every draw call gets besides its surface: things a game may use for looks only, never for
 * simulation.
 */
export interface DrawCtx {
  /**
   * Engine-clock ms of this frame, for purely cosmetic animation (a pulsing title, water shimmer).
   * Never feeds back into state; two renders of the same state may differ only through it.
   */
  readonly timeMs: number;
  /** The active theme's tokens, already chosen for the colour depth (theme.ts). */
  readonly theme: ThemeTokens;
  /** The player asked for reduced motion: skip shake, flashes and parallax; keep the game readable. */
  readonly reducedMotion: boolean;
}

/** What `render` gets. */
export interface RenderCtx extends DrawCtx {
  /** Time since the last step as a fraction of a step, in [0, 1), for interpolating motion. */
  readonly alpha: number;
  /** The last completed step: -1 before the first step (a title or ready screen), then `steps - 1`. */
  readonly frame: number;
  /** The local player's seat, so a versus game can draw "you" (and flip the board). */
  readonly player: number;
  /** The match's mode ('attract' in picker previews: hide HUD prompts like "Press Space"). */
  readonly mode: GameOpts['mode'];
  /** The match's seats (`GameOpts.seats`), so a versus game can draw the opponent's name. */
  readonly seats?: readonly SeatInfo[];
  /**
   * What the game's own quit key (a keymap binding of the host action 'game.quit', `q`) does here, so
   * cards label it honestly: 'end' (default) leaves the game at once (`sudocade play`); 'menu' opens the
   * host's pause menu (the hub, whose Exit game keeps the run).
   */
  readonly quitKey?: 'end' | 'menu';
  /**
   * The host's pause menu is drawn over this frame. Leave out your own cards, banners and prompts
   * (ready, pause, game over): the menu covers the middle of the view and anything of yours around
   * it would peek out under the dim.
   */
  readonly menuOpen?: boolean;
  /**
   * What the opponent says (contracts/talk.ts). Only in a match against a bot or a provider, and only
   * when the player wants it: draw it where your layout has room, and never let anything move for it.
   */
  readonly talk?: TalkView;
  /**
   * The player's own duck, across from the opponent's picture. There is one whenever there is a
   * `talk`: draw the two so that they face each other over the game (engine/util/talk-bubble.ts).
   */
  readonly me?: OwnTalkView;
}

/** A running attract-mode demo created by a 'custom' DemoSpec. */
export interface DemoRun {
  /** Advances one demo frame (at the demo's fps). */
  step(): void;
  /** Draws the current frame into the preview view. */
  draw(view: Surface, ctx: DrawCtx): void;
  /** True when the loop should end early (the runner restarts with the next seed). */
  readonly finished?: boolean;
}

/** Timing shared by animated demos (report 03 §4.4). */
export interface DemoTiming {
  /** 3–5 seeds; each loop uses the next one. */
  readonly seeds: readonly number[];
  /**
   * Preview rate, 8–15 fps (default 12). Step plus draw must stay under 2 ms: a demo that goes over
   * on 6 of the last 24 frames (after 3 warm-up frames) falls back to its title card for good and is
   * reported to the hub (lowering the fps would not make each frame cheaper).
   */
  readonly fps?: number;
  /** Loop length, 20–30 s (default 25 000 ms); the first 3 s should be a scripted highlight. */
  readonly loopMs?: number;
}

/** One recorded input of a 'replay' demo. */
export interface DemoInput<I> {
  /** Step the input applies at, counted from 0 for the recording. */
  readonly frame: number;
  readonly player: number;
  readonly input: I;
}

/** A scripted run: a seed and the inputs to apply (a real high-score run, a fighter combo reel). */
export interface DemoRecording<I> {
  readonly seed: number;
  readonly inputs: readonly DemoInput<I>[];
  /** Options for `init` (default: the game's defaults). */
  readonly options?: Readonly<Record<string, OptionValue>>;
}

/**
 * Attract mode for the picker preview (report 03 §4.4). It is always the game's own renderer, never
 * separate art; it is muted, runs at the demo fps, and pauses when the hub is unfocused.
 * - 'bot': `init` (mode 'attract', bots in every seat) → `bot` → `step` → `render`. Steps run at
 *   `meta.simHz` in game time; the preview draws at the demo fps, running several steps per draw.
 * - 'replay': `init` with each recording's seed, then its inputs at their frames. Deterministic, so
 *   the first seconds can be a scripted highlight; needs no bot. Every seat is a 'remote' seat with
 *   bots off, so nothing is added on top of the recording. Recordings break when `simAbi` changes,
 *   which the replay tests catch.
 * - 'custom': the game builds its own demo loop.
 * - 'static': title card only. Reduced motion shows the title card for every game.
 * The title card is `titleCard()` when the game has one, else the host draws the title and icon.
 * Preview views can be smaller than `meta.minCols × meta.minRows`: demos and title cards must draw
 * something sensible into any size (the "make it bigger" card is only for live sessions).
 */
export type DemoSpec<I = unknown> =
  | ({ readonly kind: 'bot'; readonly level?: BotLevel; readonly options?: Readonly<Record<string, OptionValue>> } & DemoTiming)
  | ({ readonly kind: 'replay'; readonly recordings: readonly DemoRecording<I>[] } & Omit<DemoTiming, 'seeds'>)
  | ({ readonly kind: 'custom'; create(size: Size, seed: number): DemoRun } & DemoTiming)
  | { readonly kind: 'static' };

/** How a match or run ended. */
export type GameOutcome = 'win' | 'loss' | 'draw' | 'complete' | 'abandoned';

/** The end of a match or run. Progression turns it into XP (0 score = 0 XP, risk R15). */
export interface GameResultEvent {
  readonly type: 'result';
  /**
   * From the **local player's** point of view ('win' means the local seat won). A `winner` naming
   * another seat overrides a stray 'win', and `scores[player]` is preferred for XP when present.
   */
  readonly outcome: GameOutcome;
  /** Winning seat, for versus games. */
  readonly winner?: number;
  /** Final score per seat (index = player). */
  readonly scores?: readonly number[];
  /** Counters for achievements and dailies ('splats', 'lines'). */
  readonly stats?: Readonly<Record<string, number>>;
  /**
   * A job inside a run that goes on (a story mission of an open world). It is booked like any other
   * result, but the run is not over: the hub keeps calling the game paused, not ended, when the
   * player leaves it, and its next result belongs to the same play.
   */
  readonly continues?: true;
}

/**
 * Something a step produced that the outside world should hear about. This is how games make sound:
 * they never hold an AudioPort, so a muted preview, a headless test and a replay need no audio stub.
 */
export type GameEvent =
  /** Play a sound (semantic cues only). Options as in `CueOptions`: volume 0..1, pan -1..1, pitch in semitones. */
  | { readonly type: 'cue'; readonly cue: CueId; readonly volume?: number; readonly pan?: number; readonly pitch?: number }
  /** Change the game's music, or stop it with null. */
  | { readonly type: 'music'; readonly track: MusicTrackId | null }
  /** A seat's score changed (for HUDs outside the view and LAN score streams). */
  | { readonly type: 'score'; readonly player: number; readonly score: number }
  /** A counter moved (dailies, achievements). */
  | { readonly type: 'stat'; readonly key: string; readonly delta: number }
  /** An achievement was unlocked, or progressed when `progress` (0..1) is given. */
  | { readonly type: 'achievement'; readonly id: string; readonly progress?: number }
  /**
   * A seat passed its personal best mid-run (`GameOpts.best`), once per run, so the hub can celebrate
   * at the moment it happens. The final best still comes from the result's score.
   */
  | { readonly type: 'best'; readonly player: number; readonly score: number; readonly previous: number }
  | GameResultEvent;

/** A bound on one number of a result, for `AchievementRule` 'ends' (both ends inclusive). */
export interface StatBound {
  /** A key of the result's `stats`, or RESULT_SCORE / RESULT_AGAINST. A result without it never matches. */
  readonly stat: string;
  readonly min?: number;
  readonly max?: number;
}

/** `StatBound.stat` for the local player's own final score (`scores[player]`). */
export const RESULT_SCORE = '@score';
/** `StatBound.stat` for the best final score among the other seats. */
export const RESULT_AGAINST = '@against';

/**
 * A rule the hub evaluates over the events a game emits anyway, so an achievement needs no code in
 * the simulation (and no `simAbi` bump). Goals are whole numbers of 1 or more.
 * - 'total': the lifetime sum of a `stat` event key.
 * - 'run': the most of one `stat` key in a single run: the sum of that run's `stat` events, or the
 *   number of that name in its result, whichever is more.
 * - 'score': a score the local player reached (`score` events and the final score).
 * - 'ends': runs that came to their end: any of them, or only wins or draws; against the built-in
 *   bot at one `level` (only for games that take the level from the hub's seat, never for a level
 *   picked inside the game); `where` every bound holds for the result.
 * - 'streak': wins in a row. A loss or a draw ends it.
 * - 'days': different days with a finished run.
 *
 * `stat` events carry no seat: use only keys that count what the local player did.
 */
export type AchievementRule =
  | { readonly kind: 'total'; readonly stat: string; readonly goal: number }
  | { readonly kind: 'run'; readonly stat: string; readonly goal: number }
  | { readonly kind: 'score'; readonly goal: number }
  | { readonly kind: 'ends'; readonly goal: number; readonly outcome?: 'win' | 'draw'; readonly level?: BotLevel; readonly where?: readonly StatBound[] }
  | { readonly kind: 'streak'; readonly goal: number }
  | { readonly kind: 'days'; readonly goal: number };

/**
 * A game-specific achievement: plain data. It unlocks when the game emits its `achievement` event,
 * when the hub finds its `rule` met, or whichever comes first for one that has both (the rule must
 * then mean the same thing: it lets the hub show progress and credit runs from before).
 */
export interface AchievementSpec {
  /** Unique within the game; stored as `<gameId>/<id>`. */
  readonly id: string;
  readonly title: string;
  /** One plain line that says exactly what to do. */
  readonly description: string;
  /** What it is worth (default bronze). */
  readonly medal?: 'bronze' | 'silver' | 'gold';
  /** Hidden until unlocked. */
  readonly hidden?: boolean;
  /** The one line a hidden one shows while it is locked. */
  readonly tease?: string;
  readonly rule?: AchievementRule;
  /**
   * The game's event counts only when that run's result is a win for the local player: for a game
   * that emits the event for whichever seat earned it (events carry no seat).
   */
  readonly onWin?: boolean;
}

/** How a game reports what happened. */
export interface GameEvents<S> {
  /**
   * Returns the events the last `step` produced and clears them from `state`. Events live in `S`
   * (so snapshots and rollback carry them); the host calls `drain` after **every** step, re-simulated
   * ones included, and tags each event with that step's frame. With rollback the host plays a cue
   * at once only the first time a (frame, cue) pair appears, so a re-simulation never plays it twice,
   * and it applies score, stat, achievement and result events only once their frame is confirmed by
   * both peers. Draining must not change anything else in `state`.
   */
  drain(state: S): readonly GameEvent[];
  /** Achievements the game can award. */
  readonly achievements?: readonly AchievementSpec[];
  /** Cues the game may emit, so the audio engine can pre-render them. */
  readonly cues?: readonly CueId[];
  /**
   * The kit or hub cue to play for each of the game's own namespaced cues (`cloud-hopper/hop` →
   * 'sfx.jump') while the audio engine has no patch for it. The host passes it along as
   * `CueOptions.fallback`.
   */
  readonly cueFallbacks?: Readonly<Record<string, KitCueId | HubCueId>>;
  /**
   * Base XP for a result before the hub's curve, caps and diminishing returns (default: from score).
   * `player` is the local seat, for versus games whose results are neutral (`outcome: 'win'` with
   * the winning seat in `winner`).
   */
  xpFor?(result: GameResultEvent, player?: number): number;
}

/**
 * Largest snapshot a game may produce. Snapshots travel as one reliable LAN message on reconnects and
 * desync recovery (report 05 §4.11 caps those at 64 KiB), and rollback keeps a ring of about 12.
 */
export const MAX_SNAPSHOT_BYTES = 64 * 1024;

/** One key of a screen that is not play (`GameModule.screenKeys`). */
export interface ScreenKey {
  /** An action of the game's keymap: its chip names the key, remapped or not. */
  readonly action: ActionId;
  /** What it does on this screen: 'Start', 'Choose'. */
  readonly label: string;
}

/**
 * An engine game. `S` is its state, `I` its input type. Optional members unlock features: `bot` for
 * vs-AI and 'bot' demos, `candidates` + `publicState` for Claude/Codex opponents, `codec` +
 * `snapshot`/`restore` (+ `hash`) for lockstep and rollback, `serialize`/`deserialize` for the
 * Continue shelf.
 */
export interface GameModule<S, I> {
  readonly meta: GameMeta;
  /** The game's actions and default bindings (context `game:<id>`); feeds the hint bar and remaps. */
  readonly keymap?: Keymap;
  /**
   * The keys of the screen that is open, where they do something else than in play: a setup card, a
   * menu, the end of a match. For the key bar of `sudocade <game>`, which shows these in place of the
   * play keys. Undefined while the play keys work. Called for every frame: return a constant.
   */
  screenKeys?(state: S): readonly ScreenKey[] | undefined;
  /** Control schemes for a real-time game (Tier B controls); the host then fills `InputCtx.controls`. */
  readonly controls?: ControlsSpec;
  /**
   * Lines describing the active control scheme, for the host's pause and help screens. Set by the
   * controls binding (`bindControls`); games leave it out.
   */
  readonly controlsHelp?: () => readonly string[];
  /**
   * Switches to the next control scheme. Set by the controls binding; the host calls it when the
   * scheme's cycle key is pressed while its pause menu is open (the menu lists that key).
   */
  readonly controlsCycle?: () => void;

  /** A fresh match. Deterministic in `(seed, opts)`. */
  init(seed: number, opts: GameOpts): S;
  /**
   * Advances one fixed step. `inputs` are the inputs applied this step, each tagged with its seat,
   * in a deterministic order (by seat, then arrival); the host has already dropped nulls. For
   * lockstep and rollback games there is exactly one input per seat, sorted by seat, taken from
   * `sample`. `frame` counts steps from 0 (use it, never a clock, for timers inside the state).
   */
  step(state: S, inputs: readonly SeatInput<I>[], frame: number): void;
  /**
   * Draws the state into `view` (see RenderCtx for interpolation, theme and cosmetic time). Must not
   * change the state, and must draw every cell it owns each call (the view is not cleared for it).
   */
  render(state: S, view: Surface, ctx: RenderCtx): void;
  /**
   * Maps a key, mouse or paste event to an input, or null to ignore it. Focus, resize and visibility
   * are handled by the host (pause, viewport) and never arrive here.
   */
  input(ev: InputEvent, ctx: InputCtx): I | null;
  /**
   * Called for the local seat before every step to turn held state into an input (continuous
   * movement, charge, mouse-look from `ctx.pointer`). `ctx.pressed()` catches taps that started and
   * ended between two steps. Lockstep and rollback games produce all of their input here and must
   * return an input every step (`codec.neutral` when nothing is held): null would leave the peer
   * waiting. The host calls the tracker's `endStep()` right after.
   */
  sample?(ctx: InputCtx): I | null;
  /** True when nothing will change without input, so the host may stop ticking (CPU ≈ 0). */
  idle?(state: S): boolean;
  /**
   * Solo games only: the viewport changed size mid-match (sidebar toggled, window resized). Never
   * called in netplay sessions, where the simulation must not depend on window size.
   */
  onViewport?(state: S, size: Size): void;

  /**
   * The local AI's input for `player`, or null for none this step. Must not modify `state`; its
   * randomness comes from the host-owned `rng`, so a bot standing in on both LAN peers stays in sync.
   */
  bot?(state: S, player: number, level: BotLevel, rng: Rng): I | null;
  /** Legal moves for an AI provider (turn-based and blind-commit games only; never real-time). */
  candidates?(state: S, player: number): readonly Candidate<I>[];
  /**
   * What `player` may know of the state, as compact text for an AI provider's prompt (a board
   * diagram, the visible hand, the score). Must leave out hidden information (the opponent's hand,
   * the deck order): it is sent to a model.
   */
  publicState?(state: S, player: number): string;
  /**
   * What the opponent in `seat` has to say now, for the speech bubble (contracts/talk.ts). Worked out
   * from the state alone, like `render`, and called for every frame: keep what costs time. It must
   * not tell what `seat` still keeps from the player.
   */
  talk?(state: S, seat: number): TalkCue | undefined;
  /**
   * For a game whose seats have speech bubbles of their own, where talk is part of the match: the
   * input that puts a provider's own words in the bubble of its seat, right after its move. The host
   * then draws no other bubble for them. Null when nothing is left of the text.
   */
  readonly quip?: { readonly maxChars: number; input(text: string): I | null };
  /** Binary input encoding for LAN and replays. */
  readonly codec?: InputCodec<I>;

  /**
   * Compact binary copy of the whole state (RNG and pending events included), for rollback, sync
   * tests, reconnects and desync dumps. Rules:
   * - Self-contained and canonical: equal states give equal bytes on every machine (fixed field
   *   order, little-endian, no `JSON.stringify` of objects with insertion-ordered keys).
   * - At most MAX_SNAPSHOT_BYTES. It is called every step under rollback, so keep it allocation-light.
   * - Valid only for the same `meta.simAbi`.
   */
  snapshot?(state: S): Uint8Array;
  /**
   * Rebuilds a state from `snapshot` output. The bytes may come from a LAN peer: range-check every
   * field and throw on anything malformed (report 05 §4.12); never trust a length prefix.
   */
  restore?(bytes: Uint8Array): S;
  /**
   * 32-bit hash for desync detection (compared every 60 frames in lockstep, every confirmed frame in
   * rollback sync tests). Optional: the host uses `hash32(snapshot(state))` when it is missing, so
   * only games with a cheaper exact hash define it.
   */
  hash?(state: S): number;

  /** A save for the Continue shelf, or null when the game cannot be suspended right now. */
  serialize?(state: S): JsonValue | null;
  /** Rebuilds a state from `serialize` output of the same `meta.saveVersion`. */
  deserialize?(data: JsonValue): S;

  /** Attract-mode preview. */
  readonly demo: DemoSpec<I>;
  /**
   * Draws the game's title card (the static preview and the first frame before a demo starts). When
   * missing, the host draws `meta.title` and `meta.icon` in the game's accent.
   */
  titleCard?(view: Surface, ctx: DrawCtx): void;
  /** Sound, score, stat, achievement and result events. */
  readonly events?: GameEvents<S>;
}

/**
 * A game module whose state and input types are not known statically (the catalog holds many).
 * `any` is deliberate: `GameModule` is invariant in `S` and `I`, so `unknown` would reject every
 * concrete game; the host only ever passes a module's own values back to it.
 */
export type AnyGameModule = GameModule<any, any>;

/**
 * A catalog entry: enough to list, filter and route a game without loading its code. `meta` comes
 * from the game's own `meta.ts` (a tiny module with no imports beyond contracts), so the picker can
 * show cards, tiers and modes for every game while only the selected one is loaded. The catalog and
 * plugin loader check that the loaded module's `meta.id` equals `meta.id` here.
 */
export interface GameCatalogEntry {
  readonly meta: GameMeta;
  /** Loads the module (a dynamic import, so `sudocade --help` never pays for game code). */
  load(): Promise<AnyGameModule>;
  /**
   * Loads the game's LAN spec, for a game that plays over LAN (`meta.net` says which model): for
   * 'turn' a `NetTurnSpec`, for 'commit-reveal' a `NetChoiceSpec`, for a game with secrets a
   * `NetSecretSpec` (all in src/net/games), typed structurally by the game. The hub's LAN code checks its shape and builds the game's network seat from it; no list to edit elsewhere.
   */
  loadNet?(): Promise<unknown>;
}

/** Identity helper that lets TypeScript infer `S` and `I` from a module literal. */
export function defineGame<S, I>(module: GameModule<S, I>): GameModule<S, I> {
  return module;
}

const GAME_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Problems with a game's metadata, as readable sentences (empty when valid). */
export function validateGameMeta(meta: GameMeta): string[] {
  const problems: string[] = [];
  const int = (v: number): boolean => Number.isInteger(v);
  if (!GAME_ID.test(meta.id) || meta.id.length > 32) problems.push(`id "${meta.id}" must be kebab-case, at most 32 characters`);
  if (meta.title.trim() === '') problems.push('title is empty');
  if (!int(meta.players.min) || meta.players.min < 1) problems.push('players.min must be an integer ≥ 1');
  if (!int(meta.players.max) || meta.players.max < meta.players.min) problems.push('players.max must be an integer ≥ players.min');
  if (meta.modes.length === 0) problems.push('modes is empty');
  if ((meta.modes.includes('vs-ai') || meta.modes.includes('lan')) && meta.players.max < 2) problems.push('vs-ai and lan modes need players.max ≥ 2');
  if (meta.modes.includes('lan') && meta.net === 'local') problems.push("lan mode needs a net class other than 'local'");
  if (!int(meta.simHz) || meta.simHz < 1 || meta.simHz > 240) problems.push('simHz must be an integer in 1..240');
  if (!int(meta.minCols) || meta.minCols < 1 || !int(meta.minRows) || meta.minRows < 1) problems.push('minCols and minRows must be integers ≥ 1');
  if (meta.simAbi.trim() === '') problems.push('simAbi is empty');
  if (!int(meta.saveVersion) || meta.saveVersion < 1) problems.push('saveVersion must be an integer ≥ 1');
  if (meta.minTier === 'D' && meta.pacing !== 'turn-based') problems.push("minTier 'D' is only for turn-based games");
  if (meta.minTier === 'D' && meta.needsReleaseEvents) problems.push("minTier 'D' cannot need release events");
  if (meta.icon !== undefined && !/^[\x21-\x7e][\x20-\x7e]?$/.test(meta.icon.g0)) problems.push('icon.g0 must be one or two printable ASCII characters');
  return problems;
}

/** Problems with a whole module: metadata plus the optional members each feature needs. */
export function validateGame(module: AnyGameModule): string[] {
  const m = module;
  const problems = validateGameMeta(m.meta);
  const has = (k: keyof AnyGameModule): boolean => m[k] !== undefined;
  const demo: DemoSpec<unknown> = m.demo;
  if (demo.kind === 'bot' && !has('bot')) problems.push("a 'bot' demo needs bot()");
  if ((demo.kind === 'bot' || demo.kind === 'custom') && demo.seeds.length === 0) problems.push('demo.seeds is empty');
  if (demo.kind === 'replay' && demo.recordings.length === 0) problems.push('demo.recordings is empty');
  if (m.meta.modes.includes('vs-ai') && !has('bot')) problems.push('vs-ai mode needs bot()');
  if (has('candidates') !== has('publicState')) problems.push('candidates() and publicState() come together');
  if (has('candidates') && m.meta.pacing !== 'turn-based') problems.push('candidates() is for turn-based games only');
  if (has('snapshot') !== has('restore')) problems.push('snapshot() and restore() come together');
  if (has('serialize') !== has('deserialize')) problems.push('serialize() and deserialize() come together');
  if (m.meta.net === 'lockstep' || m.meta.net === 'rollback') {
    for (const k of ['codec', 'sample', 'snapshot', 'restore'] as const) {
      if (!has(k)) problems.push(`${m.meta.net} netcode needs ${k}`);
    }
  }
  problems.push(...validateAchievements(m.events?.achievements ?? []));
  return problems;
}

const ACHIEVEMENT_ID = /^[a-z0-9]+(?:[-/][a-z0-9]+)*$/;

/** Problems in a game's achievements (unique ids, texts, whole goals, bounds that bound), or an empty list. */
export function validateAchievements(specs: readonly AchievementSpec[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const spec of specs) {
    const name = `achievement "${spec.id}"`;
    if (!ACHIEVEMENT_ID.test(spec.id) || spec.id.length > 64) problems.push(`${name}: the id must be kebab-case, at most 64 characters`);
    if (seen.has(spec.id)) problems.push(`${name}: the id is used twice`);
    seen.add(spec.id);
    if (spec.title.trim() === '' || spec.description.trim() === '') problems.push(`${name}: the title and the description must say something`);
    const rule = spec.rule;
    if (rule === undefined) continue;
    if (!Number.isSafeInteger(rule.goal) || rule.goal < 1) problems.push(`${name}: the goal must be a whole number of 1 or more`);
    if ((rule.kind === 'total' || rule.kind === 'run') && rule.stat === '') problems.push(`${name}: the rule names no stat`);
    if (rule.kind === 'ends') {
      for (const b of rule.where ?? []) if (b.stat === '' || (b.min === undefined && b.max === undefined)) problems.push(`${name}: a bound needs a stat and a min or a max`);
    }
  }
  return problems;
}
