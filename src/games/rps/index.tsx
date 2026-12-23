import { Box, Text } from 'ink';
import React, { useEffect, useRef, useState } from 'react';
import { banter } from '../../engine/util/talk-lines.js';
import { claudeChooseMove, opponentGlyph, opponentLabel, opponentName, type Opponent } from '../../ai/claude.js';
import { recordResult } from '../../core/scores.js';
import { BlockText, blockLines, blockWidth, miniLines } from '../../ui/BlockFont.js';
import { GameFrame, Headline, Keycap, OpponentBubble, OpponentSelect, Pill, ResultPanel, Sparkles, Spinner } from '../../ui/components.js';
import { Grid } from '../../ui/Grid.js';
import { useFrame, useGameArea, useGameInput } from '../../ui/hooks.js';
import { colors, mix, onColor, pulse, shade } from '../../ui/theme.js';
import type { GameDef, GameProps } from '../types.js';
import { CLAUDE_PALETTE, HAND_PX_H, HAND_PX_W, YOU_PALETTE, fadePalette, handCells } from './art.js';
import { MOVES, WIN_TARGET, countMoves, judge, localMove, matchWinner, patternQuip, type Move, type Side } from './logic.js';

type Phase = 'select' | 'commit' | 'pick' | 'count' | 'reveal' | 'over';
interface RoundLog {
  you: Move;
  claude: Move;
  result: Side;
}

const YOU = colors.cyan;
const CLAUDE = colors.claude;
const DRAW = colors.warning;
const COUNT_WORDS = ['ROCK', 'PAPER', 'SCISSORS', 'SHOOT!'];
const COUNT_COLORS = [colors.soft, colors.info, colors.pink, colors.gold];
const BEAT_MS = 350;
const COUNT_MS = BEAT_MS * COUNT_WORDS.length;
/** Pixel canvas for the big hands: room for the hand to pump up and down. */
const CANVAS_PX = HAND_PX_H + 4;
const VERB: Record<Move, string> = { rock: 'crushes', paper: 'covers', scissors: 'cut' };
const MOVE_COLOR: Record<Move, string> = { rock: colors.soft, paper: colors.info, scissors: colors.pink };
const sideColor = (s: Side) => (s === 'you' ? YOU : s === 'claude' ? CLAUDE : DRAW);

// Small hands for narrow terminals. Drawn facing right (yours); the opponent's are mirrored.
const HAND_W = 18;
const HAND_H = 6;
const ART: Record<Move, string[]> = {
  rock: ['    _______', "---'   ____)", '      (_____)', '      (_____)', '      (____)', '---.__(___)'],
  paper: ['    _______', "---'   ____)____", '          ______)', '          _______)', '         _______)', '---.__________)'],
  scissors: ['    _______', "---'   ____)____", '          ______)', '       __________)', '      (____)', '---.__(___)'],
};
const MIRROR: Record<string, string> = { '(': ')', ')': '(', '/': '\\', '\\': '/' };
const mirrorLine = (s: string) => [...s].reverse().map((ch) => MIRROR[ch] ?? ch).join('');
const pad = (s: string, w: number) => s.padEnd(w).slice(0, w);

const REACT = {
  you: ['Ugh. Fine, that one is yours.', 'Lucky. Do not get used to it.', 'Okay, I did not see that coming.'],
  claude: ['Read you like a book.', 'Predictable. Thank you.', 'Paper-thin strategy on your part.'],
  draw: ['Great minds throw alike.', 'A tie. Suspicious, honestly.'],
};
const pick = <T,>(xs: T[]): T => xs[Math.floor(Math.random() * xs.length)]!;

/** Why a round went the way it did: "PAPER covers ROCK". */
function reason(l: RoundLog): string {
  if (l.result === 'draw') return `${l.you.toUpperCase()} meets ${l.you.toUpperCase()}`;
  const [w, lo] = l.result === 'you' ? [l.you, l.claude] : [l.claude, l.you];
  return `${w.toUpperCase()} ${VERB[w]} ${lo.toUpperCase()}`;
}

