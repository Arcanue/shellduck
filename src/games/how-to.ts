/**
 * How to play each game: what it is about in one sentence, and the few keys that matter. The page is
 * read in five seconds, so other keys, pausing (Esc in every game) and the rules a game teaches by
 * itself stay out. how-to.test.ts checks that every key named here does something in the game.
 */

import type { HowTo } from '../hub/contracts/catalog.js';

const ARROWS = '←↑↓→';

export const HOW_TO: Readonly<Record<string, HowTo>> = Object.freeze({
  'cloud-hopper': { goal: 'Fly through the gaps between the spires.', keys: [['Space', 'Flap'], ['Click', 'Flap']] },
  snake: { goal: 'Eat, grow, and never bite your own tail.', keys: [[ARROWS, 'Steer'], ['Click', 'Go that way']] },
  'beak-brawl': { goal: 'Win two rounds. A brace in time turns a hit away.', keys: [['←→', 'Move'], ['↑', 'Jump'], ['F', 'Light'], ['G', 'Heavy'], ['H', 'Special'], ['T', 'Brace'], ['R', 'Throw']] },
  'wake-riders': { goal: 'Be the last rider afloat. Touch no wake.', keys: [[ARROWS, 'Steer'], ['Space', 'Boost'], ['C', 'Other controls']] },
  'token-muncher': { goal: 'Eat every token. With a Debugger, chase the bugs.', keys: [[ARROWS, 'Steer'], ['Click', 'Walk there']] },
  'byte-runner': { goal: 'Reach the portal. Stomp bugs, jump gaps.', keys: [['←→', 'Run'], ['Space', 'Jump, twice for higher'], ['↓', 'Drop down']] },
  'block-drop': { goal: 'Fill whole rows before the pond is full.', keys: [['←→', 'Move'], ['↑', 'Turn'], ['↓', 'Sink'], ['Space', 'Drop'], ['C', 'Pocket one for later']] },
  chess: { goal: 'Trap the other king.', keys: [[ARROWS, 'Move the cursor'], ['Enter', 'Pick up, put down'], ['Drag', 'Move a piece'], ['U', 'Take back'], ['T', 'Turn the board']] },
  'four-in-a-row': { goal: 'Line up four before the other side does.', keys: [['←→', 'Aim'], ['Enter', 'Drop'], ['Click', 'Drop there']] },
  'tic-tac-toe': { goal: 'Get three in a row.', keys: [[ARROWS, 'Move'], ['Enter', 'Place'], ['Click', 'Place there']] },
  sudoku: { goal: 'Every row, column and box holds 1 to 9 once.', keys: [[ARROWS, 'Move'], ['1–9', 'Fill'], ['N', 'Pencil marks'], ['U', 'Undo'], ['H', 'Hint']] },
  'merge-up': { goal: 'Slide equal tiles together, up to the golden one.', keys: [[ARROWS, 'Slide'], ['U', 'Undo once']] },
  'bug-sweeper': { goal: 'Open every tile that hides no bug.', keys: [[ARROWS, 'Move'], ['Space', 'Open'], ['F', 'Flag a bug'], ['Click', 'Open'], ['Right click', 'Flag a bug']] },
  rps: { goal: 'First to three. Both throw at once.', keys: [['R', 'Rock'], ['P', 'Paper'], ['S', 'Scissors']] },
  hangman: { goal: 'Guess the word before the balloons are gone.', keys: [['A–Z', 'Guess'], ['?', 'Hint'], ['Tab', 'Swap roles']] },
  'splat-standoff': { goal: 'Guess where they hide, and splat them first.', keys: [['←→', 'Pick a spot'], ['F', 'Shoot'], ['B', 'Brace'], ['R', 'Reload'], ['L', 'Lob'], ['Tab', 'Aim'], ['Enter', 'Lock in']] },
  featherstorm: { goal: 'Find the valve wheel and reach the way out.', keys: [['W', 'Walk'], ['A', 'Step left'], ['D', 'Step right'], ['Mouse', 'Look around'], ['Click', 'Fire'], ['E', 'Open, use'], ['M', 'Map']] },
  'puddleton-caper': { goal: 'Deliver the bread, and stay ahead of the geese.', keys: [[ARROWS, 'Drive, walk'], ['E', 'Get in, talk, use'], ['Space', 'Slide'], ['F', 'Boost'], ['H', 'Honk'], ['M', 'Map'], ['Tab', 'Jobs']] },
  'bread-lobbers': { goal: 'Knock the others into the pond.', keys: [['←→', 'Aim'], ['↑↓', 'Power'], ['Space', 'Throw'], ['1–6', 'Pick the bread'], ['A', 'Waddle left'], ['D', 'Waddle right'], ['Drag', 'Aim and throw']] },
  'quack-bluff': { goal: 'Bid on the hidden dice, or call the bluff.', keys: [['↑↓', 'How many'], ['←→', 'Which face'], ['Enter', 'Bid'], ['B', 'Call Bluff!'], ['E', 'Spot on']] },
  'pond-push': { goal: 'Be the last with a duck on the ice.', keys: [['Tab', 'Next duck'], ['←→', 'Turn'], ['↑↓', 'Push'], ['Enter', 'Lock in']] },
  'splash-arena': { goal: 'Be the last dry duck.', keys: [[ARROWS, 'Swim'], ['Space', 'Drop a Splash Seed'], ['E', 'Kick it']] },
  beamcatcher: { goal: 'Catch their beams, then throw them back.', keys: [['←→', 'Fly'], ['Space', 'Shield, catch beams'], ['F', 'Blast it all back'], ['C', 'Other controls']] },
});
