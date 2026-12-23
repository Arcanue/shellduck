/**
 * The first run, one screen per question: tap the egg until it hatches, name the duckling, choose
 * its breed, choose the look of the place, meet the agents, done. Every step has one thing to do and
 * one button that goes on; Esc goes a step back, and on the egg it asks to do this another time.
 */

import { useRef, useState, type ReactElement, type ReactNode } from 'react';

import type { ActionId, Keymap } from '../../../engine/contracts/index.js';
import { defineKeymap } from '../../../engine/input/index.js';
import { Box, Column, Text, h, usePictures, useTheme, useUiEnv, type DrawPicture } from '../../../tui/index.js';
import { beat, easeOut, easeOutBounce } from '../../../tui/pixel/index.js';
import { useDuck } from '../duck.js';
import { useServices, useSessions, useSettings } from '../hooks.js';
import { drawDuck, idlePose } from '../scene/ducks.js';
import { drawBurst, drawEgg, drawNest } from '../scene/egg.js';
import { useSessionsOnScreen } from '../sessions/live.js';
import { useHubUi } from '../ui/context.js';
import { Dots, Field, MenuButton, Picker, PondBackdrop, useArrows, type Hint } from '../ui/kit.js';
import { useSequence } from '../ui/motion.js';
import { DuckBackdrop, StageFrame, stagePoint, stageTitle, type StageFrameProps } from '../ui/stage.js';

const STEPS = ['egg', 'name', 'breed', 'look', 'agents', 'ready'] as const;
type Step = (typeof STEPS)[number];

/** Taps it takes to open the egg. */
export const TAPS_TO_HATCH = 3;
/** The hatch, start to finish: a shiver, the burst, the duckling lands. */
export const HATCH_MS = 1_900;
/** Presses closer than this are one key held down (macOS repeats a key every 30 to 90 ms). */
const HELD_MS = 120;
/** Does what a press asks for, unless the key is only being held. */
type Pressed = (act: () => void) => void;
const BURST_AT = 520;

/** Names the Random button deals. */
export const DUCK_NAMES: readonly string[] = Object.freeze(['Pip', 'Waddles', 'Biscuit', 'Puddle', 'Nugget', 'Mochi', 'Sprout', 'Bubbles', 'Toast', 'Maple', 'Pebble', 'Captain', 'Clementine', 'Noodle', 'Quackers', 'Button', 'Sunny', 'Dumpling']);

/** The longest name of a duck. */
export const NAME_MAX = 16;

/** Steps that pick from a row: ←→ change, Enter goes on. */
export const ONBOARDING_KEYMAP: Keymap = defineKeymap({
  context: 'shell.onboarding',
  parent: 'shell',
  actions: [
    { id: 'nav.right', label: 'Change', description: 'Next', group: 'nav', priority: 5, repeat: true, chip: { ascii: 'Lt/Rt', unicode: '←→' }, keys: ['right', 'l'] },
    { id: 'nav.left', label: 'Change', description: 'Previous', group: 'nav', priority: 6, repeat: true, hint: false, keys: ['left', 'h'] },
    { id: 'nav.confirm', label: 'Continue', description: 'Go on', group: 'primary', priority: 1, keys: ['enter', 'space'] },
  ],
});

export interface OnboardingProps {
  /** Finished or put off: Home comes next. */
  readonly onDone: () => void;
  readonly random: () => number;
}