/** The little "+1" banner: sparks fly outward right after the reveal. */
function burst(result: Side, since: number, f: number): string {
  if (result === 'draw') return '· · even · ·';
  const n = since < 300 ? 1 : since < 700 ? 2 : 3;
  const sp = f % 2 ? '✦' : '✧';
  const pad = ' '.repeat(Math.max(0, 3 - n));
  return `${pad}${Array(n).fill(sp).join(' ')} +1 ${Array(n).fill(sp).join(' ')}${pad}`;
}

// ---------------------------------------------------------------- pieces

function BigHand({
  move,
  mirror,
  offsetPx,
  look,
  f,
  glow,
  stage = true,
}: {
  move: Move;
  mirror: boolean;
  offsetPx: number;
  look: 'normal' | 'idle' | 'win' | 'lose' | 'draw';
  f: number;
  /** Extra stage flash (0..1), e.g. the SHOOT! impact. */
  glow?: number;
  stage?: boolean;
}) {
  const base = mirror ? CLAUDE_PALETTE : YOU_PALETTE;
  const accent = mirror ? CLAUDE : YOU;
  const palette = look === 'lose' ? fadePalette(base, colors.bg, 0.55) : look === 'idle' ? fadePalette(base, colors.bg, 0.2) : base;
  let halo: string | undefined;
  if (look === 'win') halo = mix(shade(accent, 0.55), accent, pulse(f, 8) * 0.6);
  else if (look === 'draw') halo = mix(shade(DRAW, 0.5), DRAW, pulse(f, 8) * 0.6);
  else if (glow && glow > 0) halo = mix(shade(accent, 0.6), colors.cream, glow * 0.7);
  // A faint tinted "spotlight" behind each hand gives the arena some depth.
  const tint = look === 'win' ? 0.3 : look === 'lose' ? 0.03 : 0.14;
  const peak = tint + (glow ?? 0) * 0.15;
  // Radial falloff: brightest behind the hand, melting into the terminal background at the edges.
  const haloBg = stage
    ? (x: number, y: number) => {
        const dx = (x - HAND_PX_W / 2) / (HAND_PX_W / 2);
        const dy = (y - CANVAS_PX / 2) / (CANVAS_PX / 2);
        const a = peak * Math.max(0, 1 - (dx * dx + dy * dy) * 0.9);
        return a < 0.035 ? undefined : mix(colors.bg, accent, a);
      }
    : undefined;
  return <Grid cells={handCells({ move, palette, mirror, offsetPx, canvasPxH: CANVAS_PX, halo, haloBg })} />;
}

function SmallHand({ move, mirror, color, lift, lit }: { move: Move; mirror: boolean; color: string; lift: boolean; lit: boolean }) {
  // Winner: brighter and bold. (The loser is passed in already dimmed.)
  const rows = ART[move].map((r) => (mirror ? mirrorLine(pad(r, HAND_W)) : r));
  return (
    <Box flexDirection="column" width={HAND_W}>
      {Array.from({ length: HAND_H + 1 }, (_, i) => (
        <Text key={i} color={lit ? mix(color, colors.cream, 0.35) : color} bold={lit}>
          {pad(rows[i - (lift ? 1 : 0)] ?? '', HAND_W)}
        </Text>
      ))}
    </Box>
  );
}

/** Score in the block font (or the 3-row mini font): you (cyan) : the opponent (orange). The side that just scored flashes. */
function BigScore({ you, claude, flash, f, mini = false }: { you: number; claude: number; flash: Side | null; f: number; mini?: boolean }) {
  const lines = mini ? miniLines : blockLines;
  const a = lines(String(you));
  const b = lines(String(claude));
  const colon = lines(':');
  const on = f % 4 < 2;
  const cY = flash === 'you' && on ? colors.cream : YOU;
  const cC = flash === 'claude' && on ? colors.cream : CLAUDE;
  return (
    <Box flexDirection="column" flexShrink={0}>
      {a.map((_, r) => (
        <Text key={r} bold>
          <Text color={mix(cY, colors.cream, r / (a.length * 2.5))}>{a[r]}</Text>
          <Text color={colors.dim}>{`  ${colon[r]}  `}</Text>
          <Text color={mix(cC, colors.cream, r / (a.length * 2.5))}>{b[r]}</Text>
        </Text>
      ))}
    </Box>
  );
}

