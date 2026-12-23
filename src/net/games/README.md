# Playing a game with a friend

A match of an engine game runs the game's **own** rules on both computers and is drawn on the
game's **own** screen. A game brings one small file, `src/games/<id>/module-net.ts`, and one word in
its catalog line; nothing in this folder or in the hub names a game.

| How the game is played | Spec | Screen | Session (`src/net/session`) | Games |
| --- | --- | --- | --- | --- |
| In turns | `NetTurnSpec` | `turn-screen.ts` | `turn.ts` | Tic-Tac-Toe, Four in a Row, Chess, Bread Lobbers |
| Everybody chooses at once | `NetChoiceSpec` | `choice-screen.ts` | `commit.ts` | Rock Paper Scissors, Splat Standoff, Pond Push |
| Each player has something to hide | `NetSecretSpec` | `secret-screen.ts` | `secrets.ts` | Quack Bluff, Hangman |
| Same seed, best result | `NetRaceSpec` | none yet (`race-seat.ts`) | `race.ts` | none |

## Two states

Every screen (`NetScreen`, `screen.ts`) keeps two copies of the game:

- the **confirmed** one moves only when both computers know a move. Its canonical `snapshot` is
  what gets hashed;
- the **drawn** one takes this player's cursor, runs at the game's tick rate and plays the confirmed
  moves one after the other, so everything looks as it does in a local game.

Nothing drawn can reach the hash. When a move has played out, the two snapshots must be equal; if
they are not, the picture is replaced and `stats.corrected` goes up. Tests expect 0.

A result is reported once, from the confirmed state, when the picture has shown the end and the host
has said that the match is finished.

## What holds for every game

- This computer's player is `'local'`, the friend `'remote'`, with their names (`seatsOfLink`). No
  bot and no model provider has a seat, and nothing a friend's computer sends can reach one.
- All bytes from the other computer are untrusted: sizes are bounded, decoding is strict, and a move
  the rules do not allow never gets into the state.
- A match that ends early (gave up, left, out of time, the two games differ) reports no game result.
- While the match is held nothing is played and no clock runs; the time that was left is kept
  (`src/net/session/stage.ts`). Pauses, silence and coming back are the table's business
  (`src/net/session/host.ts`).
- The host says how a match ends. Every session is the guest's witness (`MatchLink.witness`): an end that
  does not fit this computer's own game or clock stops the match with no winner.

**In turns.** The host is the referee: seat, turn, length and `candidates()` (or the spec's `legal`)
are checked; after 8 wrong moves the sender is out. A hash is compared after every move; a guest
that differs gets the host's snapshot, at most twice.

**At once.** A choice is sent as a hash and opened when everybody has chosen, so neither computer
can read the other's early. With the choice goes a hash of the state it was made in. The next round
opens, and its clock runs, with the last choice: no screen has to have drawn anything. A choice made while
the picture still plays the last round is not taken, so what is shown as locked is always in.

**With secrets.** Neither computer, the host included, ever holds the other's secret, so their
states are not the same: `snapshot` is the part both may know. A game goes in deals:

1. both seal their secret (a hash with a random nonce), and only then send each other a random salt;
2. chance comes from both: a player's `seed` is a hash of its secret and the other's salt. It could
   not be chosen, and the other computer cannot work it out;
3. a player acts; if the act asks something, the other computer answers from its secret;
4. when the deal is over both secrets are opened, checked against the seals, and `honest` checks
   them against everything that was said. A lie ends the match without a result.

What this cannot do: a player who is losing can leave rather than open. That counts as leaving.

## Adding a game

1. Write `src/games/<id>/module-net.ts` with one of the specs, typed structurally: a game folder
   imports no network code. The interfaces say what each part has to do. The parts that need thought:
   - `start(state, { round, … })`: past any setup card, straight to the board. `round` goes up with
     every match at a table; let who starts go round with it;
   - `snapshot(state)`: the rules' state only. No animation counters, no cursor, no secret;
   - `restore(bytes)` (turns): throws on every position the game cannot reach;
   - `cosmetic` (turns), or whatever leaves the snapshot alone (the other two): stays on this screen;
   - `netAbi`: a new one whenever the bytes or their meaning change.
2. In `src/games/catalog.ts` add `loadNet: () => import('./<id>/module-net.js').then((m) => m.SPEC)`
   to the game's line. `meta.net` must be `'turn'`, `'commit-reveal'` or `'host-secret'`. A spec with
   a `secret` is played with secrets whatever the class says (Quack Bluff is `'turn'`).
3. `turn-games.test.ts`, `choice-games.test.ts` and `secret-games.test.ts` find the game in the
   catalog or in their list. They play it to the end on a clean and a hostile link, cut the
   connection, and send forged moves, hashes and garbage. Add a test beside the spec for what is
   special to the game.
4. Add it to `GAMES` in `scripts/gate/net-lan-engine.mts` and look at the pictures.

The table then offers the game, and its own page offers "Play a friend" when there is one.

## Real-time games

Wake Riders and Beak Brawl (`'rollback'`) and Splash Arena (`'lockstep'`) are not here. The seam for
them is `RealtimeMatchSeam` in `src/net/session/models.ts`; the hub does not drive it yet.