export function OnboardingScreen(props: OnboardingProps): ReactElement {
  const ui = useHubUi();
  const env = useUiEnv();
  const services = useServices();
  const duck = useDuck(ui.duck);
  const [step, setStep] = useState<Step>('egg');
  const [name, setName] = useState('');
  const [breed, setBreed] = useState(duck.breeds[0]?.id ?? 'call');
  const go = (to: Step, kind: 'open' | 'close' = 'open'): void => {
    env.transition({ kind });
    ui.cue(kind === 'open' ? 'ui.confirm' : 'ui.back');
    setStep(to);
  };
  // A held Enter must not run through the steps: terminals without key releases send it as many presses.
  const pressedAt = useRef(Number.NEGATIVE_INFINITY);
  const pressed: Pressed = (act) => {
    const now = services.now();
    const held = now - pressedAt.current < HELD_MS;
    pressedAt.current = now;
    if (!held) act();
  };
  const next = (): void => {
    if (step === 'breed') {
      const chosen = name.trim() === '' ? duck.suggestedName : name;
      if (!duck.hatched) ui.duck.hatch(chosen, breed);
      else {
        // Back again after the hatch: the duck is there and takes the new name and breed.
        ui.duck.rename(chosen);
        ui.duck.setBreed(breed);
      }
    }
    const i = STEPS.indexOf(step);
    if (i === STEPS.length - 1) props.onDone();
    else go(STEPS[i + 1]!);
  };
  const back = (): boolean => {
    const i = STEPS.indexOf(step);
    // The egg cannot be closed again: from the name on, Esc stops at the name.
    if (step === 'egg') props.onDone();
    else if (i > 1) go(STEPS[i - 1]!, 'close');
    return true;
  };
  const onAction = (a: ActionId): boolean => (a === 'nav.back' ? back() : /^hub\.section[1-6]$/.test(a));
  const label = name.trim() === '' ? duck.suggestedName : name.trim();
  const frame = { index: STEPS.indexOf(step), onNext: () => pressed(next) };
  let body: ReactNode;
  switch (step) {
    case 'egg':
      body = h(EggStep, { key: step, pressed, onNext: next });
      break;
    case 'name':
      body = h(NameStep, { key: step, ...frame, name, onName: setName, suggested: duck.suggestedName, random: props.random });
      break;
    case 'breed':
      body = h(BreedStep, { key: step, ...frame, name: label, breed, onBreed: setBreed });
      break;
    case 'look':
      body = h(LookStep, { key: step, ...frame, breed });
      break;
    case 'agents':
      body = h(AgentsStep, { key: step, ...frame, breed });
      break;
    case 'ready':
      body = h(ReadyStep, { key: step, ...frame, name: label, breed, onDone: props.onDone, pressed });
      break;
  }
  return h(Column, { flexGrow: 1, overflow: 'hidden', keymap: ONBOARDING_KEYMAP, onAction }, body);
}

// ─── The frame of a step ─────────────────────────────────────────────────────────────────────────

function StepFrame(props: Omit<StageFrameProps, 'foot' | 'bar'> & { readonly index?: number }): ReactElement {
  const { index, ...frame } = props;
  return h(StageFrame, { ...frame, ...(index !== undefined ? { foot: h(Dots, { count: STEPS.length, index }) } : {}) });
}

// ─── 1. The egg ──────────────────────────────────────────────────────────────────────────────────

function EggStep(props: { readonly pressed: Pressed; readonly onNext: () => void }): ReactElement {
  const ui = useHubUi();
  const env = useUiEnv();
  const theme = useTheme();
  const pictures = usePictures();
  const arrows = useArrows();
  const [taps, setTaps] = useState(0);
  const hatching = taps >= TAPS_TO_HATCH;
  const shake = useSequence(taps, hatching ? HATCH_MS : 420);
  const done = hatching && shake >= HATCH_MS;
  const tap = (): void => {
    if (done) {
      props.onNext();
      return;
    }
    if (hatching) return;
    ui.cue(taps + 1 >= TAPS_TO_HATCH ? 'progress.unlock' : 'nav.move');
    setTaps(taps + 1);
  };
  const press = (): void => props.pressed(tap);
  const { width, height } = ui.size;
  const s = stagePoint(width, height);
  const r = Math.max(6, Math.min(16, Math.round((s.floor - stageTitle(width, height).words * 2 - 2) / 2.9)));
  const over: DrawPicture = (p, ctx) => {
    const y = s.floor - r;
    drawNest(p, theme, s.x, s.floor - 1, r * 1.35, false);
    const knock = taps > 0 && !hatching && shake < 420 ? Math.sin(shake / 26) * 0.2 * (1 - shake / 420) : 0;
    // Something inside moves now and then, more often the more it is cracked.
    const restless = !hatching && ctx.t % (2600 - taps * 700) < 260 ? Math.sin(ctx.t / 24) * 0.07 : 0;
    if (!hatching) drawEgg(p, theme, { x: s.x, y, r, tilt: knock + restless, cracks: taps });
    else if (shake < BURST_AT) drawEgg(p, theme, { x: s.x + Math.sin(shake / 14) * 1.4, y, r, tilt: Math.sin(shake / 18) * 0.12, cracks: 3, glow: beat(shake, 0, BURST_AT) });
    else {
      const open = easeOut(beat(shake, BURST_AT, 700));
      const hop = easeOutBounce(beat(shake, BURST_AT + 80, 800));
      const flash = 1 - beat(shake, BURST_AT, 260);
      drawDuck(p, theme, { stage: 'duckling', x: s.x, y: s.floor - r * 0.26 - (1 - hop) * r * 2.2, scale: s.scale, pose: shake > 1500 && shake < 1800 ? 'quack' : done ? idlePose(ctx.t) : 'idle' });
      if (open < 1) drawEgg(p, theme, { x: s.x, y, r, cracks: 3, open });
      drawBurst(p, theme, s.x, y, r, beat(shake, BURST_AT, 1100));
      if (flash > 0) p.disc(s.x, y, r * (1.2 + (1 - flash) * 2), theme.text.primary, flash * 0.75);
    }
    drawNest(p, theme, s.x, s.floor - 1, r * 1.35, true);
  };
  const line = done ? 'It took to you right away.' : hatching ? '' : taps === 0 ? 'Something is tapping from the inside.' : taps === 1 ? 'It heard you. Again!' : 'One more…';
  return h(
    StepFrame,
    {
      title: done ? 'Hello!' : taps === 0 ? 'An egg' : 'Tap tap',
      line,
      backdrop: h(PondBackdrop, { horizon: 0.55, over, rev: `${taps}/${shake}`, fps: 12 }),
      hints: done ? [{ chip: arrows.enter, label: 'Continue', onPress: press }] : [{ chip: arrows.enter, label: 'Tap the egg', onPress: press }, { chip: 'Esc', label: 'Later', action: 'nav.back' }],
    },
    pictures ? null : h(Text, { fg: 'text.secondary' }, done ? '(o>' : `( ${'/'.repeat(taps)} )`),
    h(MenuButton, { label: done ? 'Say hello' : 'Tap', primary: true, autoFocus: true, focusId: 'onboarding.go', width: 24, onPress: press }),
    // The egg itself can be tapped too.
    h(Box, { position: 'absolute', left: Math.round(ui.size.width / 2 - r * 1.2) , top: -Math.ceil(r * 1.4), width: Math.round(r * 2.4), height: Math.ceil(r * 1.4), onClick: () => { env.focus('onboarding.go'); press(); } }),
  );
}

