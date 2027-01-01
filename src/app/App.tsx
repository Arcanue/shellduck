import { Box, Text, useApp } from 'ink';
import React, { useEffect, useRef, useState } from 'react';
import { loadConfig } from '../core/config.js';
import { desktopNotify } from '../core/notify.js';
import { claimOnce } from '../core/instances.js';
import { inHub } from '../core/mode.js';
import { readSessions, type SessionStatus } from '../core/status.js';
import { GAMES, MENU_GAMES } from '../games/index.js';
import { useInterval, useTerminalSize } from '../ui/hooks.js';
import { colors } from '../ui/theme.js';
import { AppContext } from './context.js';
import { newAlerts, pruneAlerts, type Alert } from './alerts.js';
import { DoneAlert } from './DoneAlert.js';
import { setExitReason } from './exit.js';
import { Header } from './Header.js';
import { Menu } from './Menu.js';
import { Settings } from './Settings.js';
import { Transition } from './Transition.js';

export interface AppProps {
  initialGame?: string;
  /** The Claude session this game sits next to (/play). */
  sessionId?: string;
  /** Open on the "surprise me" roulette (`dist/cli.js random`). */
  surprise?: boolean;
  /** Running inside Claude Code's own terminal (the /play command): quitting returns to Claude. */
  embedded?: boolean;
  /** Open on the settings screen (`sudocade settings`). */
  openSettings?: boolean;
}

type Screen = { kind: 'menu' } | { kind: 'game'; id: string } | { kind: 'settings' };

export function App({ initialGame, sessionId, surprise = false, embedded = false, openSettings = false }: AppProps) {
  const { exit } = useApp();
  // `sudocade classic` from the hub (SUDOCADE_CLASSIC=1, src/core/mode.ts): the hub owns the branding, the
  // session alerts and progression, so the game runs alone: no legacy header, no session polling or
  // alerts (bell, desktop notification, "Claude is done" screen), and quitting the game goes straight
  // back to the hub.
  const [hub] = useState(() => inHub());
  // Once every classic game is ported the menu lists nothing (CR-01): a game started from the command
  // line ends the app when it is left, and the menu screen says where the games went and exits.
  const noMenu = MENU_GAMES.length === 0;
  const singleGame = (hub || noMenu) && initialGame !== undefined;
  const [screen, setScreen] = useState<Screen>(() => {
    if (openSettings) return { kind: 'settings' };
    const g = GAMES.find((x) => x.id === initialGame);
    return g ? { kind: 'game', id: g.id } : { kind: 'menu' };
  });
  /** A screen change in flight: the sweep covers the old screen, swaps at its midpoint, uncovers. */
  const [transition, setTransition] = useState<{ to: Screen; color: string; key: number } | null>(null);
  const { columns, rows } = useTerminalSize();
  const go = (to: Screen, color: string) => {
    if (transition) return;
    setTransition({ to, color, key: Date.now() });
  };
  const [selected, setSelected] = useState(() => Math.max(0, MENU_GAMES.findIndex((g) => g.id === initialGame)));
  // Every game (a window, `sudocade play`, a terminal) follows every Claude terminal the old hooks report.
  const [sessions, setSessions] = useState<SessionStatus[]>(() => (hub ? [] : readSessions()));
  /** Newest last. Several Claude terminals can finish close together: none is lost. */
  const [alerts, setAlerts] = useState<Alert[]>([]);
  // The roulette runs once, on the first menu only (not every time you come back from a game).
  const [spinOnOpen, setSpinOnOpen] = useState(surprise);
  const prev = useRef(new Map(sessions.map((s) => [s.sessionId, s.state])));

  // Watch Claude Code sessions (written by the old hooks) and raise an alert on transitions. Never
  // inside the hub, which has its own sessions and alerts.
  useInterval(() => {
    let next: SessionStatus[];
    try {
      next = readSessions();
    } catch {
      return; // a half-written file or a vanished folder: try again next tick
    }
    setSessions(next);
    const fresh = newAlerts(prev.current, next);
    prev.current = new Map(next.map((s) => [s.sessionId, s.state]));
    setAlerts((cur) => {
      const kept = pruneAlerts(cur, next).filter((a) => !fresh.some((f) => f.session.sessionId === a.session.sessionId));
      return kept.length === cur.length && fresh.length === 0 ? cur : [...kept, ...fresh];
    });
    for (const a of fresh) announce(a);
  }, hub ? null : 500);

  function announce(a: Alert) {
    const cfg = loadConfig();
    if (cfg.bell) process.stdout.write('\x07');
    // Every open game sees the same finish; only the first one pops a desktop notification.
    const key = `${a.session.sessionId}-${a.kind}-${a.session.updatedAt}`;
    if (cfg.desktopNotify && claimOnce(key)) {
      desktopNotify(
        a.kind === 'done' ? 'Claude is done ✻' : 'Claude needs you ✻',
        a.kind === 'done' ? `Finished working on ${a.session.project}` : a.session.message ?? a.session.project,
      );
    }
  }

  const alert = alerts[alerts.length - 1] ?? null;
  const others = alerts.slice(0, -1);
  /** "Back to Claude" means something only for the session we sit next to. */
  const ownAlert = !!alert && (!sessionId || alert.session.sessionId === sessionId);

  const game = screen.kind === 'game' ? GAMES.find((g) => g.id === screen.id) : undefined;
  const Game = game?.component;

  return (
    <AppContext.Provider value={{ paused: alert !== null, sessions }}>
      <Box flexDirection="column">
        {!hub && <Header />}
        {alert && (
          <DoneAlert
            alert={alert}
            others={others}
            canFocusClaude={ownAlert && embedded}
            onBackToClaude={() => {
              setExitReason('claude');
              exit();
            }}
            onKeepPlaying={() => setAlerts([])}
            onQuit={() => exit()}
          />
        )}
        <Box display={alert ? 'none' : 'flex'}>
          {Game && game ? (
            <Game key={game.id} onExit={() => (singleGame ? exit() : go({ kind: 'menu' }, game.color))} />
          ) : screen.kind === 'settings' ? (
            <Settings active={!alert && !transition} onBack={() => (openSettings || noMenu ? exit() : go({ kind: 'menu' }, colors.claude))} />
          ) : noMenu ? (
            <NoClassicGames onDone={() => exit()} />
          ) : (
            <Menu
                active={!alert && !transition}
                games={MENU_GAMES}
                selected={selected}
                onSelect={setSelected}
                onPlay={(g) => {
                  setSpinOnOpen(false);
                  setSelected(MENU_GAMES.indexOf(g));
                  go({ kind: 'game', id: g.id }, g.color);
                }}
                onSettings={() => go({ kind: 'settings' }, colors.claude)}
                onQuit={() => exit()}
                autoSpin={spinOnOpen}
              />
          )}
          {transition && !alert && (
            <Transition
              key={transition.key}
              color={transition.color}
              width={columns}
              height={Math.max(1, rows - 1)}
              onSwitch={() => setScreen(transition.to)}
              onDone={() => setTransition(null)}
            />
          )}
        </Box>
      </Box>
    </AppContext.Provider>
  );
}

/** The menu screen with no classic game left: every game runs in the hub now. */
function NoClassicGames({ onDone }: { onDone: () => void }) {
  const done = useRef(onDone);
  useEffect(() => {
    done.current();
  }, []);
  return <Text>Every game now runs in the Sudocade hub. Run `sudocade` to open it.</Text>;
}
