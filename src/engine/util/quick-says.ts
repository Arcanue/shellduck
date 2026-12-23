/**
 * What a player can say with one key (the quick chat, engine/app/quick-chat.ts), and what a bot answers.
 *
 * A friend on the Wi-Fi is sent the number of an entry and nothing else (net/session): no text of
 * anybody's ever reaches the other screen. So the order is part of the protocol: add at the end, never
 * move or remove one.
 */

import type { EmoteId, TalkMood } from '../contracts/index.js';

export interface QuickSay {
  /** Its words. For an emote, what stands in for the picture where there is no room for it. */
  readonly text: string;
  readonly emote?: EmoteId;
  /** A bot's answers. */
  readonly answers: readonly string[];
  /** A picture a bot may answer with instead. */
  readonly answerEmote?: EmoteId;
  /** How a bot looks when it hears it. */
  readonly mood?: TalkMood;
}

const say = (text: string, answers: readonly string[], more: Omit<QuickSay, 'text' | 'answers'> = {}): QuickSay => Object.freeze({ text, answers: Object.freeze([...answers]), ...more });

export const QUICK_SAYS: readonly QuickSay[] = Object.freeze([
  say('Good luck!', ['You too! You will need it more.', 'Luck is for ducks. Thank you.', 'Thanks! May the best bird win.']),
  say('Nice move!', ['I know! I mean, thank you.', 'Stop it. Go on.', 'You noticed! I practised that one.'], { answerEmote: 'heart' }),
  say('Good game!', ['Good game! You made me sweat.', 'That was fun. Again soon?', 'A pleasure, as always.'], { answerEmote: 'heart' }),
  say('Oops!', ['I saw nothing. I saw everything.', 'It happens to the best. And to you.', 'No take-backs. Kidding. Maybe.'], { answerEmote: 'laugh' }),
  say('Let me think…', ['Take your time. I brought bread.', 'Think away. I will just stare.', 'No hurry. I am counting raindrops.']),
  say('Your turn!', ['I know, I know. Genius takes time.', 'Is it? Oh. It is.', 'Do not rush a duck.']),
  say('One more?', ['Always. Finish this one first.', 'You are on.', 'Yes. I never get tired. Literally.']),
  say('Quack!', ['Quack.', 'Quack? Quack!', 'Strong words.', 'My lawyer will hear about this.']),
  say('Love it!', ['Aww.', 'You are not so bad yourself.'], { emote: 'heart', answerEmote: 'heart' }),
  say('Ha ha!', ['What is so funny?', 'I do not get it. Ha. Ha.'], { emote: 'laugh', answerEmote: 'laugh' }),
  say('Wow!', ['I have my moments.', 'Impressed? Me too.'], { emote: 'wow', answerEmote: 'wow' }),
  say('Nooo!', ['There, there.', 'Would a crumb help?'], { emote: 'cry', answerEmote: 'cry' }),
  say('Grrr!', ['Deep breaths.', 'Ruffled feathers? Mine are fine.'], { emote: 'angry', answerEmote: 'laugh' }),
  say('Zzz…', ['Wake up! It is getting good.', 'Am I boring you?'], { emote: 'sleep', answerEmote: 'angry' }),
]);

/** Said too often in a row. */
export const ENOUGH: readonly string[] = Object.freeze(['You said that. Play!', 'I am trying to think here.', 'Less talk, more pond.']);

/** The entry a number means; undefined for one this build does not have. */
export const quickSay = (id: number): QuickSay | undefined => (Number.isInteger(id) ? QUICK_SAYS[id] : undefined);
