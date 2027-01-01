/**
 * The table: the two who play. The talker turns what a game says happened (`GameModule.talk`) into what
 * the opponent says in its speech bubble (`RenderCtx.talk`); the player's duck sits across from it
 * (`RenderCtx.me`) and says what the player picks in the quick chat, and a friend on the Wi-Fi does the
 * same from their side. One for `sudocade <game>` and the hub alike.
 *
 * It picks the line, types it out, lets the number climb while the opponent thinks, and says when the
 * next frame is needed. It is told what happened and never asked for anything: no move waits for it,
 * and nothing it does reaches the state, a save or the network. So it may use a clock and
 * `Math.random`, which a game may not.
 *
 * Not everything gets a line. Silence is part of the character: an opponent who has something to say
 * about every pawn is soon not read any more.
 */

import type { DuckFace, EmoteId, GameOpts, SeatInfo, TalkCue, TalkMood, TalkView } from '../contracts/index.js';
import type { SessionTalk } from '../game/index.js';
import { ENOUGH, quickSay, type QuickSay } from '../util/quick-says.js';

/** Characters typed in a second. */
const TYPE_CPS = 55;
/** Between two frames while a line is typed. */
const TYPE_FRAME_MS = 33;
/** The picture moves this long after a line begins (a blink, a hop); then all stands still. */
export const TALK_MOTION_MS = 1500;
const MOTION_FRAME_MS = 70;
/** A quick opponent does not "think": nothing is said about it before this. */
export const THINK_AFTER_MS = 1200;
/** Each thinking line stays this long. */
export const THINK_LINE_MS = 4000;
/** The number changes this often: fast enough to look busy, slow enough to be read (and cheap to send). */
const COUNT_MS = 120;
/** A finished line can be read at least this long before another one, or silence, takes its place. */
export const READ_MS = 2400;

/** What to say when a saved match goes on: the last move is old news by then. */
const BACK_LINES: readonly string[] = [
  'Welcome back. I kept your seat warm.',
  'There you are. I touched nothing. Promise.',
  'Where were we? Ah, yes. I remember all of it.',
  'You came back! I was only practising a little.',
];

/** What a person said stays this long once it is out. */
export const SAID_MS = 4500;
/** A bot answers after this: it has to look as if it had heard. */
export const ANSWER_MS = 1100;
/** Said more often than this many times in `CHATTER_MS`, the rest is let pass (here and on the friend's screen). */
const CHATTER = 5;
const CHATTER_MS = 12_000;
/**
 * Between two things said. Not between two things heard: words can bunch up on the way, and what the
 * friend's side let through is not lost here for that.
 */
const SAY_GAP_MS = 600;

const OVER: ReadonlySet<TalkMood> = new Set(['win', 'loss', 'draw']);

export interface TalkerOptions {
  readonly seat: number;
  /** The name on screen. */
  readonly name: string;
  /** The provider's id, or 'local' for the built-in bot. */
  readonly who: string;
  /** The match goes on from a save. */
  readonly resumed?: boolean;
  /** Whether the player likes it to talk, asked for every frame (default: yes). */
  readonly on?: () => boolean;
  /** Tests make it predictable. */
  readonly random?: () => number;
}

export interface Talker extends SessionTalk {
  /** The player said something with the quick chat: it answers in a moment. */
  hear(said: QuickSay, now: number): void;
  /** The provider's own words about the move it just chose (already cleaned): said when that move is on the board. */
  say(text: string): void;
}

/** The line that is out. */
interface Line {
  /** With the words filled in; `{n}` is still in it for a thinking line. */
  readonly text: string;
  readonly mood: TalkMood;
  readonly thinking: boolean;
  readonly startedAt: number;
  readonly emote?: EmoteId;
}

/**
 * The seat that talks in a match, or undefined where nobody does: against another person, in a demo,
 * alone. With several opponents it is the provider, or else the first bot.
 */