interface FrameStep {
  readonly index: number;
  readonly onNext: () => void;
}

// ─── 2. The name ─────────────────────────────────────────────────────────────────────────────────

function NameStep(props: FrameStep & { readonly name: string; readonly onName: (name: string) => void; readonly suggested: string; readonly random: () => number }): ReactElement {
  const ui = useHubUi();
  const arrows = useArrows();
  const shuffle = (): void => {
    const others = DUCK_NAMES.filter((n) => n !== props.name);
    ui.cue('game.random');
    props.onName(others[Math.min(others.length - 1, Math.floor(props.random() * others.length))]!);
  };
  return h(
    StepFrame,
    {
      title: 'Name me!',
      index: props.index,
      backdrop: h(DuckBackdrop, { look: { stage: 'duckling', breed: 'call' } }),
      hints: [{ chip: arrows.enter, label: 'Continue', onPress: props.onNext }, { chip: 'Tab', label: 'Random name' }],
    },
    h(
      Box,
      { columnGap: 1, height: 3 },
      h(Field, { value: props.name, onChange: props.onName, onSubmit: props.onNext, placeholder: props.suggested, maxLength: NAME_MAX, autoFocus: true, focusId: 'onboarding.name', width: NAME_MAX + 6 }),
      h(MenuButton, { label: 'Random', focusId: 'onboarding.random', width: 12, onPress: shuffle }),
      h(MenuButton, { label: 'Continue', primary: true, focusId: 'onboarding.go', width: 14, onPress: props.onNext }),
    ),
  );
}

// ─── Steps that pick from a row ──────────────────────────────────────────────────────────────────

const pickHints = (a: { readonly side: string; readonly enter: string }, onNext: () => void): Hint[] => [
  { chip: a.side, label: 'Change' },
  { chip: a.enter, label: 'Continue', onPress: onNext },
  { chip: 'Esc', label: 'Back', action: 'nav.back' },
];

const cycle = <T,>(list: readonly T[], i: number, by: number): T => list[(((i + by) % list.length) + list.length) % list.length]!;

// ─── 3. The breed ────────────────────────────────────────────────────────────────────────────────

