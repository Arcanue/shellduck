/**
 * Settings: a short list of topics, a page for each. A page is one list; every change is sent to the
 * host at once (`settings.update`) and read back from the store, so what is shown is what is saved.
 */

import { useEffect, useState, type ReactElement } from 'react';

import { CONTROL_SCHEME_IDS, type ControlSchemeId } from '../../../engine/contracts/index.js';
import { SCHEME_NAMES, type SchemeOverride } from '../../../engine/input/index.js';
import type { AdapterDetection, AlertLevel, HubGameEntry, HubSettings, MusicSource, SettingsPatch, ShellAudio, SidebarDefault, StartSection, WindowAdapter } from '../../contracts/index.js';
import { Box, Column, Spacer, Text, h, useGlyphTier } from '../../../tui/index.js';
import { useServices, useSettings } from '../hooks.js';
import { SETTINGS_KEYMAP } from '../keymaps.js';
import { useHubUi, useRemembered } from '../ui/context.js';
import { BigText, CardList, PondBackdrop, Screen, useArrows, type CardRow, type Hint } from '../ui/kit.js';
import { SettingsList, type SettingRow } from '../ui/settings-list.js';
import { isRoomy, titleRowsFor } from '../ui/sizes.js';
import { TextPage } from '../ui/text-page.js';

/** The topics, in order. */
export const SETTINGS_TOPICS = Object.freeze([
  { id: 'look', label: 'Look' },
  // Listed only in a hub with sound.
  { id: 'sound', label: 'Sound' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'playing', label: 'Playing' },
  { id: 'friends', label: 'Friends' },
  { id: 'window', label: 'Window' },
  { id: 'about', label: 'About' },
] as const);

export type SettingsTopic = (typeof SETTINGS_TOPICS)[number]['id'];

export interface SettingsScreenProps {
  /** The open topic and the page under it (`route.path`; empty: the list of topics). */
  readonly path: readonly string[];
  readonly audio?: ShellAudio;
}

export function SettingsScreen(props: SettingsScreenProps): ReactElement {
  const services = useServices();
  const settings = useSettings(services);
  const update = (patch: SettingsPatch): void => services.bus.command({ type: 'settings.update', patch });
  const topics = SETTINGS_TOPICS.filter((t) => t.id !== 'sound' || props.audio !== undefined);
  const topic = topics.find((t) => t.id === props.path[0]);
  if (topic === undefined) return h(Topics, { topics, settings, ...(props.audio !== undefined ? { audio: props.audio } : {}) });
  const page = props.path[1];
  if (topic.id === 'window' && page === 'terminal') return h(TerminalPage, { settings, update });
  if (topic.id === 'friends' && page === 'name')
    return h(TextPage, { title: 'Your name', line: 'Friends on your Wi-Fi see it. Empty: a neutral one.', value: settings.lan.name, maxLength: 24, placeholder: 'Duck', onSave: (name) => void update({ lan: { name } }) });
  if (topic.id === 'friends' && page === 'port')
    return h(TextPage, {
      title: 'Port',
      line: '0 lets the system choose.',
      value: String(settings.lan.port),
      maxLength: 5,
      allow: /[0-9]/,
      onSave: (text) => {
        const port = portOf(text);
        if (port === undefined) return 'A port is 0, or 1024 to 65535.';
        update({ lan: { port } });
        return undefined;
      },
    });
  return h(TopicPage, { key: topic.id, topic: topic.id, title: topic.label, settings, update, ...(props.audio !== undefined ? { audio: props.audio } : {}) });
}

/** A port this build may listen on: 0 (the system chooses) or 1024 to 65535. */
export function portOf(text: string): number | undefined {
  if (!/^\d{1,5}$/.test(text)) return undefined;
  const port = Number(text);
  return port === 0 || (port >= 1024 && port <= 65535) ? port : undefined;
}

// ─── The frame: a title, one list in the middle ──────────────────────────────────────────────────

function Frame(props: { readonly title: string; readonly hints: readonly Hint[]; readonly body: (width: number, rows: number) => ReactElement }): ReactElement {
  const { size } = useHubUi();
  const roomy = isRoomy(size);
  const titleRows = titleRowsFor(size);
  const width = Math.min(72, size.width - 6);
  // On a tall window the list hangs a little lower than right under the title.
  const drop = roomy ? 3 : 1;
  return h(
    Screen,
    { backdrop: h(PondBackdrop, { dim: 0.3, horizon: 0.36, pan: -10 }), hints: props.hints },
    h(Column, { height: titleRows, flexShrink: 0, marginTop: roomy ? 1 : 0, alignItems: 'center' }, h(BigText, { text: props.title, width: size.width - 6, rows: titleRows, maxScale: roomy ? 2 : 1 })),
    h(Column, { flexGrow: 1, marginTop: drop, alignItems: 'center', overflow: 'hidden' }, props.body(width, size.height - 2 - titleRows - drop - (roomy ? 2 : 0))),
  );
}

