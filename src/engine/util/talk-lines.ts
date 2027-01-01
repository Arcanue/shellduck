/**
 * Lines that suit any opponent in any game of thought (`GameModule.talk`). A game adds its own; these
 * keep a long match from repeating itself. Short enough for three lines of a narrow bubble, plain and
 * kind, and true whatever the board looks like. The opponent says "I", the player is "you".
 *
 * `{mine}`, `{yours}` and `{round}` are filled by the game that uses the line (`TalkCue.words`):
 * rounds won by the opponent, by the player, and the round's number.
 */

/** The match begins. */
export const GREET: readonly string[] = Object.freeze([
  "Let's play! I have all day.",
  'Ready when you are. No pressure. Okay, a little pressure.',
  "Good luck! You'll need it. Kidding. Mostly.",
  'I warmed up on a rubber duck. It resigned.',
]);

/** The next round begins. */
export const AGAIN: readonly string[] = Object.freeze([
  'Again? I like you.',
  'Round {round}. I have learned nothing. Or have I?',
  'New round. I forgive everything. Almost.',
  'Back for more? Good. Me too.',
]);

/** While it decides. `{n}` is the number that climbs (`TalkThinking`). */
export const THINKING: readonly string[] = Object.freeze([
  'Considering {n} futures…',
  'Let me think… {n} ways this could go.',
  '{n} possibilities. Most of them rude.',
  '{n} positions seen. I like three.',
  '{n} futures checked. You sneeze in two of them.',
  'Give me a second. Or {n}.',
  'Shh. I am at {n} and I will lose count.',
  '{n} ideas so far. One of them is even good.',
  'Do ducks sweat? Asking for a friend.',
  'I had it. Wait. No. Yes.',
  'Ooh, tricky. {n} and counting.',
  'Not stuck. Thorough. {n} times thorough.',
]);

/** It has moved; now it waits for you. (Never "Your move": the game's own status line says that.) */
export const YOUR_TURN: readonly string[] = Object.freeze([
  'Over to you, champ.',
  'Tick tock…',
  'Take your time. I have plenty.',
  'I believe in you. Sort of.',
  'Go on. Surprise me.',
  'I am not nervous. You are nervous.',
]);

/** You played well. */
export const GOOD_MOVE: readonly string[] = Object.freeze(['Oh, nice move!', "Hey, that's actually clever.", 'Respect.', "Didn't see that one coming.", 'That is annoyingly correct.', 'Hm. No notes.']);

/** You did not. */
export const BAD_MOVE: readonly string[] = Object.freeze(['Hmm, are you sure about that?', "Bold choice. I'll allow it.", 'Interesting… very interesting.', 'Ooh. I think I see something…', 'Oh? Oh! Do not mind me.']);

export const WON: readonly string[] = Object.freeze(['Good game! Want a rematch?', "Victory! I'd do a dance if I had room.", "That one's mine. Run it back?", 'Robots: {mine}. Rematch?', 'I win! I will be unbearable about this.']);

export const LOST: readonly string[] = Object.freeze(['You got me! Well played.', 'Okay, you win this round. Respect.', 'Humans: {yours}. Me: plotting revenge.', 'Wow. Impressive. Again?', 'I demand a rematch. Politely.']);

export const DREW: readonly string[] = Object.freeze(['A draw! Evenly matched.', 'Stalemate of the minds.', 'Nobody wins, everybody wins.', 'Nobody blinked. A draw!']);

// ─── Games of so-many-in-a-row ───────────────────────────────────────────────────────────────────

/** You took the place it wanted to win on. */
export const YOU_BLOCK: readonly string[] = Object.freeze(['Hey, that was my spot!', 'I was just about to go there.', 'You saw that? Rats.', 'Blocked. I am proud of you and very cross.', 'So close. I could smell it.']);

/** It took the place you wanted to win on. */
export const I_BLOCK: readonly string[] = Object.freeze(['Not so fast.', 'Nope. That spot is taken. By me.', 'Did you think I was asleep?', 'Blocked! With love.', 'Saw it coming. From the pond.']);

/** It can win with its next move, and you did not stop it. */
export const DOOR_OPEN: readonly string[] = Object.freeze(['You left a door open.', 'Oh? Is that for me?', 'Are you sure? Really sure?', 'Psst. You missed something.']);

/** It had two ways to win, and you could only stop one. */
export const ONE_OF_TWO: readonly string[] = Object.freeze(['You blocked one. One.', 'Good try. There was another one.', 'The right idea. Half of it.']);

/** You can win with your next move. */
export const YOU_THREATEN: readonly string[] = Object.freeze(['I see it. I see it!', 'One more and I am toast.', 'Easy now. Put that move down.', 'That looks dangerous. For me.']);

/** You have two ways to win: it cannot stop both. */
export const YOU_FORK: readonly string[] = Object.freeze(['Two ways to win? That is just greedy.', 'I only have one move. That is rude.', 'Left or right. I lose either way. Bravo.']);

/** It can win with its next move. */
export const I_THREATEN: readonly string[] = Object.freeze(['One more and it is mine. Just saying.', 'Nothing to see here. Please look away.', 'Psst. You may want to stop me.', 'One move left. Then I will be unbearable.']);

/** It has two ways to win. */
export const I_FORK: readonly string[] = Object.freeze(['Two ways to win. Pick your favourite.', 'You can stop one of them. One.', 'I made you a puzzle. It has no answer.']);

// ─── The classic games ───────────────────────────────────────────────────────────────────────────

export type BanterMood = 'greet' | 'thinking' | 'goodMove' | 'badMove' | 'claudeWins' | 'humanWins' | 'draw' | 'taunt';

const BANTER: Readonly<Record<BanterMood, readonly string[]>> = {
  greet: GREET,
  thinking: ['Hmm, let me think…', 'Computing… (not really, just being dramatic)', 'Considering 14 million futures…', 'Interesting…', 'Ooh, tricky.'],
  goodMove: GOOD_MOVE,
  badMove: BAD_MOVE,
  claudeWins: WON.filter((l) => !l.includes('{')),
  humanWins: LOST.filter((l) => !l.includes('{')),
  draw: DREW,
  taunt: YOUR_TURN,
};

/**
 * A line for the classic games (`sudocade classic <id>`), which draw their own bubble and pick for
 * themselves; `claudeWins` is their name for "the opponent won". Engine games have `GameModule.talk`.
 */
export function banter(mood: BanterMood): string {
  const list = BANTER[mood];
  return list[Math.floor(Math.random() * list.length)]!;
}