function Pips({ n, color, big = false }: { n: number; color: string; big?: boolean }) {
  return (
    <Text>
      {Array.from({ length: WIN_TARGET }, (_, i) => (
        <Text key={i} color={i < n ? color : colors.faint} bold>
          {i < n ? '●' : '○'}
          {big && i < WIN_TARGET - 1 ? ' ' : ''}
        </Text>
      ))}
    </Text>
  );
}

/** One chip per round: ` 3 R·P ` colored by who took it. */
function HistoryStrip({ log, max }: { log: RoundLog[]; max: number }) {
  const shown = log.slice(-max);
  const skipped = log.length - shown.length;
  return (
    <Text wrap="truncate">
      <Text color={colors.dim}>ROUNDS </Text>
      {skipped > 0 && <Text color={colors.dim}>… </Text>}
      {shown.length === 0 && <Text color={colors.soft}>none yet</Text>}
      {shown.map((l, i) => {
        const bg = l.result === 'you' ? shade(YOU, 0.35) : l.result === 'claude' ? shade(CLAUDE, 0.25) : shade(DRAW, 0.45);
        return (
          <Text key={i}>
            <Text backgroundColor={bg} color={onColor(bg)} bold>
              {` ${skipped + i + 1} `}
              {l.you[0]!.toUpperCase()}
              <Text color={mix(onColor(bg), bg, 0.4)}>·</Text>
              {l.claude[0]!.toUpperCase()}{' '}
            </Text>
            <Text> </Text>
          </Text>
        );
      })}
    </Text>
  );
}

/** What the opponent has learned about you: how often you throw each move. */
function HabitPanel({ history, width, opponent }: { history: Move[]; width: number; opponent: Opponent }) {
  const who = opponentName(opponent);
  const counts = countMoves(history);
  const total = Math.max(1, history.length);
  const barW = Math.max(6, width - 16);
  return (
    <Box flexDirection="column" width={width} borderStyle="round" borderColor={shade(CLAUDE, 0.4)} paddingX={1}>
      <Text color={CLAUDE} bold>
        {`${opponentGlyph(opponent)} ${who.toUpperCase()}'S NOTES`}
      </Text>
      <Text color={colors.dim}>your throws so far</Text>
      <Text> </Text>
      {MOVES.map((m) => {
        const n = counts[m];
        const fill = Math.round((n / total) * barW);
        return (
          <Box key={m} flexDirection="column">
            <Text>
              <Text color={MOVE_COLOR[m]} bold>
                {m.toUpperCase().padEnd(9)}
              </Text>
              <Text color={colors.text} bold>
                {String(n).padStart(2)}
              </Text>
              <Text color={colors.dim}>{`  ${history.length ? Math.round((n / total) * 100) : 0}%`}</Text>
            </Text>
            <Text>
              <Text color={MOVE_COLOR[m]}>{'█'.repeat(fill)}</Text>
              <Text color={colors.surfaceHi}>{'░'.repeat(barW - fill)}</Text>
            </Text>
          </Box>
        );
      })}
      <Text> </Text>
      <Text color={colors.soft} wrap="wrap">
        {history.length < 3 ? 'Too early to read you.' : `Mix it up: ${who} counters your habits.`}
      </Text>
    </Box>
  );
}

// ---------------------------------------------------------------- game