export function talkingSeat(opts: Pick<GameOpts, 'mode' | 'seats'>): (SeatInfo & { readonly seat: number }) | undefined {
  if (opts.mode === 'attract' || opts.mode === 'lan') return undefined;
  if (opts.seats.some((s) => s.kind === 'remote') || !opts.seats.some((s) => s.kind === 'local')) return undefined;
  let at = opts.seats.findIndex((s) => s.kind === 'provider');
  if (at < 0) at = opts.seats.findIndex((s) => s.kind === 'bot');
  return at < 0 ? undefined : { ...opts.seats[at]!, seat: at };
}

/** The talker of a match, or undefined where nobody talks (`talkingSeat`). */
export function talkerFor(opts: Pick<GameOpts, 'mode' | 'seats'>, more: Pick<TalkerOptions, 'resumed' | 'random' | 'on'> = {}): Talker | undefined {
  const who = talkingSeat(opts);
  if (who === undefined) return undefined;
  return createTalker({ ...more, seat: who.seat, name: who.name, who: who.provider ?? 'local' });
}

export function createTalker(options: TalkerOptions): Talker {
  const random = options.random ?? Math.random;
  /** When each line was last used, counted in lines said. */
  const used = new Map<string, number>();
  let said = 0;

  /** The ids of this match so far, oldest first; the last is the current one. */
  let ids: string[] = [];
  let resumed = options.resumed === true;
  let line: Line | undefined;
  /** The provider's own words, waiting for its move. */
  let own: string | undefined;
  /** Moments let pass since something was said. */
  let quiet = 0;
  /** The moment has passed: the line goes once it could be read. */
  let stale = false;
  /** Since when the opponent has been deciding. */
  let waitingSince: number | undefined;
  let cue: TalkCue | undefined;
  let still = false;
  /** What it will answer, and when. */
  let answer: { readonly text: string; readonly mood: TalkMood; readonly at: number; readonly emote?: EmoteId } | undefined;
  /** When it was last spoken to, oldest first. */
  let heard: number[] = [];

  /** A line that was not used lately: one never used, else one of the longest unused. */
  const pick = (lines: readonly string[]): string => {
    const fresh = lines.filter((l) => !used.has(l));
    let from = fresh;
    if (fresh.length === 0) {
      from = [...lines].sort((a, b) => used.get(a)! - used.get(b)!);
      from = from.slice(0, Math.max(1, Math.floor(from.length / 2)));
    }
    const chosen = from[Math.min(from.length - 1, Math.floor(random() * from.length))]!;
    used.set(chosen, ++said);
    return chosen;
  };

  const start = (text: string, mood: TalkMood, now: number, thinking = false, emote?: EmoteId): void => {
    line = { text, mood, thinking, startedAt: now, ...(emote !== undefined ? { emote } : {}) };
    stale = false;
    if (!thinking) quiet = 0;
  };

  /** What to say about a new moment; undefined lets it pass. */
  const choose = (next: TalkCue): string | undefined => {
    const before = ids.lastIndexOf(next.id);
    const words = own;
    own = undefined;
    if (before >= 0) {
      // Back to an earlier moment. What came after it can happen again, and is new when it does.
      ids.length = before + 1;
      return next.again !== undefined && next.again.length > 0 ? fill(pick(next.again), next.words) : undefined;
    }
    ids.push(next.id);
    if (resumed && ids.length === 1 && next.mood !== 'greet' && !OVER.has(next.mood)) return pick(BACK_LINES);
    if (words !== undefined) return words;
    if (next.lines.length === 0) return undefined;
    if (next.big !== true && random() >= chance(next.mood, quiet)) return undefined;
    return fill(pick(next.lines), next.words);
  };

  /** The number of a wait, at `at`. It only climbs: it depends on nothing but the time. */
  const count = (at: number): number => {
    const t = cue?.thinking;
    if (t === undefined || waitingSince === undefined) return 0;
    const s = Math.max(0, Math.floor((at - waitingSince) / COUNT_MS) * COUNT_MS) / 1000;
    return Math.floor(t.from + t.pace * s ** 1.5);
  };

  const textAt = (l: Line, now: number): string => (l.thinking ? l.text.replace('{n}', grouped(count(still ? l.startedAt : now))) : l.text);
  const typedAt = (l: Line, now: number): number => (still ? l.text.length : Math.min(l.text.length, 1 + Math.floor(((now - l.startedAt) * TYPE_CPS) / 1000)));
  /** When the line is out and could be read. */
  const readAt = (l: Line): number => l.startedAt + (still ? 0 : (l.text.length * 1000) / TYPE_CPS) + READ_MS;
  /** When the next thinking line is due. */
  const thinkAt = (): number | undefined => {
    if (cue?.thinking === undefined || cue.thinking.lines.length === 0 || waitingSince === undefined) return undefined;
    if (line?.thinking === true) return line.startedAt + THINK_LINE_MS;
    return Math.max(waitingSince + THINK_AFTER_MS, line !== undefined ? readAt(line) : 0);
  };

  return {
    seat: options.seat,
    say(text) {
      const t = text.trim();
      own = t === '' ? undefined : t;
    },
    hear(what, now) {
      heard = [...heard.filter((at) => now - at < CHATTER_MS), now];
      if (heard.length > CHATTER) return;
      const at = now + ANSWER_MS;
      if (heard.length === CHATTER) answer = { text: pick(ENOUGH), mood: 'calm', at };
      else if (what.answerEmote !== undefined && random() < 0.4) answer = { text: EMOTE_WORDS[what.answerEmote], mood: 'calm', at, emote: what.answerEmote };
      else answer = { text: pick(what.answers), mood: what.mood ?? 'calm', at };
    },
    restart() {
      ids = [];
      resumed = false;
      line = undefined;
      answer = undefined;
      heard = [];
      own = undefined;
      quiet = 0;
      waitingSince = undefined;
      cue = undefined;
    },
    view(next, now, reducedMotion) {
      still = reducedMotion;
      const off = options.on?.() === false;
      if (next === undefined || off) {
        // Nobody at the table (a setup card), or somebody who may not speak: the picture stays then.
        line = undefined;
        cue = undefined;
        waitingSince = undefined;
        answer = undefined;
        if (next === undefined) return undefined;
        own = undefined;
        return { seat: options.seat, name: options.name, who: options.who, mood: 'calm', text: '', shown: 0, thinking: false, ageMs: 0 };
      }
      const isNew = next.id !== ids[ids.length - 1];
      // It waited for the player, and the player has moved: "Your move" is not true any more.
      const answered = cue !== undefined && cue.thinking === undefined && next.thinking !== undefined;
      cue = next;
      if (isNew) {
        waitingSince = undefined;
        const text = choose(next);
        if (text !== undefined) start(text, next.mood, now);
        else {
          quiet++;
          if (line?.thinking === true || (answered && line?.mood === 'calm')) line = undefined;
          else stale = true;
        }
      }
      if (next.thinking === undefined) {
        waitingSince = undefined;
        if (line?.thinking === true) line = undefined;
      } else waitingSince ??= now;
      if (answer !== undefined && now >= answer.at) {
        const a = answer;
        answer = undefined;
        start(a.text, a.mood, now, false, a.emote);
        stale = true;
      }
      const due = thinkAt();
      if (due !== undefined && now >= due) start(pick(next.thinking!.lines), 'calm', now, true);
      if (stale && line !== undefined && now >= readAt(line)) line = undefined;

      const text = line === undefined ? '' : textAt(line, now);
      // While a line is typed its length is that of the pattern: the number only fills in what is out.
      const typed = line === undefined ? 0 : typedAt(line, now);
      return {
        seat: options.seat,
        name: options.name,
        who: options.who,
        mood: line?.mood ?? 'calm',
        text,
        shown: line === undefined ? 0 : typed >= line.text.length ? text.length : Math.min(typed, text.length),
        thinking: line?.thinking ?? false,
        ageMs: line === undefined ? 0 : Math.max(0, now - line.startedAt),
        ...(line?.emote !== undefined ? { emote: line.emote } : {}),
      };
    },
    nextAt(now) {
      let at = Number.POSITIVE_INFINITY;
      if (line !== undefined) {
        if (!still) {
          const age = now - line.startedAt;
          if (typedAt(line, now) < line.text.length) at = now + TYPE_FRAME_MS;
          else if (line.thinking && line.text.includes('{n}')) at = now + COUNT_MS;
          else if (age < TALK_MOTION_MS) at = now + MOTION_FRAME_MS;
        }
        if (stale) at = Math.min(at, readAt(line));
      }
      const due = thinkAt();
      if (due !== undefined) at = Math.min(at, due);
      if (answer !== undefined) at = Math.min(at, answer.at);
      return at === Number.POSITIVE_INFINITY ? undefined : Math.max(at, now + 1);
    },
  };
}