// ─── The topics ──────────────────────────────────────────────────────────────────────────────────

function Topics(props: { readonly topics: readonly (typeof SETTINGS_TOPICS)[number][]; readonly settings: HubSettings; readonly audio?: ShellAudio }): ReactElement {
  const ui = useHubUi();
  const services = useServices();
  const arrows = useArrows();
  const [chosen, setChosen] = useRemembered<SettingsTopic>('settings.topic', 'look');
  const at = Math.max(0, props.topics.findIndex((t) => t.id === chosen));
  const s = props.settings;
  const theme = services.themes.list().find((t) => t.id === s.theme)?.name ?? s.theme;
  /** What is set, where one word can say it. */
  const now = (id: SettingsTopic): string => {
    switch (id) {
      case 'look':
        return theme;
      case 'sound':
        return s.audio.muted ? 'Muted' : `${Math.round(s.audio.master * 100)}%`;
      case 'friends':
        return s.lan.enabled ? 'On' : 'Off';
      default:
        return '';
    }
  };
  return h(Frame, {
    title: 'Settings',
    hints: [{ chip: arrows.updown, label: 'Choose' }, { chip: arrows.enter, label: 'Open' }, { chip: 'Esc', label: 'Back', action: 'nav.back' }],
    body: (width, rows) =>
      h(CardList<(typeof SETTINGS_TOPICS)[number]>, {
        items: props.topics,
        selected: at,
        getKey: (t: (typeof SETTINGS_TOPICS)[number]) => t.id,
        onSelect: (i: number) => {
          ui.cue('nav.move');
          setChosen(props.topics[i]!.id);
        },
        onActivate: (i: number) => ui.go({ section: 'settings', path: [props.topics[i]!.id] }),
        oneClick: true,
        render: (t: (typeof SETTINGS_TOPICS)[number], r: CardRow) => h(Box, { flexGrow: 1 }, h(Text, { fg: r.fg, bold: r.selected, wrap: 'clip' }, t.label), h(Spacer, null), h(Text, { fg: r.muted, wrap: 'truncate' }, now(t.id))),
        width: Math.min(48, width),
        rows,
        focusId: 'settings.topics',
        autoFocus: true,
        keymap: SETTINGS_KEYMAP,
      }),
  });
}

// ─── A topic ─────────────────────────────────────────────────────────────────────────────────────

const ALERT_OPTIONS: readonly { readonly id: AlertLevel; readonly label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: 'badge', label: 'Badge' },
  { id: 'toast', label: 'Toast' },
  { id: 'loud', label: 'Loud' },
];

/** What each alert level does, in one line. */
const ALERT_HELP: Readonly<Record<AlertLevel, string>> = {
  off: 'Nothing is shown.',
  badge: 'Shown in the top bar and beside the game.',
  toast: 'A note slides in for a few seconds.',
  loud: 'The note stays, with a sound.',
};

const MUSIC_OPTIONS: readonly { readonly id: MusicSource; readonly label: string }[] = [
  { id: 'pack', label: 'Recorded' },
  { id: 'procedural', label: 'Chiptune' },
  { id: 'off', label: 'Off' },
];

const SIDEBAR_OPTIONS: readonly { readonly id: SidebarDefault; readonly label: string }[] = [
  { id: 'panel', label: 'Names' },
  { id: 'strip', label: 'Icons' },
  { id: 'hidden', label: 'Hidden' },
];

const START_OPTIONS: readonly { readonly id: StartSection; readonly label: string }[] = [
  { id: 'games', label: 'Games' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'last', label: 'Where I left' },
];

/** The idle times offered for the demo reel (`preview.attractAfterMs`, 0 = never). */
export const ATTRACT_CHOICES: readonly { readonly id: string; readonly label: string; readonly ms: number }[] = Object.freeze([
  { id: 'never', label: 'Never', ms: 0 },
  { id: '30s', label: '30 s', ms: 30_000 },
  { id: '90s', label: '90 s', ms: 90_000 },
  { id: '5m', label: '5 min', ms: 300_000 },
]);

