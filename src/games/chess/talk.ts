/**
 * What there is to say about a chess game (`GameModule.talk`): worked out from the state for the seat
 * that talks. The host picks one of the lines and times it (engine/app/talk.ts).
 *
 * Every line must be true of the board in front of the player, so each belongs to a fact: a piece was
 * taken, the king is in check, or a small search (four plies, a few milliseconds, once per move) says
 * that the last move was strong, or gave something away. Jokes about its own thinking are free.
 *
 * "You" is the player, "I" the seat that talks. Lines stay under 60 characters: three lines of the
 * narrowest usual bubble.
 */

import type { TalkCue, TalkMood } from '../../engine/contracts/index.js';
import { AGAIN, BAD_MOVE, GOOD_MOVE, GREET, THINKING, YOUR_TURN } from '../../engine/util/talk-lines.js';
import { FLAG_CASTLE, KING, PAWN, PIECE_NAME, QUEEN, capturedBy, legalMoves, materialBalance, moveFlags, movePromo, moveTo, type Position, type Side } from './logic.js';
import { SIM_HZ, clockOn, positionOf, sideOf, turnSeat, type ChessGame, type EndReason } from './module-state.js';
import { MATE, isMateScore, mateIn, searchKey, searchNow, type SearchSpec } from './search.js';

// ─── The lines ───────────────────────────────────────────────────────────────────────────────────