// ─── People ──────────────────────────────────────────────────────────────────────────────────────

/** The words of each emote, for a bot that answers with one. */
const EMOTE_WORDS: Readonly<Record<EmoteId, string>> = { heart: 'Aww!', laugh: 'Ha ha!', wow: 'Wow!', cry: 'Nooo!', angry: 'Grrr!', sleep: 'Zzz…' };

/** What a moment is for the one across the table. */
const MIRROR: Readonly<Record<TalkMood, TalkMood>> = { greet: 'greet', calm: 'calm', took: 'lost', lost: 'took', threat: 'threatened', threatened: 'threat', strong: 'blunder', blunder: 'strong', win: 'loss', loss: 'win', draw: 'draw' };

interface SpeakerOptions {
  readonly seat: number;
  readonly name: string;
  readonly duck: () => DuckFace;
  /** The cue is told from the other side of the table. */
  readonly mirrored: boolean;
}

/** A person at the table: silent until they say something with the quick chat, and moved by how the match goes. */
function createSpeaker(options: SpeakerOptions) {
  let next: QuickSay | undefined;
  let line: { readonly say: QuickSay; readonly startedAt: number } | undefined;
  let mood: TalkMood = 'calm';
  let moodAt = Number.NEGATIVE_INFINITY;
  let still = false;
  const typed = (say: QuickSay, age: number): number => (still || say.emote !== undefined ? say.text.length : Math.min(say.text.length, 1 + Math.floor((age * TYPE_CPS) / 1000)));
  const endsAt = (l: NonNullable<typeof line>): number => l.startedAt + SAID_MS;

  return {
    say(what: QuickSay): void {
      next = what;
    },
    restart(): void {
      next = line = undefined;
      mood = 'calm';
      moodAt = Number.NEGATIVE_INFINITY;
    },
    view(cue: TalkCue | undefined, now: number, reducedMotion: boolean): TalkView {
      still = reducedMotion;
      if (next !== undefined) {
        line = { say: next, startedAt: now };
        next = undefined;
      }
      if (line !== undefined && now >= endsAt(line)) line = undefined;
      const felt = cue === undefined ? 'calm' : options.mirrored ? MIRROR[cue.mood] : cue.mood;
      if (felt !== mood) {
        mood = felt;
        moodAt = now;
      }
      const age = Math.max(0, now - (line?.startedAt ?? moodAt));
      return {
        seat: options.seat,
        name: options.name,
        who: 'you',
        duck: options.duck(),
        mood,
        text: line?.say.text ?? '',
        shown: line === undefined ? 0 : typed(line.say, age),
        thinking: false,
        ageMs: age,
        ...(line?.say.emote !== undefined ? { emote: line.say.emote } : {}),
      };
    },
    nextAt(now: number): number | undefined {
      if (next !== undefined) return now + 1;
      let at = line === undefined ? Number.POSITIVE_INFINITY : endsAt(line);
      if (!still) {
        const age = now - (line?.startedAt ?? moodAt);
        if (line !== undefined && typed(line.say, age) < line.say.text.length) at = Math.min(at, now + TYPE_FRAME_MS);
        else if ((line !== undefined || OVER.has(mood)) && age < TALK_MOTION_MS) at = Math.min(at, now + MOTION_FRAME_MS);
      }
      return at === Number.POSITIVE_INFINITY ? undefined : Math.max(at, now + 1);
    },
  };
}