/** Speeds of a view the mouse turns, in percent of the sensitivity setting. */
export const LOOK_CHOICES: readonly { readonly id: string; readonly label: string; readonly percent: number }[] = Object.freeze([
  { id: 'slow', label: 'Slow', percent: 60 },
  { id: 'normal', label: 'Normal', percent: 100 },
  { id: 'fast', label: 'Fast', percent: 160 },
]);

/** What is really playing, when that is not simply "sound". A hub that is only muted has no trouble: the switch says Off. */
export function soundStatusText(status: ReturnType<ShellAudio['status']>, muted = false): string | undefined {
  if (muted) return undefined;
  if (status.starting === true) return 'Starting…';
  if (status.mode === 'off') return 'Sound is turned off for this run.';
  if (status.mode === 'bell' || !status.available) return 'No audio player found: alerts ring the bell.';
  return undefined;
}

/**
 * The control schemes to offer: those some installed game offers, in the canonical order, plus the
 * saved one if no game offers it any more (so the row still shows it).
 */
export function offeredSchemes(entries: readonly HubGameEntry[], saved: ControlSchemeId | 'auto'): readonly ControlSchemeId[] {
  const offered = new Set<ControlSchemeId>(entries.flatMap((e) => e.info.schemes ?? []));
  if (saved !== 'auto') offered.add(saved);
  return CONTROL_SCHEME_IDS.filter((id) => offered.has(id));
}

interface TopicProps {
  readonly topic: SettingsTopic;
  readonly title: string;
  readonly settings: HubSettings;
  readonly update: (patch: SettingsPatch) => void;
  readonly audio?: ShellAudio;
}

function TopicPage(props: TopicProps): ReactElement {
  const arrows = useArrows();
  const rows = useRows(props);
  return h(Frame, {
    title: props.title,
    hints: [{ chip: arrows.updown, label: 'Choose' }, { chip: arrows.side, label: 'Change' }, { chip: 'Esc', label: 'Back', action: 'nav.back' }],
    body: (width, height) => h(SettingsList, { id: props.topic, rows, width, height }),
  });
}