/** `{piece}`: what was taken. `{n}`: moves until mate. `{mine}`, `{yours}`: games won. `{lead}`: pawns ahead. */
export const CHESS_LINES = Object.freeze({
  greet: [
    'Fresh board, clean slate. May the best mind win.',
    "They say I play a mean Sicilian. Let's find out.",
    'Pieces polished. Your agent can wait.',
    'Sixteen pieces each. What could go wrong?',
    ...GREET,
  ],
  greetAgain: AGAIN,

  iTake: ['Yoink. That {piece} is mine now.', "I'll take that {piece}, thanks.", 'Your {piece} looked lonely.', 'Nom. One {piece}, to go.', 'Collecting {piece}s, as one does.', 'Your {piece} says goodbye.', 'One {piece} for my shelf.', 'Mine. I mean… nice {piece}.'],
  iTakeQueen: ['Your queen! I will treat her like royalty.', 'The queen? For me? You should not have.', 'I took your queen. Do we still say hello?'],
  gift: ['Was that {piece} a gift? Thank you!', 'A free {piece}? And it is not even my birthday.', 'I checked twice. That {piece} really was free.', 'Thank you kindly! What a lovely {piece}.'],
  youTake: ['Hey, I needed that {piece}!', 'Ouch. My poor {piece}.', 'Fine, keep the {piece}. For now.', 'Okay, that {piece} stung.', 'That {piece} had a family.', 'My {piece}! We grew up together.', 'Take good care of that {piece}.', 'I was using that {piece}.'],
  youTakeQueen: ['My queen! I need to lie down.', 'Not the queen! Anyone but the queen!', 'Without a queen. It is quiet here now.'],
  poisoned: ['Are you sure that {piece} was free?', 'Enjoy the {piece}. I baked something in it.', 'That {piece} comes with a bill.'],
  trade: ['A trade. Fair is fair.', 'Even swap. My {piece} says no hard feelings.', 'One for one. I can live with that.'],
  tradeBack: ['A trade. Fair is fair.', 'And I take back. We are even.', 'One for one. I can live with that.'],

  iCheck: ['Check! Mind your king.', 'Check. Your king looks nervous.', 'Knock knock. Check.', 'Check! Where will your king hide?', 'Check. Just checking.', 'Ding dong. Check for your king.', 'Check! I have waited all day to say that.'],
  youCheck: ['Check?! Rude.', 'Whoa, personal space!', 'My king is fine. Totally fine.', 'Check… noted. Plotting revenge.', 'My king was sitting there!', 'Check? He only just made tea.', 'Everybody stay calm. Especially my king.'],

  iCastle: ['Tucking my king in for the night.', 'Castle time. Safety first.', 'King to the bunker.', 'My king has a new home. Nice view, thick walls.'],
  youCastle: ['Castling? Sensible.', 'Safe king, happy king.', 'Hiding already? Smart.', 'Nice castle. I will bring a ladder.'],
  iPromote: ['Look at my pawn go! All grown up.', 'From humble pawn to royalty.', 'My pawn got the job!', 'Promotion! It started so small.'],
  youPromote: ['Promotion! Look at that pawn go.', 'I should have stopped that pawn. Noted.', 'That was a pawn a moment ago!', 'Your pawn got promoted. I got a headache.'],

  mating: ['I see a forced mate. Sorry!', 'Mate in {n}. I can feel it.', 'This is where it ends, friend.', 'Mate in {n}. I counted on my feathers.'],
  doomed: ['Oh. I do not like where this is going.', 'Hm. I have seen better days.', "You see it too, don't you?", 'Is it warm in here, or is it my king?'],
  blunder: [...BAD_MOVE, 'Bold. Very bold.', 'You are too kind. Really.'],
  strong: ['Oh. That was strong.', 'Hey, that hurt my evaluation!', 'Okay, okay, you can play.', 'Well. I did not plan for that.', 'Ow. That is a really good move.', 'Who taught you that? Asking for revenge.', 'That was excellent. I hate it.'],
  best: [...GOOD_MOVE, 'Good move. I checked.', "I'd have played that too. Great minds.", 'The very move I was hoping you would miss.', 'Really good. Write that one down.'],

  calmYou: ['Mm-hm. As I expected. Sort of.', 'I see what you are doing. I think.', 'Noted.', 'So that is how it is going to be.', 'Okay, okay, I see you.', 'My king just raised an eyebrow.', 'The pieces are talking about this one.', 'You have a plan. I can smell it.'],
  calmMe: ['There. I feel good about that one.', 'Part of a plan. I will not say which part.', 'My king thinks he is in charge. Let him.', 'Quiet move. Loud idea.', 'Do not read too much into it. Or do.', 'That one is called the Flying Duck. I made it up.'],
  queensOff: ['No queens left. Just us and the small people.', 'Both queens gone. It got quiet in here.'],
  endgame: ['Endgame. Every pawn dreams of a crown now.', 'So few pieces. I can hear my king walk.'],
  ahead: ['I am {lead} points up. Not that I count. I count.', 'I like my side of the board.', 'Things look rather good from over here.'],
  behind: ['You are {lead} points up. This is fine.', 'I am letting you win. Obviously.', 'I have you right where you want me.'],
  myPawn: ['One of my pawns has big plans.', 'Do not look at my pawn. Nothing to see.'],
  yourPawn: ['That pawn of yours makes me nervous.', 'Somebody stop that pawn. Oh. That is my job.'],
  seen: ['Have we not been here before?', 'This position again? I still like it.'],
  dancing: ['We are dancing. The fifty-move rule is watching.', 'No captures for ages. How polite we are.'],
  lowClock: ['Tick tock. That is your clock, not mine.', 'Your clock looks thirsty.'],

  iMate: ['Checkmate! Good game. Want a rematch?', 'And that is mate. Good fight!', 'Checkmate. Robots: {mine}.', 'Checkmate. You made me work for it.', "Checkmate! I'd do a dance if I had room."],
  youMate: ['Checkmate?! Brilliant. Well played!', 'You got me. Hats off.', 'Mated by a human. I need a minute.', 'Humans: {yours}. Me: plotting revenge.', 'Wow. Checkmate. Again? Please?'],
  youResign: ['A noble exit. Good fight!', 'I accept. My heart was pounding, honestly.', 'Resigned? I would have worried a while longer.'],
  iResign: ['I know when I am beaten. Well played!', 'My king asked to go home. You win.'],
  yourTime: ['Out of time! The clock did it, not me.', 'Your clock blinked first. Good game!'],
  myTime: ['My clock! I was thinking so beautifully.', 'Out of time. I blame the futures.'],
  stalemate: ['Stalemate! No moves, no winner, no words.', 'Stalemate of the minds.', 'Nowhere to go. We call that a draw.'],
  repetition: ['Three times the same. Even I noticed. Draw!', 'We could do this all day. Draw?', 'Déjà vu, twice. A draw!'],
  fifty: ['Fifty quiet moves. Peace it is.', 'Nobody took anything for fifty moves. A draw!'],
  insufficient: ['Not enough pieces left to be mean. Draw!', 'Peace treaty signed. By everyone left.'],

  undo: ["Take-back granted. I'm generous.", 'Rewinding time… done.', 'Fine, try that again.', 'Undo? I saw nothing.', 'My memory is very short. Conveniently.', 'Of course. Pretend I looked away.'],
} satisfies Record<string, readonly string[]>);

const L = CHESS_LINES;