/** Lets a person say so much and no more. */
function createChatter(most = CHATTER, gapMs = SAY_GAP_MS): (now: number) => boolean {
  let said: number[] = [];
  return (now) => {
    said = said.filter((at) => now - at < CHATTER_MS);
    if (said.length >= most || now - (said[said.length - 1] ?? Number.NEGATIVE_INFINITY) < gapMs) return false;
    said.push(now);
    return true;
  };
}

// ─── The table ───────────────────────────────────────────────────────────────────────────────────

export interface TableOptions extends Pick<TalkerOptions, 'resumed' | 'random' | 'on'> {
  /** The player's duck, asked for every frame (it may grow up during a match). */
  readonly duck?: () => DuckFace;
  /** What the picture shows as the key of the quick chat. */
  readonly key?: string;
  /** A match with a friend: their duck as far as it is known, and where the number of a quick say goes. */
  readonly friend?: { readonly duck: () => DuckFace | undefined; send(id: number): void };
}

/** The two who play: what the opponent says (a bot, a provider, or a friend) and the player's own duck. */
export interface Table extends SessionTalk {
  /** The provider's own words about the move it just chose (`Talker.say`). */
  say(text: string): void;
  /** The friend said something: the number of a `QUICK_SAYS` entry, from the network. False: not taken (unknown, or too much was said). */
  hear(id: number, now: number): boolean;
}