function BreedStep(props: FrameStep & { readonly name: string; readonly breed: string; readonly onBreed: (id: string) => void }): ReactElement {
  const ui = useHubUi();
  const arrows = useArrows();
  const { breeds } = useDuck(ui.duck);
  const i = Math.max(0, breeds.findIndex((b) => b.id === props.breed));
  const step = (by: 1 | -1): void => {
    ui.cue('nav.category');
    props.onBreed(cycle(breeds, i, by).id);
  };
  return h(
    StepFrame,
    { title: 'All grown up', line: breeds[i]?.note ?? '', index: props.index, backdrop: h(DuckBackdrop, { look: { stage: 'grown', breed: props.breed } }), hints: pickHints(arrows, props.onNext) },
    h(Picker, { label: breeds[i]?.label ?? '', autoFocus: true, focusId: 'onboarding.pick', onStep: step, onConfirm: props.onNext }),
  );
}

// ─── 4. The look ─────────────────────────────────────────────────────────────────────────────────

function LookStep(props: FrameStep & { readonly breed: string }): ReactElement {
  const ui = useHubUi();
  const arrows = useArrows();
  const services = useServices();
  // Sessions are only looked up while something shows them: the next page does, so its count is ready.
  useSessionsOnScreen(services.sessions);
  const settings = useSettings(services);
  const themes = services.themes.list();
  const i = Math.max(0, themes.findIndex((t) => t.id === settings.theme));
  const step = (by: 1 | -1): void => {
    ui.cue('nav.category');
    services.bus.command({ type: 'settings.update', patch: { theme: cycle(themes, i, by).id } });
  };
  return h(
    StepFrame,
    { title: 'Pick a look', line: 'Change it any time in Settings.', index: props.index, backdrop: h(DuckBackdrop, { look: { stage: 'grown', breed: props.breed } }), hints: pickHints(arrows, props.onNext) },
    h(Picker, { label: themes[i]?.name ?? '', autoFocus: true, focusId: 'onboarding.pick', onStep: step, onConfirm: props.onNext }),
  );
}

// ─── 5. The agents ───────────────────────────────────────────────────────────────────────────────

function AgentsStep(props: FrameStep & { readonly breed: string }): ReactElement {
  const arrows = useArrows();
  const services = useServices();
  useSessionsOnScreen(services.sessions);
  const { counts } = useSessions(services);
  const seen = counts.total === 0 ? 'No sessions open right now. They show up by themselves.' : `${counts.total} ${counts.total === 1 ? 'session is' : 'sessions are'} open right now.`;
  return h(
    StepFrame,
    { title: 'Your agents', line: 'When Claude Code or Codex needs you, I quack.', index: props.index, backdrop: h(DuckBackdrop, { look: { stage: 'duckling', breed: props.breed }, pose: 'quack' }), hints: [{ chip: arrows.enter, label: 'Continue', onPress: props.onNext }, { chip: 'Esc', label: 'Back', action: 'nav.back' }] },
    h(Text, { fg: 'text.secondary' }, seen),
    h(MenuButton, { label: 'Good duck', primary: true, autoFocus: true, focusId: 'onboarding.go', width: 24, onPress: props.onNext }),
  );
}

// ─── 6. Ready ────────────────────────────────────────────────────────────────────────────────────

/** The game a new player is offered first. */
export const FIRST_GAME = 'cloud-hopper';

function ReadyStep(props: FrameStep & { readonly name: string; readonly breed: string; readonly onDone: () => void; readonly pressed: Pressed }): ReactElement {
  const ui = useHubUi();
  const arrows = useArrows();
  const services = useServices();
  const look = { stage: 'duckling' as const, breed: props.breed, wear: useDuck(ui.duck).wear };
  const first = services.catalog.get(FIRST_GAME);
  const playable = first !== undefined && services.catalog.unavailable(FIRST_GAME) === undefined;
  return h(
    StepFrame,
    { title: `Ready, ${props.name}!`, index: props.index, look, backdrop: h(DuckBackdrop, { look }), hints: [{ chip: arrows.side, label: 'Choose' }, { chip: arrows.enter, label: 'Go' }] },
    h(
      Box,
      { columnGap: 2, height: 3 },
      playable
        ? h(MenuButton, {
            label: `Play ${first.info.title}`,
            primary: true,
            autoFocus: true,
            focusId: 'onboarding.play',
            width: 26,
            onPress: () =>
              props.pressed(() => {
                props.onDone();
                ui.play(FIRST_GAME);
              }),
          })
        : null,
      h(MenuButton, { label: 'Look around', autoFocus: !playable, focusId: 'onboarding.go', width: 20, onPress: () => props.pressed(props.onDone) }),
    ),
  );
}