function useRows(props: TopicProps): readonly SettingRow[] {
  const { settings: s, update } = props;
  const ui = useHubUi();
  const services = useServices();
  // The Sound page names what plays: redraw when that changes.
  const [, soundChanged] = useState(0);
  useEffect(() => props.audio?.onStatus(() => soundChanged((n) => n + 1)), [props.audio]);
  const open = (page: string) => (): void => ui.go({ section: 'settings', path: [props.topic, page] });
  const alert = (id: 'needsYou' | 'done' | 'error', label: string): SettingRow => ({ kind: 'choice', id, label, value: s.notifications[id], options: ALERT_OPTIONS, set: (v) => update({ notifications: { [id]: v as AlertLevel } }), help: ALERT_HELP[s.notifications[id]] });
  switch (props.topic) {
    case 'look':
      return [
        { kind: 'choice', id: 'theme', label: 'Theme', value: s.theme, options: services.themes.list().map((t) => ({ id: t.id, label: t.name })), set: (theme) => update({ theme }) },
        { kind: 'switch', id: 'motion', label: 'Animations', value: !s.reduceMotion, set: (on) => update({ reduceMotion: !on }) },
      ];
    case 'sound': {
      const a = s.audio;
      const status = props.audio?.status();
      const trouble = status !== undefined ? soundStatusText(status, a.muted) : undefined;
      const say = (help?: string): { readonly help?: string } => (trouble ?? help) === undefined ? {} : { help: (trouble ?? help)! };
      return [
        { kind: 'switch', id: 'on', label: 'Sound', value: !a.muted, set: (on) => update({ audio: { muted: !on } }), ...say() },
        { kind: 'level', id: 'master', label: 'Volume', value: a.master, set: (master) => update({ audio: { master } }), ...say() },
        { kind: 'level', id: 'music', label: 'Music', value: a.music, set: (music) => update({ audio: { music } }), ...say() },
        { kind: 'level', id: 'effects', label: 'Effects', value: a.effects, set: (effects) => update({ audio: { effects } }), ...say() },
        { kind: 'choice', id: 'source', label: 'Music style', value: a.musicSource, options: MUSIC_OPTIONS, set: (v) => update({ audio: { musicSource: v as MusicSource } }), ...say(a.musicSource === 'pack' && status?.pack !== true ? 'No recorded music installed: chiptune plays.' : undefined) },
        { kind: 'switch', id: 'quiet', label: 'Quiet in the background', value: a.quietUnfocused, set: (on) => update({ audio: { quietUnfocused: on } }), ...say('Music stops while you are in another window.') },
        { kind: 'switch', id: 'duck', label: 'Lower music for alerts', value: a.duckOnAlert, set: (on) => update({ audio: { duckOnAlert: on } }), ...say() },
      ];
    }
    case 'alerts':
      return [
        alert('needsYou', 'A session needs you'),
        alert('done', 'A session is done'),
        alert('error', 'A session fails'),
        { kind: 'switch', id: 'playing', label: 'Also while playing', value: s.notifications.whilePlaying, set: (on) => update({ notifications: { whilePlaying: on } }) },
        { kind: 'switch', id: 'desktop', label: 'Desktop notification', value: s.notifications.osNotify, set: (on) => update({ notifications: { osNotify: on } }), help: 'For Loud alerts, when the hub is in the background.' },
      ];
    case 'playing': {
      const known = ATTRACT_CHOICES.find((c) => c.ms === s.preview.attractAfterMs);
      const look = LOOK_CHOICES.find((c) => c.percent === s.controls.lookSensitivity);
      const custom = known === undefined ? [{ id: 'custom', label: `${Math.round(s.preview.attractAfterMs / 1000)} s` }] : [];
      return [
        { kind: 'choice', id: 'sidebar', label: 'Sessions beside the game', value: s.sidebar.default, options: SIDEBAR_OPTIONS, set: (v) => update({ sidebar: { default: v as SidebarDefault } }), help: 'F2 changes it in a game.' },
        { kind: 'choice', id: 'controls', label: 'Controls', value: s.controls.scheme, options: [{ id: 'auto', label: 'Auto' }, ...offeredSchemes(services.catalog.entries, s.controls.scheme).map((id) => ({ id, label: SCHEME_NAMES[id] }))], set: (v) => update({ controls: { scheme: v as SchemeOverride } }), help: 'Auto picks what suits the game and your terminal.' },
        { kind: 'switch', id: 'talk', label: 'Opponent talks', value: s.opponents.talk, set: (on) => update({ opponents: { talk: on } }), help: 'What it thinks of your moves, in a speech bubble.' },
        { kind: 'switch', id: 'mouse', label: 'Mouse', value: s.mouse.enabled, set: (on) => update({ mouse: { enabled: on } }), help: 'Off: the mouse selects text, as in any terminal.' },
        { kind: 'choice', id: 'look', label: 'Mouse look', value: !s.controls.mouseLook ? 'drag' : (look?.id ?? 'custom'), options: [...LOOK_CHOICES, ...(look === undefined ? [{ id: 'custom', label: `${s.controls.lookSensitivity}%` }] : []), { id: 'drag', label: 'Only a drag' }], set: (id) => {
          const percent = LOOK_CHOICES.find((c) => c.id === id)?.percent;
          update({ controls: { mouseLook: id !== 'drag', ...(percent !== undefined ? { lookSensitivity: percent } : {}) } });
        }, help: 'How fast the mouse turns you in Featherstorm.' },
        { kind: 'choice', id: 'attract', label: 'Demo reel after', value: known?.id ?? 'custom', options: [...ATTRACT_CHOICES, ...custom], set: (id) => {
          const ms = ATTRACT_CHOICES.find((c) => c.id === id)?.ms;
          if (ms !== undefined) update({ preview: { attractAfterMs: ms } });
        }, help: 'Games play by themselves when nobody is here.' },
      ];
    }
    case 'friends': {
      const lan = services.lan?.snapshot();
      return [
        { kind: 'switch', id: 'on', label: 'Play on the same Wi-Fi', value: s.lan.enabled, set: (on) => {
          // The first time, the page that says what others see and what the system may ask comes first.
          if (on && lan !== undefined && !lan.explained) ui.go({ section: 'multiplayer', path: ['hello'] });
          else update({ lan: { enabled: on } });
        }, help: lan?.problem ?? (s.lan.enabled ? 'On: friends on this Wi-Fi can find you by your name.' : 'Off: Shellduck opens no connection at all.') },
        { kind: 'page', id: 'name', label: 'Your name', note: s.lan.name === '' ? (lan?.name ?? 'Duck') : s.lan.name, open: open('name') },
        { kind: 'page', id: 'port', label: 'Port', note: s.lan.port === 0 ? 'Automatic' : String(s.lan.port), open: open('port'), help: 'Change it only when your firewall needs a fixed one.' },
      ];
    }
    case 'window': {
      const t = s.hub.terminal;
      const name = t.kind === 'auto' ? 'Automatic' : t.kind === 'argv' ? 'Custom command' : plain(services.windows.adapters.list().find((a) => a.id === t.id)?.label ?? t.id);
      return [
        { kind: 'page', id: 'terminal', label: 'Open Shellduck in', note: name, open: open('terminal') },
        { kind: 'choice', id: 'start', label: 'Start on', value: s.hub.startSection, options: START_OPTIONS, set: (v) => update({ hub: { startSection: v as StartSection } }) },
      ];
    }
    case 'about': {
      const problems = services.settings.problems?.() ?? [];
      return [
        { kind: 'info', id: 'version', label: 'Version', note: services.version },
        { kind: 'info', id: 'games', label: 'Games', note: String(services.catalog.entries.length) },
        ...(services.settings.file !== undefined ? [{ kind: 'info' as const, id: 'file', label: 'Settings file', note: services.settings.file, help: services.settings.file }] : []),
        ...problems.map((p, i) => ({ kind: 'info' as const, id: `problem${i}`, label: 'Problem', note: p, help: p })),
      ];
    }
  }
}