/** The first moves everybody knows by name, by the moves so far. Only said about the move that makes it. */
export const OPENINGS: Readonly<Record<string, string>> = Object.freeze({
  e4: 'e4. A classic. I respect a classic.',
  d4: 'd4. Solid. Like a good pond.',
  c4: 'The English. Tea first?',
  Nf3: 'Knight first. Keeping secrets, I see.',
  f4: 'f4! Somebody woke up brave.',
  b3: 'b3. Sneaky. I like sneaky.',
  g4: 'g4?! You chose chaos today.',
  a4: 'a4. The rook wants a window.',
  h4: 'h4. The scenic route.',
  'e4 c5': 'The Sicilian. This will get spicy.',
  'e4 e6': 'The French. Shall I bring the bread?',
  'e4 c6': 'The Caro-Kann. A very sturdy umbrella.',
  'e4 d5': 'The Scandinavian. Straight to the point.',
  'e4 e5 Nf3 Nc6 Bb5': 'The Spanish. Five hundred years old and still rude.',
  'e4 e5 Nf3 Nc6 Bc4': 'The Italian. Buon appetito.',
  'e4 e5 f4': "The King's Gambit! How romantic.",
  'd4 d5 c4': "The Queen's Gambit. I saw the show.",
  'd4 Nf6 c4 g6': "Aiming at a King's Indian? Fancy.",
  'd4 f5': 'The Dutch. Mind the wind.',
});

/** Thinking lines with chess in them, besides the ones for any game. */
const CHESS_THINKING: readonly string[] = [
  '{n} knight moves. All of them L-shaped.',
  'What if the bishop… no. {n} other ideas.',
  'I win in {n} futures. I counted twice.',
  'The rook wants to go straight. He always does.',
  '{n} lines read. The villain is always a pawn.',
];
const THINK_LINES: readonly string[] = Object.freeze([...THINKING, ...CHESS_THINKING]);
/** Defending text: in check there is something to defend. */
const THINK_CHECK: readonly string[] = Object.freeze(['Finding my king a chair. {n} chairs tried.', 'Defending. {n} ways out of here.', '{n} escapes. Some with dignity.', 'Nobody panic. {n} plans and counting.', ...THINKING.slice(0, 3)]);
const THINK_FORCED: readonly string[] = Object.freeze(['I have one move. I am still thinking about it.', 'One legal move. Let me sleep on it.', 'Only one move. The suspense is all yours.']);

// ─── What the search says ────────────────────────────────────────────────────────────────────────

/** Four plies are enough to see a piece hang and a mate in two. A few milliseconds, once per move. */
const JUDGE: SearchSpec = Object.freeze({ maxDepth: 4, budget: 10_000 });
/** Centipawns a move must give away, or win, to be talked about. */
const BIG_SWING = 180;
const STRONG_SWING = 120;
/** A move this close to the best one is as good as it. */
const AS_GOOD = 15;
/** Below this the game was lost anyway, and no move gives it away any more. */
const LOST = -700;

interface Judged {
  /** For the side to move, in centipawns. */
  readonly score: number;
  readonly best: number;
}
const KEEP = 8;
const judged = new Map<string, Judged>();

/** The position as the search sees it (kept for the last few). */
function judge(pos: Position, deeper = 2): Judged {
  const key = searchKey(pos);
  let hit = judged.get(key);
  if (hit === undefined) {
    const legal = legalMoves(pos);
    if (legal.length === 0) hit = { score: pos.inCheck() ? -MATE : 0, best: 0 };
    else if (legal.length === 1 && deeper > 0) {
      // The search does not look past an only move (there is nothing to choose), but a mate may wait there.
      const next = pos.clone();
      next.make(legal[0]!);
      const { score } = judge(next, deeper - 1);
      hit = { score: -score + (isMateScore(score) ? Math.sign(score) : 0), best: legal[0]! };
    } else {
      const r = searchNow(pos, JUDGE)!;
      hit = { score: r.score, best: r.depth > 0 ? r.move : 0 };
    }
    judged.set(key, hit);
    if (judged.size > KEEP) judged.delete(judged.keys().next().value!);
  }
  return hit;
}

/** A mate counts like a queen or two: enough to call a move big, no more. */
const clamp = (score: number): number => Math.max(-1500, Math.min(1500, score));

/** What the move between two positions gave away: the first judged by who made it, the second by the other. */
const given = (before: Judged, after: Judged): number => (before.score <= LOST ? 0 : clamp(before.score) + clamp(after.score));

// ─── The cue ─────────────────────────────────────────────────────────────────────────────────────

interface Kept {
  readonly key: string;
  readonly cue: TalkCue;
}
/** The cue of the position a match stands at: asked for in every frame, worked out once per move. */
const CUES_OF = new WeakMap<ChessGame, Kept>();