function RPS({ onExit }: GameProps) {
  const area = useGameArea();
  const [phase, setPhaseState] = useState<Phase>('select');
  // Keys can arrive faster than React re-renders (a burst like r→p or ⏎→⏎). The input handler
  // reads the live phase from this ref, which setPhase updates synchronously.
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const setPhase = (p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  };
  const frame = useFrame(phase === 'count' ? 50 : 110);
  const [opponent, setOpponent] = useState<Opponent>({ kind: 'local', level: 'normal' });
  const [round, setRound] = useState(1);
  const [score, setScore] = useState({ you: 0, claude: 0 });
  const [yourMove, setYourMove] = useState<Move | null>(null);
  const [claudeMove, setClaudeMove] = useState<Move | null>(null);
  const [result, setResult] = useState<Side | null>(null);
  const [say, setSay] = useState(banter('greet'));
  const [matchResult, setMatchResult] = useState<'you' | 'claude' | null>(null);
  const [log, setLog] = useState<RoundLog[]>([]);
  // Your throws across the whole session (the local bot and a real model learn from them).
  const history = useRef<Move[]>([]);
  const queued = useRef<Move | null>(null);
  const countStart = useRef(0);
  const revealAt = useRef(0);

  // The opponent commits first: at the start of each round, choose a move before you throw.
  useEffect(() => {
    if (phase !== 'commit') return;
    const ctrl = new AbortController();
    let cancelled = false;
    const h = [...history.current];
    const started = Date.now();
    if (Math.random() < 0.4) setSay(banter('thinking'));
    (async () => {
      let move: Move | undefined;
      if (opponent.kind === 'real') {
        const res = await claudeChooseMove({
          game: 'Rock Paper Scissors',
          state: `Round ${round}. Score: you ${score.you}, Claude ${score.claude}. Your throws so far, oldest first: ${h.join(', ') || 'none yet'}. You commit before the human throws.`,
          legalMoves: [...MOVES],
          model: opponent.model,
          hint: 'Try to predict the human from their habits. Stay unpredictable where it matters.',
          signal: ctrl.signal,
        });
        if (res) {
          move = res.move as Move;
          if (res.say) setSay(res.say);
        }
      }
      move ??= localMove(h, opponent.kind === 'local' ? opponent.level : 'hard');
      const quip = patternQuip(h);
      if (quip && Math.random() < 0.6) setSay(quip);
      await new Promise((r) => setTimeout(r, Math.max(0, 500 + Math.random() * 400 - (Date.now() - started))));
      if (cancelled) return;
      setClaudeMove(move);
      setPhase('pick');
    })();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  function throwMove(m: Move) {
    countStart.current = Date.now();
    setYourMove(m);
    setPhase('count');
  }

  // A throw pressed while the opponent was still committing is played as soon as the round is ready.
  useEffect(() => {
    if (phase !== 'pick' || !queued.current) return;
    const m = queued.current;
    queued.current = null;
    throwMove(m);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // The countdown runs for COUNT_MS, then the round resolves.
  useEffect(() => {
    if (phase !== 'count') return;
    const id = setTimeout(() => {
      const y = yourMove!;
      const c = claudeMove!;
      const r = judge(y, c);
      const ns = { you: score.you + (r === 'you' ? 1 : 0), claude: score.claude + (r === 'claude' ? 1 : 0) };
      history.current.push(y);
      revealAt.current = Date.now();
      setLog((l) => [...l, { you: y, claude: c, result: r }]);
      setScore(ns);
      setResult(r);
      const mw = matchWinner(ns);
      if (mw) {
        setMatchResult(mw);
        recordResult(game.id, mw === 'you' ? 'win' : 'loss');
        setSay(banter(mw === 'you' ? 'humanWins' : 'claudeWins'));
        setPhase('over');
      } else {
        setSay(pick(REACT[r === 'draw' ? 'draw' : r === 'you' ? 'you' : 'claude']));
        setPhase('reveal');
      }
    }, COUNT_MS);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  function startRound() {
    setRound((r) => r + 1);
    setYourMove(null);
    setClaudeMove(null);
    setResult(null);
    setPhase('commit');
  }

  function startMatch(o: Opponent) {
    setOpponent(o);
    history.current = [];
    queued.current = null;
    setScore({ you: 0, claude: 0 });
    setMatchResult(null);
    setSay(banter('greet'));
    setResult(null);
    setYourMove(null);
    setClaudeMove(null);
    setLog([]);
    setRound(1);
    setPhase('commit');
  }

  useGameInput(
    (input, key) => {
      const phase = phaseRef.current;
      if (phase === 'over') {
        if (key.return || input === ' ') startMatch(opponent);
        if (input === 'q' || key.escape) onExit();
        return;
      }
      if (input === 'q' || key.escape) return onExit();
      const m = KEY_MOVE[input];
      if (m) {
        if (phase === 'pick') throwMove(m);
        else if (phase === 'commit') queued.current = m;
        else if (phase === 'reveal') {
          queued.current = m;
          startRound();
        }
        return;
      }
      if (phase === 'reveal' && (key.return || input === ' ')) startRound();
    },
    phase !== 'select',
  );

  if (phase === 'select') {
    return (
      <OpponentSelect
        gameId={game.id}
        title={game.title}
        icon={game.icon}
        description={game.description}
        accent={game.color}
        onBack={onExit}
        onSelect={(o) => startMatch(o)}
      />
    );
  }

  // ---------------------------------------------------------- layout
  const inner = area.rows - 4; // GameFrame borders + the status row
  const W = area.columns - 4;
  const big = W >= 2 * (HAND_PX_W + 2) + 26 && inner >= 22;
  const bigHead = big && inner >= 26;
  const side = big && W >= 2 * (HAND_PX_W + 2) + 30 + 32 && inner >= 30;
  const roomy = big && inner >= 32;

  const counting = phase === 'count';
  const now = Date.now();
  const elapsed = now - countStart.current;
  const beat = Math.min(COUNT_WORDS.length - 1, Math.floor(elapsed / BEAT_MS));
  const beatP = Math.min(1, (elapsed % BEAT_MS) / BEAT_MS);
  const shoot = counting && beat === COUNT_WORDS.length - 1;
  const revealed = phase === 'reveal' || phase === 'over' || shoot;
  const sinceReveal = now - revealAt.current;
  const winSide: Side | null = phase === 'reveal' ? result : null;
  const last = log[log.length - 1];

  // Fists while counting down; the real hands appear on SHOOT!
  const showYou: Move = revealed && yourMove ? yourMove : 'rock';
  const showClaude: Move = revealed && claudeMove ? claudeMove : 'rock';
  // Pump: hands rise and slam down once per beat; idle hands breathe.
  const pump = (p: number) => Math.round(4 - 4 * Math.sin(Math.PI * p));
  const idleOff = 3 - (Math.floor(frame / 4) % 2);
  // Impact: the winner punches forward, the loser staggers (shakes) for a moment.
  const shake = phase === 'reveal' && sinceReveal < 700 ? frame % 2 : 0;
  const offYou = counting && !shoot ? pump(beatP) : revealed ? (winSide === 'claude' ? 4 + shake : winSide === 'you' ? 1 + (sinceReveal < 400 ? 0 : 1) : 2) : idleOff;
  const offClaude = counting && !shoot ? pump(beatP) : revealed ? (winSide === 'you' ? 4 + shake : winSide === 'claude' ? 1 + (sinceReveal < 400 ? 0 : 1) : 2) : idleOff;
  // Stage flash: SHOOT! slam, then fading over the first 600ms of the reveal.
  const glow = shoot ? 0.6 + 0.4 * (1 - beatP) : phase === 'reveal' && sinceReveal < 600 ? 1 - sinceReveal / 600 : 0;
  const drawn = phase === 'reveal' && result === 'draw';
  const lookYou = winSide === 'you' ? 'win' : winSide === 'claude' ? 'lose' : drawn ? 'draw' : 'normal';
  const lookClaude = winSide === 'claude' ? 'win' : winSide === 'you' ? 'lose' : drawn ? 'draw' : phase === 'commit' || phase === 'pick' ? 'idle' : 'normal';

  // The opponent's name on screen: "Bot" for the local engine, "Claude" only for a real Claude model.
  const who = opponentName(opponent);

  // ---------------------------------------------------------- headline (countdown / result)
  const headW = big ? W - 4 : W - 2;
  let headline: React.ReactNode;
  let subline: React.ReactNode = <Text> </Text>;
  if (phase === 'commit') {
    headline = <Headline text="READY" color={colors.dim} to={colors.soft} maxWidth={big ? headW : 0} />;
    subline = (
      <Text color={colors.soft}>
        <Spinner /> {who} is hiding its throw…
      </Text>
    );
  } else if (phase === 'pick') {
    const c = mix(colors.gold, colors.cream, pulse(frame, 10) * 0.5);
    headline = <Headline text="THROW!" color={c} to={colors.ember} maxWidth={big ? headW : 0} shine={(frame % 30) * 2 - 10} />;
    subline = (
      <Text>
        <Keycap k="R" bg={shade(MOVE_COLOR.rock, 0.55)} />
        <Text color={colors.text}> rock   </Text>
        <Keycap k="P" bg={shade(MOVE_COLOR.paper, 0.55)} />
        <Text color={colors.text}> paper   </Text>
        <Keycap k="S" bg={shade(MOVE_COLOR.scissors, 0.55)} />
        <Text color={colors.text}> scissors</Text>
      </Text>
    );
  } else if (counting) {
    const word = COUNT_WORDS[beat]!;
    const c = COUNT_COLORS[beat]!;
    headline = <Headline text={word} color={c} to={mix(c, colors.cream, 0.6)} maxWidth={big ? headW : 0} shine={shoot ? (frame % 20) * 3 - 6 : undefined} />;
    subline = (
      <Text>
        {COUNT_WORDS.map((_, i) => (
          <Text key={i} color={i <= beat ? COUNT_COLORS[i] : colors.faint} bold>
            {i <= beat ? '◆' : '◇'}
            {i < COUNT_WORDS.length - 1 ? '  ' : ''}
          </Text>
        ))}
      </Text>
    );
  } else if (phase === 'reveal' && last) {
    const c = sideColor(last.result);
    const text = last.result === 'you' ? 'YOU WIN!' : last.result === 'claude' ? `${who.toUpperCase()} WINS` : 'DRAW';
    const flash = sinceReveal < 700 && frame % 4 < 2;
    headline = <Headline text={text} color={flash ? colors.cream : c} to={mix(c, colors.cream, 0.5)} maxWidth={big ? headW : 0} shine={(frame % 40) * 2 - 10} />;
    subline = (
      <Text>
        <Text color={c} bold>
          {reason(last)}
        </Text>
        <Text color={colors.dim}>{'  ·  '}</Text>
        <Keycap k="enter" />
        <Text color={colors.soft}> next round</Text>
      </Text>
    );
  }

  // Compact headlines use the mini font when the big one will not fit.
  const headBox = (
    <Box flexDirection="column" alignItems="center" height={bigHead ? 7 : 4} justifyContent="flex-end">
      {bigHead ? headline : <MiniHead phase={phase} beat={beat} last={last} frame={frame} who={who} />}
      <Box marginTop={bigHead ? 1 : 0}>{subline}</Box>
    </Box>
  );

  // The opponent's level ("normal") or real model ("Sonnet") for the name pills.
  const oppName = opponent.kind === 'local' ? opponent.level : opponentLabel(opponent).replace('Real Claude · ', '');
  const throwLabel = (m: Move | null, who: Side) => {
    if (who === 'claude' && !revealed) {
      return phase === 'commit' ? <Text color={colors.dim}>choosing…</Text> : <Text color={colors.success}>✓ locked in</Text>;
    }
    if (!revealed || !m) return counting ? <Text color={colors.success}>✓ locked in</Text> : <Text color={colors.soft}>your throw?</Text>;
    return (
      <Pill bg={shade(MOVE_COLOR[m], 0.45)} color={colors.cream}>
        {m.toUpperCase()}
      </Pill>
    );
  };

  const center = (w: number) => (
    <Box flexDirection="column" alignItems="center" width={w} height={CANVAS_PX / 2} flexShrink={0}>
      <Text color={colors.dim}>
        ROUND <Text color={colors.cream} bold>{round}</Text>
      </Text>
      <Box marginTop={1} flexShrink={0}>
        <BigScore you={score.you} claude={score.claude} flash={phase === 'reveal' && sinceReveal < 1200 ? result : null} f={frame} />
      </Box>
      <Box flexShrink={0}>
        <Pips n={score.you} color={YOU} big />
        <Text color={colors.dim}>{'   '}</Text>
        <Pips n={score.claude} color={CLAUDE} big />
      </Box>
      <Text color={colors.dim}>FIRST TO {WIN_TARGET}</Text>
      <Text color={phase === 'reveal' ? sideColor(result!) : colors.dim} bold>
        {phase === 'reveal' && sinceReveal < 1600 ? burst(result!, sinceReveal, frame) : ' '}
      </Text>
    </Box>
  );

  const arena = big ? (
    <Box flexDirection="column" alignItems="center">
      <Box>
        <Box width={HAND_PX_W} justifyContent="center">
          <Pill bg={YOU}>YOU</Pill>
        </Box>
        <Box width={W - 2 * HAND_PX_W - 4 - (side ? 34 : 0)} />
        <Box width={HAND_PX_W} justifyContent="center">
          <Pill bg={CLAUDE}>{`${opponentGlyph(opponent)} ${who.toUpperCase()} · ${oppName}`}</Pill>
        </Box>
      </Box>
      <Box>
        <BigHand move={showYou} mirror={false} offsetPx={offYou} look={lookYou} f={frame} glow={glow} />
        {center(W - 2 * HAND_PX_W - 4 - (side ? 34 : 0))}
        <BigHand move={showClaude} mirror offsetPx={offClaude} look={lookClaude} f={frame} glow={glow} />
      </Box>
      <Box>
        <Box width={HAND_PX_W} justifyContent="center">
          {throwLabel(yourMove, 'you')}
        </Box>
        <Box width={W - 2 * HAND_PX_W - 4 - (side ? 34 : 0)} />
        <Box width={HAND_PX_W} justifyContent="center">
          {throwLabel(claudeMove, 'claude')}
        </Box>
      </Box>
    </Box>
  ) : (
    <Box flexDirection="column" alignItems="center">
      <Text>
        <Text color={YOU} bold>
          YOU{' '}
        </Text>
        <Pips n={score.you} color={YOU} />
        <Text color={colors.dim}>{`   ROUND `}</Text>
        <Text color={colors.cream} bold>
          {round}
        </Text>
        <Text>{'   '}</Text>
        <Pips n={score.claude} color={CLAUDE} />
        <Text color={CLAUDE} bold>{` ${opponentGlyph(opponent)} ${who} · ${oppName}`}</Text>
      </Text>
      <Box>
        <SmallHand
          move={showYou}
          mirror={false}
          color={winSide === 'claude' ? shade(YOU, 0.45) : YOU}
          lift={counting && !shoot && beatP < 0.5}
          lit={winSide === 'you' && frame % 4 < 2}
        />
        <Box width={Math.max(4, Math.min(16, W - 2 * HAND_W - 4))} />
        <SmallHand
          move={showClaude}
          mirror
          color={phase === 'commit' || phase === 'pick' ? colors.dim : winSide === 'you' ? shade(CLAUDE, 0.45) : CLAUDE}
          lift={counting && !shoot && beatP < 0.5}
          lit={winSide === 'claude' && frame % 4 < 2}
        />
      </Box>
    </Box>
  );

  const bubbleW = Math.min(big ? 64 : 56, W - 4);
  const bubble = <OpponentBubble opponent={opponent} text={say} thinking={phase === 'commit'} width={bubbleW} />;

  const statusLeft = (
    <Text>
      <Text color={colors.dim}>ROUND </Text>
      <Text color={colors.cream} bold>
        {round}
      </Text>
      <Text color={colors.dim}>{'  ·  '}</Text>
      {phase === 'commit' ? (
        <Text color={colors.claudeLight}>{who} is choosing</Text>
      ) : phase === 'pick' ? (
        <Text color={colors.gold} bold>
          Your throw!
        </Text>
      ) : counting ? (
        <Text color={colors.text}>Rock… paper… scissors…</Text>
      ) : phase === 'reveal' ? (
        <Text color={sideColor(result!)} bold>
          {result === 'you' ? 'Point to you' : result === 'claude' ? `Point to ${who}` : 'Draw, replay'}
        </Text>
      ) : (
        <Text color={matchResult === 'you' ? colors.success : CLAUDE} bold>
          Match over
        </Text>
      )}
    </Text>
  );
  const statusRight = (
    <Text>
      <Text color={colors.dim}>FIRST TO </Text>
      <Text color={colors.cream} bold>
        {WIN_TARGET}
      </Text>
      <Text color={colors.dim}>{'   VS '}</Text>
      <Text color={CLAUDE} bold>
        {opponentLabel(opponent)}
      </Text>
    </Text>
  );

  const hints =
    phase === 'over'
      ? [
          { key: 'enter', label: 'new match' },
          { key: 'q', label: 'menu' },
        ]
      : [
          { key: 'r', label: 'rock' },
          { key: 'p', label: 'paper' },
          { key: 's', label: 'scissors' },
          { key: 'enter', label: 'next round' },
          { key: 'q', label: 'menu' },
        ];

  if (phase === 'over') {
    const won = matchResult === 'you';
    const flank = W >= 2 * HAND_PX_W + 44 && inner >= 28;
    return (
      <GameFrame title={game.title} icon={game.icon} accent={game.color} left={statusLeft} right={statusRight} hints={hints}>
        <Box flexDirection="column" alignItems="center">
          {flank && won && (
            <Box marginBottom={1}>
              <Sparkles width={Math.min(W - 4, 60)} f={frame} />
            </Box>
          )}
          <Box alignItems="center">
          {flank && last && <BigHand move={last.you} mirror={false} offsetPx={won ? 1 : 4} look={won ? 'win' : 'lose'} f={frame} />}
          <ResultPanel
            title={won ? 'YOU WIN!' : `${who.toUpperCase()} WINS`}
            color={won ? colors.success : CLAUDE}
            lines={[
              <Box key="s" flexDirection="column" alignItems="center">
                {inner >= 22 ? (
                  <BigScore you={score.you} claude={score.claude} flash={null} f={frame} mini />
                ) : (
                  <Text bold>
                    <Text color={YOU}>{score.you}</Text>
                    <Text color={colors.dim}> : </Text>
                    <Text color={CLAUDE}>{score.claude}</Text>
                  </Text>
                )}
              </Box>,
              <Text key="r" color={colors.soft}>
                {last ? `Final round: ${reason(last)}` : ''}
                <Text color={colors.dim}>{`  ·  ${log.length} rounds`}</Text>
              </Text>,
              ...(inner >= 24 ? [<HistoryStrip key="h" log={log} max={Math.max(3, Math.floor((Math.min(W, 80) - 12) / 8))} />] : []),
            ]}
            hints={[
              { key: 'enter', label: 'new match' },
              { key: 'q', label: 'menu' },
            ]}
          />
          {flank && last && <BigHand move={last.claude} mirror offsetPx={won ? 4 : 1} look={won ? 'lose' : 'win'} f={frame} />}
          </Box>
          {inner >= 26 && <Box marginTop={1}>{bubble}</Box>}
        </Box>
      </GameFrame>
    );
  }

  const main = (
    <Box flexDirection="column" alignItems="center">
      {headBox}
      <Box marginTop={roomy ? 2 : bigHead ? 1 : 0}>{arena}</Box>
      {big && (
        <Box marginTop={1}>
          <HistoryStrip log={log} max={Math.max(3, Math.floor((W - (side ? 40 : 6) - 8) / 8))} />
        </Box>
      )}
      <Box marginTop={roomy ? 2 : bigHead ? 1 : 0}>{bubble}</Box>
    </Box>
  );

  return (
    <GameFrame title={game.title} icon={game.icon} accent={game.color} left={statusLeft} right={statusRight} hints={hints}>
      {side ? (
        <Box>
          {main}
          <Box marginLeft={2} flexDirection="column" justifyContent="center">
            <HabitPanel history={history.current} width={32} opponent={opponent} />
          </Box>
        </Box>
      ) : (
        main
      )}
    </GameFrame>
  );
}

/** Headline for small terminals: the 3-row mini font, or a pill when even that is too wide. */
function MiniHead({ phase, beat, last, frame, who }: { phase: Phase; beat: number; last?: RoundLog; frame: number; who: string }) {
  let text = 'READY';
  let c: string = colors.dim;
  if (phase === 'pick') (text = 'THROW!'), (c = mix(colors.gold, colors.cream, pulse(frame, 10) * 0.5));
  else if (phase === 'count') (text = COUNT_WORDS[beat]!), (c = COUNT_COLORS[beat]!);
  else if (phase === 'reveal' && last) {
    text = last.result === 'you' ? 'YOU WIN!' : last.result === 'claude' ? `${who.toUpperCase()} WINS` : 'DRAW';
    c = sideColor(last.result);
  }
  if (blockWidth(text, true) > 60) return <Pill bg={c}>{text}</Pill>;
  return <BlockText text={text} from={c} to={mix(c, colors.cream, 0.5)} mini />;
}

const KEY_MOVE: Record<string, Move> = { r: 'rock', '1': 'rock', p: 'paper', '2': 'paper', s: 'scissors', '3': 'scissors' };

export const game: GameDef = {
  id: 'rps',
  title: 'Rock Paper Scissors',
  icon: '◐',
  color: '#F28FB4',
  category: 'quick',
  tagline: 'First to three. The bot commits first and reads your habits.',
  description:
    'Best of a race to three. The bot commits its throw before yours, then studies your habits. Stay unpredictable: on Hard it predicts your next throw from your last two.',
  controls: 'r rock · p paper · s scissors · enter next round',
  vsClaude: true,
  component: RPS,
};
