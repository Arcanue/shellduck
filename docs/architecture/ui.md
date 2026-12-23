# The hub's screens

How the hub looks, moves and answers keys. The code is `src/hub/app/ui` (the kit), `src/hub/app/scene`
(pictures) and `src/hub/app/screens` (one file per screen). `hub.md` covers everything behind it.

## The idea

A handheld console on a pond. It is a place, not a dashboard: every screen is a view of the same water,
at the time of day it is outside.

1. **One thing per screen.** A screen answers one question. If a second question turns up, it gets its
   own screen, one Enter away.
2. **One thing to press.** Every screen has one primary button and it has the focus when you arrive.
3. **The picture says it, words confirm it.** No paragraph on any screen. A line has at most about 60
   characters. No text explains the mouse, the keys or the feature beyond the hint row.
4. **Same controls everywhere.** Arrows choose, Enter opens, Esc goes back. A letter key is a shortcut
   for something you can also reach with the arrows. The hint row shows at most four keys; `?` has the rest.
5. **Numbers only when they are yours.** A best score, a level, a count of trophies: yes. An empty
   zero, a version, a status that is fine: no. Say nothing when nothing is wrong.
6. **Everything moves once, for a reason.** Focus glides, a screen opens out of what you pressed, a
   title drops in. Then it is still, except the water and the duck.

## Words

Plain and short, in sentence case: "Sessions", "Play", "Name", "Nothing here yet." The duck speaks in the
first person and only in the onboarding, on its own page and in toasts. Never "Provider", "Phase",
"registry", "adapter" or "LAN" on a screen: Rivals, Friends, "same Wi-Fi".

## Frame of a screen

`Screen({ backdrop, hints, keymap, onAction }, ...children)`:

- `backdrop`: `PondBackdrop` (default). `dim: 0.35` under lists and forms so text reads well; `over`
  draws the screen's own picture into it (one canvas per screen is the cheapest).
- `hints`: at most four, in this order: choose, open/confirm, one special, back.

The first row is not the screen's: the shell draws the tabs there (`ui/tab-bar.ts`), over all screens
at once, so the light glides and the row stays still while the page under it ripples.

- The tabs are `HUB_TABS` (`src/hub/contracts/app.ts`): Games, Sessions, Friends, My Duck, Trophies,
  Rivals, Settings. A route belongs to one (`tabOf`); a page inside a tab keeps it lit, with a `‹`
  that goes back.
- Keys: `Tab`/`Shift+Tab` and `1`-`7` from anywhere. Up from the top of a page reaches the tabs (left and
  right in a page never do); ←→ switches there at once and the light stays; Down or Enter goes into the
  page.
- What takes the light on a screen says so with `useAutoFocus(id, true)`, never a bare `autoFocus`:
  that is how the tabs know where Down leads, and how they keep the light while ←→ switches.
- At the right: only what is going on (who needs you, a game that waits, agents at work, muted), each
  as long as there is room for (`fitNews`).

`ui/sizes.ts` says when a window is *roomy* (≥ 100×36: scale-2 titles, three-row buttons). The hub runs from
60×20 up; judge the look at 160×48 first, then 120×36, 100×30, 80×24 and 60×20.

## Kit

| Part | Use |
| --- | --- |
| `BigText` | The one title of a screen, in pixel letters. Falls back to bold text where it cannot fit. |
| `MenuButton` | Everything you press. `primary` once per screen. `note` for a value on the right. |
| `CardList` | A column of things to choose from; the lit card glides. |
| `Picker` | One value out of a few: `‹ Mallard ›`. |
| `Field` | Text entry. |
| `Panel` | A darker patch behind text that would otherwise sit on the picture. |
| `DemoStage` | A game's live demo in a bezel. |
| `Dots` | Where you are in a sequence of pages. |
| `useGlide`, `useSequence`, `useAfter` | Motion. Never `setInterval`. |
| `useHubUi` | `go`, `back`, `play`, `cue`, window size, whether pictures should move (`live`). |
| `useRemembered` | What a screen finds again when you come back (the chosen row). |

Routes are data (`{ section, path }`): a sub-page is a longer path, so Esc and the ripple work by themselves.
`ui.go(route)` opens a page out of the focused element.

## Pictures

`Canvas({ draw, rev, fps? })` paints with a `PixelPainter`: a cell is two pixels, one above the other.
Colours come from the theme (`scene/palette.ts`, `resolveColorRef`), never as literals, so all themes work.
`rev` must change when the picture should; `fps` only for something that moves by itself, 6–8, and only
while `ui.live`.