/** `GameModule.talk`. */
export function chessTalk(state: ChessGame, seat: number): TalkCue | undefined {
  if (state.phase === 'setup' || (seat !== 0 && seat !== 1)) return undefined;
  const key = `${seat}/${state.game}/${state.moves.length}/${state.phase}/${state.fen}`;
  const kept = CUES_OF.get(state);
  if (kept?.key === key) return kept.cue;
  const cue = state.phase === 'over' ? endCue(state, seat) : playCue(state, seat);
  CUES_OF.set(state, { key, cue });
  return cue;
}

function endCue(state: ChessGame, seat: number): TalkCue {
  const won = state.winner === seat;
  const mood: TalkMood = state.winner < 0 ? 'draw' : won ? 'win' : 'loss';
  const by: Readonly<Record<EndReason, readonly string[]>> = {
    checkmate: won ? L.iMate : L.youMate,
    resign: won ? L.youResign : L.iResign,
    time: won ? L.yourTime : L.myTime,
    stalemate: L.stalemate,
    repetition: L.repetition,
    fifty: L.fifty,
    insufficient: L.insufficient,
  };
  const words = { mine: String(state.tally[seat]), yours: String(state.tally[1 - seat]) };
  return { id: `${state.game}:end`, mood, big: true, lines: by[state.reason ?? 'stalemate'], words };
}

function playCue(state: ChessGame, seat: number): TalkCue {
  const id = `${state.game}:${state.moves.length}`;
  const mine = turnSeat(state) === seat;
  const n = state.legal.length;
  // More to choose from means more futures; a real opponent takes ten seconds, which is millions.
  const thinking = mine ? { lines: state.check ? THINK_CHECK : n === 1 ? THINK_FORCED : THINK_LINES, from: n * 29, pace: n * 20_000 } : undefined;
  const said = state.moves.length === 0 ? greeting(state) : mine ? yourMove(state, seat) : myMove(state, seat);
  return { id, again: L.undo, ...said, ...(thinking === undefined ? {} : { thinking }) };
}

type Said = Pick<TalkCue, 'mood' | 'lines' | 'words' | 'big'>;

function greeting(state: ChessGame): Said {
  if (state.game === 0) return { mood: 'greet', big: true, lines: L.greet };
  return { mood: 'greet', big: true, lines: L.greetAgain, words: { round: String(state.game + 1) } };
}

/** The last move and the positions before it. */
function lastPly(state: ChessGame): { readonly move: number; readonly now: Position; readonly before: Position; readonly taken: number; readonly castled: boolean; readonly named: string | undefined } {
  const now = positionOf(state);
  const before = now.clone();
  before.unmake();
  const move = state.moves[state.moves.length - 1]!;
  return { move, now, before, taken: Math.abs(capturedBy(before, move)), castled: (moveFlags(move) & FLAG_CASTLE) !== 0, named: OPENINGS[state.sans.join(' ')] };
}

/** The player has moved, and it is the talker's turn. */
function yourMove(state: ChessGame, seat: number): Said {
  const { move, now, before, taken, castled, named } = lastPly(state);
  const words = { piece: PIECE_NAME[taken] ?? '' };
  const after = judge(now);
  const chance = judge(before);
  /** What the move gave away, against the best one there was. */
  const lost = given(chance, after);
  if (state.check) return { mood: 'threatened', big: true, lines: L.youCheck };
  if (movePromo(move) !== 0) return { mood: 'threatened', big: true, lines: L.youPromote };
  if (taken !== 0) {
    if (lost >= BIG_SWING) return { mood: 'blunder', big: true, lines: L.poisoned, words };
    if (taken === QUEEN && !retaken(state)) return { mood: 'lost', big: true, lines: L.youTakeQueen };
    if (retaken(state)) return { mood: 'lost', lines: L.trade, words };
    return { mood: 'lost', big: taken !== PAWN, lines: L.youTake, words };
  }
  if (lost >= BIG_SWING) return { mood: 'blunder', big: true, lines: L.blunder };
  if (isMateScore(after.score) && after.score < 0) return { mood: 'threatened', big: true, lines: L.doomed };
  if (state.moves.length >= 2 && lost <= STRONG_SWING / 2) {
    const mineThen = before.clone();
    mineThen.unmake();
    // The talker's own view of the game fell since it last chose: the player found something.
    if (clamp(judge(mineThen).score) - clamp(after.score) >= STRONG_SWING) return { mood: 'strong', big: true, lines: L.strong };
  }
  if (named !== undefined) return { mood: 'calm', big: true, lines: [named] };
  if (castled) return { mood: 'calm', big: true, lines: L.youCastle };
  // Nobody is praised for the only sensible move, or for the first ones out of a book.
  if (state.moves.length > 6 && (chance.best === move || lost <= AS_GOOD) && legalMoves(before).length >= 12) return { mood: 'strong', lines: L.best };
  return { mood: 'calm', ...withFacts(state, seat, now, L.calmYou) };
}