const NO_DUCK: DuckFace = Object.freeze({ stage: 'duckling' });

/** The table of a match, or undefined where there is nobody to talk to: alone, in a demo, two at one keyboard. */
export function tableFor(opts: Pick<GameOpts, 'mode' | 'seats'>, options: TableOptions = {}): Table | undefined {
  if (opts.mode === 'attract') return undefined;
  const local = opts.seats.findIndex((s) => s.kind === 'local');
  if (local < 0) return undefined;
  const { friend } = options;
  const them = friend === undefined ? -1 : opts.seats.findIndex((s) => s.kind === 'remote');
  const talker = them >= 0 ? undefined : talkerFor(opts, options);
  if (talker === undefined && them < 0) return undefined;
  const peer = them < 0 ? undefined : createSpeaker({ seat: them, name: opts.seats[them]!.name, duck: () => friend!.duck() ?? NO_DUCK, mirrored: false });
  const me = createSpeaker({ seat: local, name: opts.seats[local]!.name, duck: options.duck ?? (() => NO_DUCK), mirrored: true });
  let mayHear = createChatter(CHATTER + 1, 0);
  let maySay = createChatter();
  const other = (talker ?? peer)!;
  return {
    seat: talker?.seat ?? them,
    view: (cue, now, still) => (peer !== undefined && options.on?.() === false ? { ...peer.view(cue, now, still), text: '', shown: 0 } : other.view(cue, now, still)),
    nextAt(now) {
      const a = other.nextAt(now);
      const b = me.nextAt(now);
      return a === undefined ? b : b === undefined ? a : Math.min(a, b);
    },
    restart() {
      other.restart();
      me.restart();
      mayHear = createChatter(CHATTER + 1, 0);
      maySay = createChatter();
    },
    own: {
      seat: local,
      ...(options.key !== undefined ? { key: options.key } : {}),
      view: (cue, now, still) => me.view(cue, now, still),
      say(id, now) {
        const what = quickSay(id);
        if (what === undefined || !maySay(now)) return false;
        me.say(what);
        talker?.hear(what, now);
        friend?.send(id);
        return true;
      },
    },
    say: (text) => talker?.say(text),
    hear(id, now) {
      const what = quickSay(id);
      if (what === undefined || peer === undefined || !mayHear(now)) return false;
      peer.say(what);
      return true;
    },
  };
}

/** How likely a moment that is not big gets a line. Small ones get likelier the longer nothing was said. */
function chance(mood: TalkMood, quiet: number): number {
  return mood === 'calm' ? 0.2 + 0.1 * quiet : 0.7 + 0.1 * quiet;
}

function fill(text: string, words: Readonly<Record<string, string>> | undefined): string {
  return words === undefined ? text : text.replace(/\{(\w+)\}/g, (all, key: string) => words[key] ?? all);
}

/** 7214380 as "7,214,380". */
function grouped(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+$)/g, ',');
}