`usePictures()` is false on a terminal without half blocks or with 16 colours or none, and under the
high-contrast theme's plain mode. Every screen must work then: the kit falls back by itself, your own
pictures need a text or box in their place.

With 256 colours (Terminal before macOS 26) the pictures draw, but nearly all dark shades there are
greys: a nearest-colour pond is ash. `pondPalette(theme, phase, '256')` fits its colours by hue
instead (`fit256`), and marks itself `few`: nothing is laid over the scene to dim it, gradients keep
to their stops, and words get a solid ground (the tabs, `Words`, `Panel`). Fit the colour of a new
thing on the pond with `pond.fit`. `colors256.test.ts` holds every page to readable words there.

## Shop

A page of My Duck (`{ section: 'profile', path: ['shop'] }`, `screens/shop.ts`), opened by the Shop button
or by "Duck shop" in the search. The duck stands there and tries on whatever is lit. Enter buys (and puts
on), puts on or takes off; nothing asks "are you sure". What costs too much says how many coins are missing.
Without pictures the page is a list, one place at a time.

**Coins** come from playing and from nowhere else: no money, no chance, no waiting. They follow the rules of
the XP, about a third of it (`src/hub/duck/rules.ts`, `COIN_AWARDS`): a loss 3, a run to its end 4, a draw 5, a
win 10, a new best 13. After ten plays of one game in a day it pays half, and a run that earns no XP earns no
coins. Each new level adds 10, a trophy 3, 8 or 20 (bronze, silver, gold). With Zen on there are no levels, but
the coins still come. A duck from before there were coins gets 10 for each level it has, once: `coins` is not
in its file until then.

**What there is to wear** is in two lists that a test holds together:

| File | Holds |
| --- | --- |
| `src/engine/util/duck-wear.ts` | The art: a small drawing per thing and its colours, placed on anchors (`Fit`) for the three shapes a duck has. Games use it too. |
| `src/hub/duck/shop.ts` | The shop's side: name, price, one line. |

A new thing is one entry in each. `duck-wear.test.ts` then checks it on every stage, in every pose and theme.

- Draw a duck with `drawDuck` or `dressedDuck`, never from `bigDuck` alone, and give it the whole `DuckLook`.
  `lookOf(view)` and `swimmer(view)` make one from My Duck's data.
- A hat rises up to 6 pixels over the head. Place a duck by `duckHeight(look)`; `fitting(look, room)` leaves
  the hat off where it would cover words. `stagePoint`, `stageTitle` and `pondPageLayout` already do.
- Put `lookKey(look)` into a canvas's `rev`.
- Ids come from files and from other computers. They are looked up in a `Map`; one this build does not know
  draws nothing, and stays in the file.

## Keys and mouse

- A list is a `CardList`: arrows, the wheel, `Home`, `End` and the page keys come with it.
- The first click chooses, the second opens. A double click belongs to what its first click hit: when that
  opened another page, the second half does nothing there (`src/tui/host/pointer.ts`). A button that stands in
  the same place on every page says so with `pageButton` (Back does), and then both clicks count.
- A button looks like one only while it answers. What is not drawn does not answer.
- A card that ends something takes no key for its first 600 ms, so a key meant for the game cannot close it
  unread.

## Motion

- 120–260 ms for what answers a key, 340 ms for a screen change, up to 2 s only for something that is
  earned (hatching, a trophy, a level).
- Input is never blocked by an animation: the next key ends it or starts the next one from where it is.
- Reduced motion shows the end state at once (the kit does this; check your own `ctx.reducedMotion`).
- Nothing flashes the whole window. A crash, a hit or a win may tint the whole picture by a fifth at most
  (Token Muncher 0.06–0.16, Snake 0.18, Cloud Hopper 0.18, Byte Runner 0.14), or go darker in steps of that size (Beak Brawl at a knockout); the loud part belongs to the
  thing it happened to. A picture that jumps to white or red in one frame looks like a broken display.
- An idle screen stays under 4 KB per frame on average. Its work is counted in instructions (at most 400 M a
  second, `docs/architecture/engine.md` section 8), because its share of a core depends on the core.

## Checks

`npm run build`, then `scripts/harness/run.sh` with `mark` steps and `scripts/harness/screen.mjs … --png` for
pictures. Look at every screen you change: at the five sizes above, with the default theme and one light
and the high-contrast theme, and once with `--env NO_COLOR=1`.