/** The talker has moved, and now it waits for the player. */
function myMove(state: ChessGame, seat: number): Said {
  const { move, now, before, taken, castled, named } = lastPly(state);
  const words = { piece: PIECE_NAME[taken] ?? '' };
  const after = judge(now);
  if (isMateScore(after.score) && after.score < 0 && mateIn(after.score) <= 2) return { mood: 'threat', big: true, lines: L.mating, words: { n: String(mateIn(after.score)) } };
  if (taken !== 0 && taken !== PAWN && state.moves.length >= 2 && !retaken(state) && taken !== QUEEN) {
    const yours = before.clone();
    yours.unmake();
    // A gift: the player's last move is what lost it, and taking it was right.
    if (given(judge(yours), judge(before)) >= BIG_SWING && given(judge(before), after) < STRONG_SWING) return { mood: 'took', big: true, lines: L.gift, words };
  }
  if (state.check) return { mood: 'threat', big: true, lines: L.iCheck };
  if (movePromo(move) !== 0) return { mood: 'threat', big: true, lines: L.iPromote };
  if (taken === QUEEN && !retaken(state)) return { mood: 'took', big: true, lines: L.iTakeQueen };
  if (taken !== 0) return retaken(state) ? { mood: 'took', lines: L.tradeBack } : { mood: 'took', big: taken !== PAWN, lines: L.iTake, words };
  if (castled) return { mood: 'calm', big: true, lines: L.iCastle };
  if (named !== undefined) return { mood: 'calm', lines: [named] };
  return { mood: 'calm', ...withFacts(state, seat, now, [...L.calmMe, ...YOUR_TURN]) };
}

/** The last move took back on the square where the move before it had taken a piece worth as much. */
function retaken(state: ChessGame): boolean {
  if (state.moves.length < 2) return false;
  const pos = positionOf(state).clone();
  const last = state.moves[state.moves.length - 1]!;
  const prev = state.moves[state.moves.length - 2]!;
  pos.unmake();
  const now = Math.abs(capturedBy(pos, last));
  pos.unmake();
  const then = Math.abs(capturedBy(pos, prev));
  return moveTo(last) === moveTo(prev) && then !== 0 && worth(now) === worth(then);
}
const worth = (piece: number): number => [0, 1, 3, 3, 5, 9, 0][piece] ?? 0;

/** Small talk, with what can be said about this very board first in line. */
function withFacts(state: ChessGame, seat: number, pos: Position, small: readonly string[]): Pick<TalkCue, 'lines' | 'words'> {
  const side = sideOf(state, seat);
  const lead = materialBalance(pos) * side;
  const facts: string[] = [];
  if (pos.repetitions() > 0) facts.push(...L.seen);
  if (pos.half >= 40) facts.push(...L.dancing);
  if (clockOn(state) && state.remaining[1 - seat]! < 30 * SIM_HZ && state.remaining[seat]! > state.remaining[1 - seat]!) facts.push(...L.lowClock);
  if (pawnNear(pos, side)) facts.push(...L.myPawn);
  if (pawnNear(pos, -side as Side)) facts.push(...L.yourPawn);
  if (Math.abs(lead) >= 3) facts.push(...(lead > 0 ? L.ahead : L.behind));
  const men = pos.b.filter((p) => p !== 0 && Math.abs(p) !== PAWN && Math.abs(p) !== KING);
  if (men.length <= 4) facts.push(...L.endgame);
  else if (!men.some((p) => Math.abs(p) === QUEEN)) facts.push(...L.queensOff);
  // Every other move, so that a long endgame is not about its endgame only.
  const use = facts.length > 0 && (state.moves.length >> 1) % 2 === 0 ? facts : small;
  return { lines: use, words: { lead: String(Math.abs(lead)) } };
}

/** A pawn of `side` one step from the last rank. */
function pawnNear(pos: Position, side: Side): boolean {
  const row = side === 1 ? 1 : 6;
  for (let f = 0; f < 8; f++) if (pos.b[row * 8 + f] === PAWN * side) return true;
  return false;
}