// ─── The terminal of new windows ─────────────────────────────────────────────────────────────────

/** A terminal's name without the way it is driven ("kitty (remote control)"). */
const plain = (label: string): string => label.replace(/\s*\([^)]*\)$/, '');

interface TerminalChoice {
  readonly id: string;
  readonly label: string;
  readonly note: string;
  readonly ok: boolean;
}

function TerminalPage(props: { readonly settings: HubSettings; readonly update: (patch: SettingsPatch) => void }): ReactElement {
  const ui = useHubUi();
  const services = useServices();
  const tier = useGlyphTier();
  const arrows = useArrows();
  const [found, setFound] = useState<readonly { readonly adapter: WindowAdapter; readonly detection: AdapterDetection }[] | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void services.windows.detectAll().then((all) => {
      if (live) setFound(all.filter((d) => d.adapter.openWindow !== undefined));
    });
    return () => {
      live = false;
    };
  }, [services.windows]);
  const t = props.settings.hub.terminal;
  const current = t.kind === 'auto' ? 'auto' : t.kind === 'adapter' ? t.id : 'argv';
  const items: TerminalChoice[] = [
    { id: 'auto', label: 'Automatic', note: 'where you are', ok: true },
    // The ones that are here first; the rest say what is missing.
    ...[...(found ?? [])].sort((a, b) => Number(b.detection.available) - Number(a.detection.available)).map(({ adapter: a, detection: d }) => ({ id: a.id, label: plain(a.label), note: d.available ? '' : 'not installed', ok: d.available })),
  ];
  if (t.kind === 'argv') items.push({ id: 'argv', label: 'Custom command', note: t.argv.join(' '), ok: true });
  // A saved choice this computer does not have stays listed, so the current one is never hidden.
  if (t.kind === 'adapter' && found !== undefined && !items.some((i) => i.id === t.id)) items.push({ id: t.id, label: plain(services.windows.adapters.list().find((a) => a.id === t.id)?.label ?? t.id), note: 'not on this computer', ok: false });
  const [at, setAt] = useState<number | undefined>(undefined);
  const selected = Math.min(items.length - 1, at ?? Math.max(0, items.findIndex((i) => i.id === current)));
  const choose = (i: number): void => {
    const it = items[i];
    if (it === undefined) return;
    if (!it.ok) {
      ui.cue('ui.error');
      return;
    }
    if (it.id !== 'argv') props.update({ hub: { terminal: it.id === 'auto' ? { kind: 'auto' } : { kind: 'adapter', id: it.id } } });
    ui.back();
  };
  return h(Frame, {
    title: 'Terminal',
    hints: [{ chip: arrows.updown, label: 'Choose' }, { chip: arrows.enter, label: 'Use it' }, { chip: 'Esc', label: 'Back', action: 'nav.back' }],
    body: (width, rows) =>
      h(CardList<TerminalChoice>, {
        items,
        selected,
        getKey: (i: TerminalChoice) => i.id,
        onSelect: (i: number) => {
          ui.cue('nav.move');
          setAt(i);
        },
        onActivate: choose,
        oneClick: true,
        render: (it: TerminalChoice, r: CardRow) => h(Box, { flexGrow: 1, columnGap: 2 }, h(Text, { fg: it.ok ? r.fg : r.muted, bold: r.selected, wrap: 'truncate' }, it.label), h(Spacer, null), h(Text, { fg: r.muted, wrap: 'truncate' }, it.id === current ? (tier >= 1 ? '✓' : 'in use') : it.note)),
        width: Math.min(56, width),
        rows,
        focusId: 'settings.terminal',
        autoFocus: true,
        keymap: SETTINGS_KEYMAP,
      }),
  });
}
