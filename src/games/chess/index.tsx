import { Box, Text } from 'ink';
import React, { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { banter, type BanterMood } from '../../engine/util/talk-lines.js';
import { claudeChooseMove, opponentGlyph, opponentLabel, opponentName, type Opponent } from '../../ai/claude.js';
import { recentAward, type Award } from '../../core/profile.js';
import { recordResult } from '../../core/scores.js';
import { BlockText, blockLines, blockWidth, miniLines } from '../../ui/BlockFont.js';
import { OpponentBubble, GameFrame, GradientText, Headline, Meter, Pill, Rule, Sparkles, Stat, type Hint } from '../../ui/components.js';
import { VsSelect } from '../../ui/VsSelect.js';
import { Grid, type Cell } from '../../ui/Grid.js';
import { useFrame, useGameArea, useGameInput, useInterval } from '../../ui/hooks.js';
import { colors, mix, onColor, shade, spinnerFrames } from '../../ui/theme.js';
import type { GameDef, GameProps } from '../types.js';
import {
  BLACK_ON_TERM,
  DARK,
  GLYPH,
  LIGHT,
  SIZES,
  WHITE_ON_TERM,
  boardHeight,
  boardWidth,
  capturedGlyphs,
  pieceShowcase,
  pieceTile,
  renderBoard,
  type BoardSize,
} from './board.js';
import { chooseMove, isMateScore, mateIn } from './classic-ai.js';
import {
  BISHOP,
  KING,
  KNIGHT,
  PIECE_NAME,
  Position,
  QUEEN,
  ROOK,
  WHITE,
  asciiBoard,
  capturedBy,
  gameStatus,
  legalMoves,
  materialBalance,
  moveFlags,
  moveFrom,
  movePromo,
  moveTo,
  moveToSan,
  sanMoves,
  sanToMove,
  sqName,
  FLAG_CASTLE,
  type EndReason,
  type Move,
  type Side,
  type Status,
} from './logic.js';

type Phase = 'select' | 'color' | 'play' | 'over';
type Promo = { from: number; to: number; idx: number };
type Who = 'human' | 'claude' | 'draw';

interface GameState {
  pos: Position;
  sans: string[];
  /** Move number and side to move of the starting position (for numbering the move list). */
  startFull: number;
  startBlack: boolean;
}

/** The state the input handler reads; see `live` in Chess. */
interface Live {
  phase: Phase;
  colorIdx: number;
  human: Side;
  g: GameState;
  cursor: number;
  selected: number | null;
  promo: Promo | null;
  thinking: boolean;
  manualFlip: boolean;
}

const PROMOS = [QUEEN, ROOK, BISHOP, KNIGHT];
const PROMO_KEYS = ['q', 'r', 'b', 'n'];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const pickOne = <T,>(xs: T[]): T => xs[Math.floor(Math.random() * xs.length)]!;

// Chess-flavored lines on top of the shared banter.
const LINES = {
  greet: [
    'Fresh board, clean slate. May the best mind win.',
    "I've been told I play a mean Sicilian. Let's find out.",
    'Pieces polished, clock running. Your agent can wait.',
  ],
  claudeCapture: ['Yoink. That {p} is mine now.', "I'll take that {p}, thanks.", 'Your {p} looked lonely.', 'Nom. One {p}, to go.', 'Collecting {p}s, as one does.'],
  humanCapture: ['Hey, I needed that {p}!', 'Ouch. My poor {p}.', 'Fine, keep the {p}. For now.', 'Okay, that {p} stung.'],
  claudeCheck: ['Check! Mind your king.', 'Check. Your king looks nervous.', 'Knock knock. Check.', 'Check! Where will your king hide?'],
  humanCheck: ['Check?! Rude.', 'Whoa, personal space!', 'My king is fine. Totally fine.', 'Check… noted. Plotting revenge.'],
  claudeCastle: ['Tucking my king in for the night.', 'Castle time. Safety first.', 'King to the bunker.'],
  humanCastle: ['Castling? Sensible.', 'Safe king, happy king.'],
  promo: ['A new queen is born!', 'Promotion! Look at that pawn go.', 'From humble pawn to royalty.'],
  claudeMating: ['I see a forced mate. Sorry!', 'Mate in {n}. I can feel it.', 'This is where it ends, friend.'],
  blunder: ['Was that piece a gift? Thank you!', 'Hmm, are you sure about that?', 'Ooh. I think I see something…', 'Bold. Very bold.'],
  strong: ['Oh. That was strong.', 'Hey, that hurt my evaluation!', 'Okay, okay, you can play.', 'Didn’t see that one coming.'],
  claudeWins: ['Checkmate! GG, want a rematch?', 'And that is mate. Good fight!', 'Checkmate. Robots: 1.'],
  humanWins: ['Checkmate?! Brilliant. Well played!', 'You got me. Hats off.', 'Mated by a human. I need a minute.'],
  draw: ['A draw. Honor is shared.', 'Nobody blinked. A draw!', 'Peace treaty signed.'],
};
type LineKey = keyof typeof LINES;
const line = (k: LineKey, vars: Record<string, string | number> = {}) =>
  pickOne(LINES[k]).replace(/\{(\w+)\}/g, (_, v: string) => String(vars[v] ?? ''));
const mixLine = (k: LineKey, mood: BanterMood, chance = 0.6) => (Math.random() < chance ? line(k) : banter(mood));

/** Greedy word wrap, matching how the bubble wraps text. */
function wrapText(text: string, width: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (!cur) cur = word;
    else if (cur.length + 1 + word.length <= width) cur += ' ' + word;
    else {
      out.push(cur);
      cur = word;
    }
    while (cur.length > width) {
      out.push(cur.slice(0, width));
      cur = cur.slice(width);
    }
  }
  if (cur || !out.length) out.push(cur);
  return out;
}

const REASON_TEXT: Record<EndReason, string> = {
  checkmate: 'Checkmate',
  stalemate: 'Stalemate',
  fifty: 'Fifty-move rule',
  repetition: 'Threefold repetition',
  insufficient: 'Insufficient material',
};

interface Layout {
  size: BoardSize;
  panelW: number;
  height: number;
}

function pickLayout(columns: number, rows: number): Layout | null {
  const cw = columns - 4;
  const ch = rows - 4;
  for (const size of SIZES) {
    const bw = boardWidth(size);
    const bh = boardHeight(size);
    const panelW = Math.min(42, cw - bw - 2);
    if (bh <= ch && panelW >= (size.pixel ? 26 : 22)) return { size, panelW, height: bh };
  }
  return null;
}

/** A SAN move with check/mate marks and captures colored. */
function San({ san, color, bold, bg }: { san: string; color: string; bold?: boolean; bg?: string }) {
  const m = /^(.*?)([+#]?)$/.exec(san)!;
  return (
    <Text backgroundColor={bg} bold={bold}>
      <Text color={color}>{m[1]}</Text>
      {m[2] && <Text color={m[2] === '#' ? colors.gold : colors.danger}>{m[2]}</Text>}
    </Text>
  );
}

/**
 * A ribbon that sweeps open across the middle of the board with big block letters ("CHECKMATE"),
 * holds, then closes again so the final position stays visible.
 */
const RIBBON_MS = 3400;
function drawRibbon(cells: Cell[][], text: string, color: string, ms: number, frame: number): void {
  if (ms < 0 || ms >= RIBBON_MS || !cells.length) return;
  const W = cells[0]!.length;
  const big = blockWidth(text) + 6 <= W && cells.length >= 16;
  const lines = big ? blockLines(text) : miniLines(text);
  const tw = lines[0]!.length;
  if (tw + 2 > W) return;
  const H = lines.length + 2;
  const y0 = Math.floor((cells.length - H) / 2);
  const ease = (t: number) => 1 - (1 - Math.max(0, Math.min(1, t))) ** 3;
  const open = ms < RIBBON_MS - 300 ? ease(ms / 260) : ease((RIBBON_MS - ms) / 300);
  const half = (W / 2) * open;
  const band = mix('#0E0906', color, 0.12);
  const tx = Math.floor((W - tw) / 2);
  const shine = (frame * 3) % (tw + 30) - 15;
  for (let y = 0; y < H; y++) {
    const row = cells[y0 + y];
    if (!row) continue;
    for (let x = 0; x < W; x++) {
      if (Math.abs(x + 0.5 - W / 2) > half) continue;
      const old = row[x]!;
      if (y === 0) row[x] = { ch: '▄', fg: color, bg: old.ch === '▀' ? old.fg : old.bg };
      else if (y === H - 1) row[x] = { ch: '▀', fg: color, bg: old.bg };
      else {
        const ch = lines[y - 1]![x - tx] ?? ' ';
        let fg = mix(color, colors.cream, Math.max(0, Math.min(1, (x - tx) / Math.max(1, tw))) * 0.6);
        if (Math.abs(x - tx - shine - (y - 1)) < 2) fg = mix(fg, colors.white, 0.7);
        row[x] = ch === ' ' ? { ch: ' ', bg: band } : { ch, fg, bg: band, bold: true };
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Attract mode for the opponent picker: Scholar's mate replayed on a small board, or a gallery of
// pieces when there's less room.
// ---------------------------------------------------------------------------
const DEMO_SAN = ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#'];
const DEMO_STEP = 1100;
const DEMO_SLIDE = 380;
let demoCache: { positions: Position[]; moves: Move[] } | null = null;
function demoLine() {
  if (demoCache) return demoCache;
  const positions = [Position.start()];
  const moves: Move[] = [];
  for (const san of DEMO_SAN) {
    const p = positions[positions.length - 1]!.clone();
    const m = sanToMove(p, san);
    if (m === null) break;
    p.make(m);
    moves.push(m);
    positions.push(p);
  }
  demoCache = { positions, moves };
  return demoCache;
}

function demoHero(room: { width: number; height: number }, f: number) {
  const boardSize = SIZES.find((sz) => sz.pixel && boardWidth(sz) <= room.width && boardHeight(sz) + 2 <= room.height && sz.sw <= 7);
  if (boardSize) {
    const { positions, moves } = demoLine();
    const n = moves.length;
    const t = Date.now() % ((n + 1) * DEMO_STEP + 2600);
    const step = Math.min(n, Math.floor(t / DEMO_STEP));
    const into = t - step * DEMO_STEP;
    const sliding = step < n && into < DEMO_SLIDE;
    const pos = sliding ? positions[step + 1]! : positions[Math.min(step + (step < n ? 1 : 0), n)]!;
    const m = moves[Math.min(step, n - 1)]!;
    const done = step >= n;
    const st = gameStatus(pos);
    const cells = renderBoard({
      pos,
      size: boardSize,
      flipped: false,
      cursor: null,
      selected: null,
      targets: new Map(),
      preview: true,
      lastMove: [moveFrom(m), moveTo(m)],
      flash: false,
      checkSq: st.check ? pos.kings[pos.turn === WHITE ? 0 : 1]! : null,
      glowSq: done ? pos.kings[0]! : null,
      frame: f,
      slide: sliding ? { from: moveFrom(m), to: moveTo(m), piece: pos.b[moveTo(m)]!, t: into / DEMO_SLIDE } : null,
      burst: !sliding && step < n && capturedBy(positions[step]!, m) && into - DEMO_SLIDE < 520 ? { sq: moveTo(m), t: (into - DEMO_SLIDE) / 520, color: colors.gold } : null,
    });
    if (done) drawRibbon(cells, 'CHECKMATE', colors.gold, Math.min(into, RIBBON_MS - 400), f);
    return {
      width: cells[0]!.length,
      node: (
        <Box flexDirection="column" alignItems="center">
          <Grid cells={cells} />
          <Text>
            <Text color={colors.dim}>{"scholar's mate · "}</Text>
            <Text color={colors.cream} bold>
              {DEMO_SAN.slice(0, Math.min(step + 1, n)).join(' ')}
            </Text>
          </Text>
        </Box>
      ),
    };
  }
  // Gallery: your rival's pieces above yours, a spotlight walking across them.
  const sz = ([[11, 10], [9, 8], [7, 6]] as const).find(([w, h]) => 3 * (w + 6) + 4 <= room.width && h + 4 + 1 <= room.height / 2 - 1);
  if (!sz) return null;
  const [sw, hh] = sz;
  const types = [KING, QUEEN, KNIGHT];
  const lit = Math.floor(f / 8) % 6;
  const row = (white: boolean, r: number) => (
    <Box flexDirection="row" gap={2}>
      {types.map((tp, i) => {
        const on = lit === r * 3 + i;
        return <Grid key={tp} cells={pieceShowcase(tp, white, (r + i) % 2 ? DARK : LIGHT, sw, hh, on ? ACCENT : undefined)} />;
      })}
    </Box>
  );
  return {
    width: 3 * (sw + 6) + 4,
    node: (
      <Box flexDirection="column" alignItems="center">
        {row(false, 0)}
        <Text color={colors.dim}>{'rival  ·  vs  ·  you'}</Text>
        {row(true, 1)}
      </Box>
    ),
  };
}

/** A full-width colored status bar for the side panel. */
function Banner({ width, bg, text, right = '', sweep }: { width: number; bg: string; text: string; right?: string; sweep?: number }) {
  const room = Math.max(0, width - 2 - right.length);
  const t = [...text].length > room ? [...text].slice(0, Math.max(0, room - 1)).join('') + '…' : text;
  if (sweep !== undefined) {
    // A band of light sliding along the bar (the opponent is searching).
    const chars = [...` ${t}${' '.repeat(Math.max(1, room - [...t].length))}${right} `];
    return (
      <Text wrap="truncate" bold>
        {chars.map((ch, i) => {
          const d = Math.abs(i - sweep);
          const b = d < 5 ? mix(bg, colors.claudeLight, 0.45 * (1 - d / 5)) : bg;
          return (
            <Text key={i} backgroundColor={b} color={onColor(bg)}>
              {ch}
            </Text>
          );
        })}
      </Text>
    );
  }
  return (
    <Text backgroundColor={bg} wrap="truncate">
      <Text color={onColor(bg)} bold>
        {' '}
        {t}
        {' '.repeat(Math.max(1, room - [...t].length))}
      </Text>
      <Text color={mix(onColor(bg), bg, 0.35)}>{right} </Text>
    </Text>
  );
}

function Chess({ onExit }: GameProps) {
  const area = useGameArea();
  const frame = useFrame(170);
  const [phase, setPhaseState] = useState<Phase>('select');
  const [opponent, setOpponent] = useState<Opponent>({ kind: 'local', level: 'normal' });
  const [colorIdx, setColorIdxState] = useState(0);
  const [human, setHumanState] = useState<Side>(WHITE);
  const [g, setGState] = useState<GameState>(() => ({ pos: Position.start(), sans: [], startFull: 1, startBlack: false }));
  const [cursor, setCursorState] = useState(52);
  const [selected, setSelectedState] = useState<number | null>(null);
  const [promo, setPromoState] = useState<Promo | null>(null);
  const [say, setSay] = useState(() => line('greet'));
  const [thinking, setThinkingState] = useState(false);
  const [result, setResult] = useState<{ who: Who; reason: EndReason; record: string; award?: Award } | null>(null);
  const [tally, setTally] = useState({ human: 0, claude: 0, draw: 0 });
  const [manualFlip, setManualFlipState] = useState(false);
  const [flashUntil, setFlashUntil] = useState(0);
  const [notice, setNotice] = useState<{ text: string; until: number } | null>(null);
  const [slide, setSlide] = useState<{ from: number; to: number; piece: number; start: number; dur: number } | null>(null);
  const [burst, setBurst] = useState<{ sq: number; start: number; color: string } | null>(null);
  const [confettiAt, setConfettiAt] = useState<number | null>(null);
  const [, setTick] = useState(0);
  const lastScore = useRef<number | null>(null);

  // Keys can arrive faster than React re-renders (key repeat, ←←⏎→→⏎ in one burst). The input
  // handler and the move helpers it calls work from this live copy of the state, which every setter
  // below updates synchronously (and each render re-syncs).
  const live = useRef<Live>({ phase, colorIdx, human, g, cursor, selected, promo, thinking, manualFlip });
  live.current = { phase, colorIdx, human, g, cursor, selected, promo, thinking, manualFlip };
  const mirror =
    <K extends keyof Live>(k: K, set: Dispatch<SetStateAction<Live[K]>>) =>
    (v: SetStateAction<Live[K]>) => {
      const next = typeof v === 'function' ? (v as (prev: Live[K]) => Live[K])(live.current[k]) : v;
      live.current[k] = next;
      set(next);
    };
  const setPhase = mirror('phase', setPhaseState);
  const setColorIdx = mirror('colorIdx', setColorIdxState);
  const setHuman = mirror('human', setHumanState);
  const setG = mirror('g', setGState);
  const setCursor = mirror('cursor', setCursorState);
  const setSelected = mirror('selected', setSelectedState);
  const setPromo = mirror('promo', setPromoState);
  const setThinking = mirror('thinking', setThinkingState);
  const setManualFlip = mirror('manualFlip', setManualFlipState);

  // Fast repaint while a piece slides, a capture bursts, or confetti falls.
  const BURST_MS = 520;
  const CONFETTI_MS = 6000;
  const [endAt, setEndAt] = useState(0);
  const animating = !!slide || !!burst || confettiAt !== null || (phase === 'over' && Date.now() - endAt < RIBBON_MS + 200);
  useInterval(() => {
    const t = Date.now();
    if (slide && t - slide.start >= slide.dur) setSlide(null);
    if (burst && t - burst.start >= BURST_MS + (slide?.dur ?? 0)) setBurst(null);
    if (confettiAt !== null && t - confettiAt >= CONFETTI_MS) setConfettiAt(null);
    setTick((k) => k + 1);
  }, animating ? 40 : null);

  const pos = g.pos;
  const legal = useMemo(() => legalMoves(pos), [pos]);
  const status: Status = useMemo(() => gameStatus(pos), [pos]);
  const myTurn = phase === 'play' && pos.turn === human;
  const flipped = (human !== WHITE) !== manualFlip;
  const claudeSide = -human as Side;

  const flash = (text: string) => setNotice({ text, until: Date.now() + 2200 });
  // Legal moves / status of the live position (the memoised ones when it is the rendered one).
  const legalOf = (p: Position) => (p === pos ? legal : legalMoves(p));
  const statusOf = (p: Position) => (p === pos ? status : gameStatus(p));

  function startGame(idx: number) {
    const side: Side = idx === 0 ? WHITE : idx === 1 ? -1 : Math.random() < 0.5 ? WHITE : -1;
    setHuman(side);
    // Dev aid: CLAUDE_GAME_CHESS_FEN starts from a custom position (handy for snapshots).
    const fen = process.env.CLAUDE_GAME_CHESS_FEN;
    let start = Position.start();
    try {
      if (fen) start = Position.fromFen(fen);
    } catch {
      /* ignore a bad FEN */
    }
    setG({ pos: start, sans: [], startFull: start.full, startBlack: start.turn !== WHITE });
    setCursor(side === WHITE ? 52 : 12); // e2 / e7
    setSelected(null);
    setPromo(null);
    setResult(null);
    setThinking(false);
    setManualFlip(false);
    setNotice(null);
    setSlide(null);
    setBurst(null);
    setConfettiAt(null);
    lastScore.current = null;
    setSay(side === WHITE ? `${line('greet')} You have White.` : `${line('greet')} I'll open.`);
    setPhase('play');
  }

  function finish(st: Status) {
    const { human } = live.current;
    const who: Who = st.winner === human ? 'human' : st.winner === 0 ? 'draw' : 'claude';
    const rec = recordResult(game.id, who === 'human' ? 'win' : who === 'claude' ? 'loss' : 'draw');
    setTally((t) => ({ ...t, [who]: t[who] + 1 }));
    setResult({ who, reason: st.reason!, record: `${rec.wins}W ${rec.losses}L ${rec.draws}D`, award: recentAward() });
    if (who === 'human') setConfettiAt(Date.now());
    setEndAt(Date.now() + 250);
    setSay(who === 'human' ? mixLine('humanWins', 'humanWins') : who === 'claude' ? mixLine('claudeWins', 'claudeWins') : mixLine('draw', 'draw'));
    setThinking(false);
    setSelected(null);
    setPhase('over');
  }

  /** Play a move on the board and react to it. */
  function commit(m: Move, by: 'human' | 'claude', score: number | null = null, modelSaid?: string) {
    const { g, human } = live.current;
    const pos = g.pos;
    const legal = legalOf(pos);
    const san = moveToSan(pos, m, legal);
    const cap = Math.abs(capturedBy(pos, m));
    const np = pos.clone();
    np.make(m);
    setG({ ...g, pos: np, sans: [...g.sans, san] });
    setSelected(null);
    setPromo(null);
    const dur = by === 'claude' ? 320 : 170;
    setSlide({ from: moveFrom(m), to: moveTo(m), piece: np.b[moveTo(m)]!, start: Date.now(), dur });
    // Sparks when a piece is taken, timed to start as the capturing piece arrives.
    if (cap) setBurst({ sq: moveTo(m), start: Date.now() + dur, color: by === 'human' ? colors.info : colors.claude });
    if (by === 'claude') {
      setCursor((c) => (np.b[c]! * human > 0 ? c : moveTo(m)));
      setFlashUntil(Date.now() + 1400);
    }
    const st = gameStatus(np);
    if (st.over) return finish(st);

    const vars = { p: PIECE_NAME[cap] ?? 'piece' };
    const castle = (moveFlags(m) & FLAG_CASTLE) !== 0;
    if (by === 'human') {
      if (san.endsWith('+') && Math.random() < 0.7) setSay(line('humanCheck'));
      else if (movePromo(m) && Math.random() < 0.8) setSay(line('promo'));
      else if (cap && Math.random() < 0.6) setSay(line('humanCapture', vars));
      else if (castle && Math.random() < 0.4) setSay(line('humanCastle'));
      else if (Math.random() < 0.3) setSay(banter('thinking'));
      return;
    }
    if (modelSaid) return setSay(modelSaid);
    const prev = lastScore.current;
    lastScore.current = score;
    if (score !== null && isMateScore(score) && score > 0) setSay(line('claudeMating', { n: mateIn(score) }));
    else if (score !== null && prev !== null && score - prev >= 180) setSay(mixLine('blunder', 'badMove'));
    else if (score !== null && prev !== null && prev - score >= 150) setSay(mixLine('strong', 'goodMove'));
    else if (san.endsWith('+')) setSay(line('claudeCheck'));
    else if (movePromo(m)) setSay(line('promo'));
    else if (cap && Math.random() < 0.75) setSay(line('claudeCapture', vars));
    else if (castle) setSay(line('claudeCastle'));
    else if (Math.random() < 0.25) setSay(banter('taunt'));
  }

  // The opponent's turn: local engine (sliced, so the spinner keeps spinning) or a real model.
  useEffect(() => {
    if (phase !== 'play' || pos.turn === human) return;
    const ctrl = new AbortController();
    let cancelled = false;
    setThinking(true);
    (async () => {
      const started = Date.now();
      await sleep(60); // let the "thinking" state render before the CPU gets busy
      if (cancelled) return;
      let move: Move | null = null;
      let score: number | null = null;
      let said: string | undefined;
      if (opponent.kind === 'real') {
        const side = claudeSide === WHITE ? 'White' : 'Black';
        const last = g.sans[g.sans.length - 1];
        const res = await claudeChooseMove({
          game: 'Chess',
          state: [
            `FEN: ${pos.fen()}`,
            asciiBoard(pos),
            `You play ${side} (${side === 'White' ? 'UPPERCASE' : 'lowercase'} pieces). ${last ? `The human just played ${last}.` : 'You make the first move.'}`,
            g.sans.length ? `Moves so far: ${g.sans.join(' ')}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
          legalMoves: sanMoves(pos).map((x) => x.san),
          model: opponent.model,
          hint: 'Standard chess, moves in SAN. Play sound, strong chess: look at every check, capture and threat; never leave pieces hanging; keep your king safe; deliver mate when you can.',
          signal: ctrl.signal,
        });
        if (cancelled) return;
        if (res) {
          move = sanToMove(pos, res.move);
          said = res.say;
        }
      }
      if (move === null) {
        const r = await chooseMove(pos, opponent.kind === 'local' ? opponent.level : 'normal', () => cancelled);
        if (cancelled || !r) return;
        move = r.move;
        score = r.score;
      }
      const wait = Math.max(0, 450 + Math.random() * 400 - (Date.now() - started));
      await sleep(wait);
      if (cancelled) return;
      setThinking(false);
      commit(move, 'claude', score, said);
    })();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, pos, human]);

  function undo() {
    if (opponent.kind !== 'local') return flash('Undo is for the local engine only');
    const { g, phase, human, thinking } = live.current;
    const pos = g.pos;
    if (!(phase === 'play' && pos.turn === human) || thinking) return;
    if (pos.stack.length < 2) return flash('Nothing to undo yet');
    const np = pos.clone();
    np.unmake();
    np.unmake();
    setG({ ...g, pos: np, sans: g.sans.slice(0, -2) });
    setSelected(null);
    setPromo(null);
    setSlide(null);
    lastScore.current = null;
    setSay(pickOne(['Take-back granted. I’m generous.', 'Rewinding time… done.', 'Fine, try that again.', 'Undo? I saw nothing.']));
  }

  function activate() {
    const { g, phase, human, cursor, selected } = live.current;
    const pos = g.pos;
    if (!(phase === 'play' && pos.turn === human)) return;
    const legal = legalOf(pos);
    const status = statusOf(pos);
    const sq = cursor;
    const own = pos.b[sq]! * human > 0;
    if (selected !== null) {
      if (sq === selected) return setSelected(null);
      const ms = legal.filter((m) => moveFrom(m) === selected && moveTo(m) === sq);
      if (ms.length > 1) return setPromo({ from: selected, to: sq, idx: 0 });
      if (ms.length === 1) return commit(ms[0]!, 'human');
      if (own && legal.some((m) => moveFrom(m) === sq)) return setSelected(sq);
      setSelected(null);
      return flash(status.check ? "Illegal: you're in check" : "That piece can't go there");
    }
    if (!own) return;
    if (!legal.some((m) => moveFrom(m) === sq)) return flash(status.check ? "You're in check!" : 'That piece has no moves');
    setSelected(sq);
  }

  function moveCursor(dRow: number, dCol: number) {
    const { cursor, human, manualFlip } = live.current;
    const s = human !== WHITE !== manualFlip ? -1 : 1;
    const r = (((cursor >> 3) + dRow * s) % 8 + 8) % 8;
    const c = (((cursor & 7) + dCol * s) % 8 + 8) % 8;
    setCursor(r * 8 + c);
  }

  useGameInput((input, key) => {
    const { phase, colorIdx, promo } = live.current;
    if (phase === 'color') {
      if (key.escape || input === 'q') return onExit();
      if (key.upArrow || input === 'k' || input === 'w' || key.leftArrow || input === 'h' || input === 'a') setColorIdx((i) => (i + 2) % 3);
      if (key.downArrow || input === 'j' || input === 's' || key.rightArrow || input === 'l' || input === 'd') setColorIdx((i) => (i + 1) % 3);
      const n = Number(input);
      if (n >= 1 && n <= 3) return startGame(n - 1);
      if (key.return || input === ' ') startGame(colorIdx);
      return;
    }
    if (phase === 'over') {
      if (input === 'r' || key.return) return setPhase('color');
      if (input === 'q' || key.escape) return onExit();
      if (input === 'f') setManualFlip((f) => !f);
      return;
    }
    // play
    if (promo) {
      const k = PROMO_KEYS.indexOf(input.toLowerCase());
      const choose = (i: number) => {
        const m = legalOf(live.current.g.pos).find((x) => moveFrom(x) === promo.from && moveTo(x) === promo.to && movePromo(x) === PROMOS[i]);
        if (m !== undefined) commit(m, 'human');
      };
      if (k >= 0) return choose(k);
      if (key.leftArrow || input === 'h' || input === 'a') setPromo({ ...promo, idx: (promo.idx + 3) % 4 });
      if (key.rightArrow || input === 'l' || input === 'd') setPromo({ ...promo, idx: (promo.idx + 1) % 4 });
      if (key.return || input === ' ') choose(promo.idx);
      if (key.escape) setPromo(null);
      return;
    }
    if (input === 'q') return onExit();
    if (key.escape) return setSelected(null);
    if (key.upArrow || input === 'k' || input === 'w') moveCursor(-1, 0);
    if (key.downArrow || input === 'j' || input === 's') moveCursor(1, 0);
    if (key.leftArrow || input === 'h' || input === 'a') moveCursor(0, -1);
    if (key.rightArrow || input === 'l' || input === 'd') moveCursor(0, 1);
    if (input === 'f') setManualFlip((f) => !f);
    if (input === 'u') undo();
    if (key.return || input === ' ') activate();
  }, phase !== 'select');

  if (phase === 'select') {
    return (
      <VsSelect
        hero={demoHero}
        gameId={game.id}
        title={game.title}
        icon={game.icon}
        description={game.description}
        accent={ACCENT}
        onBack={onExit}
        onSelect={(o) => {
          setOpponent(o);
          setTally({ human: 0, claude: 0, draw: 0 });
          setPhase('color');
        }}
      />
    );
  }

  // The opponent's name on screen: "Bot" for the local engine, "Claude" only for a real Claude model.
  const who = opponentName(opponent);
  const right = (
    <Text>
      <Stat label="You" value={tally.human} color={colors.info} />
      <Stat label={who} value={tally.claude} color={colors.claude} />
      <Stat label="Draws" value={tally.draw} color={colors.warning} />
    </Text>
  );

  if (phase === 'color') {
    const pulse = (Math.sin(frame * 0.9) + 1) / 2;
    const roomy = area.rows - 4 >= 20;
    const tileSize: [number, number] = area.rows - 4 >= 30 && area.columns >= 90 ? [11, 10] : roomy ? [9, 8] : [7, 6];
    const coin = Math.floor(frame / 4) % 2 === 0; // the random card flips its king back and forth
    const opts = [
      { white: true, label: 'White', detail: 'you move first', color: WHITE_ON_TERM },
      { white: false, label: 'Black', detail: `${who} opens`, color: BLACK_ON_TERM },
      { white: coin, label: 'Random', detail: 'let fate decide', color: colors.claudeLight },
    ];
    const cardW = tileSize[0] + 12;
    return (
      <GameFrame
        title={game.title}
        icon={game.icon}
        accent={ACCENT}
        left={<Text color={colors.soft}>vs <Text color={colors.claude} bold>{opponentLabel(opponent)}</Text></Text>}
        right={right}
        hints={[
          { key: '←→', label: 'choose' },
          { key: '1-3', label: 'pick' },
          { key: 'enter', label: 'start' },
          { key: 'q', label: 'menu' },
        ]}
      >
        <Box flexDirection="column" alignItems="center">
          {roomy ? (
            <Headline text="PICK A SIDE" color={ACCENT} to={colors.claudeLight} maxWidth={area.columns - 8} shine={(frame % 40) - 8} />
          ) : (
            <GradientText text="◆ PICK A SIDE ◆" from={ACCENT} to={colors.claudeLight} />
          )}
          <Box marginTop={1} flexDirection="row" gap={2}>
            {opts.map((o, i) => {
              const sel = i === colorIdx;
              const sqBg = i === 1 ? DARK : LIGHT;
              return (
                <Box
                  key={o.label}
                  flexDirection="column"
                  alignItems="center"
                  width={cardW}
                  borderStyle={sel ? 'double' : 'round'}
                  borderColor={sel ? mix(ACCENT, colors.white, frame % 6 < 3 ? 0 : 0.4) : colors.faint}
                >
                  <Grid
                    cells={pieceShowcase(
                      KING,
                      o.white,
                      sel ? mix(sqBg, colors.gold, 0.2 + 0.1 * pulse) : shade(sqBg, 0.25),
                      tileSize[0],
                      tileSize[1],
                      sel ? mix(ACCENT, colors.white, 0.35 * pulse) : undefined,
                    )}
                  />
                  <Text color={sel ? colors.cream : colors.text} bold>
                    <Text color={colors.dim}>{i + 1} </Text>
                    {o.label}
                  </Text>
                  <Text color={sel ? colors.soft : colors.dim} wrap="truncate">
                    {o.detail}
                  </Text>
                </Box>
              );
            })}
          </Box>
          <Box marginTop={1}>
            <Text color={colors.soft}>
              Playing <Text color={colors.cream} bold>{opts[colorIdx]!.label}</Text>
              {colorIdx === 2 ? '' : colorIdx === 0 ? ' · your pawns march up the board' : ' · the board flips for you'}
            </Text>
          </Box>
        </Box>
      </GameFrame>
    );
  }

  const layout = pickLayout(area.columns, area.rows);
  if (!layout) {
    return (
      <GameFrame title={game.title} icon={game.icon} accent={ACCENT} hints={[{ key: 'q', label: 'menu' }]}>
        <Text color={colors.warning}>♞ Enlarge your terminal to play chess (at least 54×15).</Text>
      </GameFrame>
    );
  }

  // ---- board ----
  const now = Date.now();
  const targets = new Map<number, 'move' | 'capture'>();
  const focus = selected ?? (myTurn && pos.b[cursor]! * human > 0 ? cursor : null);
  if (focus !== null && myTurn)
    for (const m of legal) if (moveFrom(m) === focus) targets.set(moveTo(m), pos.b[moveTo(m)] || moveFlags(m) & 1 ? 'capture' : 'move');
  const last = pos.lastMove();
  const kingSq = pos.kings[pos.turn === WHITE ? 0 : 1]!;
  const winnerKing = phase === 'over' && result && result.who !== 'draw' ? pos.kings[pos.turn === WHITE ? 1 : 0]! : null;
  const sl = slide && now - slide.start < slide.dur ? { ...slide, t: (now - slide.start) / slide.dur } : null;
  const bt = burst && now >= burst.start && now - burst.start < BURST_MS ? { sq: burst.sq, color: burst.color, t: (now - burst.start) / BURST_MS } : null;
  const cells = renderBoard({
    pos,
    size: layout.size,
    flipped,
    cursor: phase === 'play' ? cursor : null,
    selected,
    targets,
    preview: selected === null,
    lastMove: last !== null ? [moveFrom(last), moveTo(last)] : null,
    flash: now < flashUntil && frame % 2 === 0,
    checkSq: status.check ? kingSq : null,
    glowSq: winnerKing,
    frame,
    slide: sl,
    burst: bt,
    confetti: confettiAt !== null ? now - confettiAt : null,
    thinking: thinking && phase === 'play',
  });
  if (phase === 'over' && result) {
    const word = result.reason === 'checkmate' ? 'CHECKMATE' : result.reason === 'stalemate' ? 'STALEMATE' : 'DRAW';
    const rc = result.who === 'human' ? colors.gold : result.who === 'claude' ? colors.claude : colors.warning;
    drawRibbon(cells, word, rc, now - endAt, frame + Math.floor(now / 60));
  }

  // ---- side panel ----
  const pw = layout.panelW;
  const H = Math.max(layout.height, area.rows - 4);
  const compact = H < 20;
  const captured = pos.capturedPieces();
  const tookByHuman = captured.filter((p) => p * human < 0);
  const tookByClaude = captured.filter((p) => p * human > 0);
  const diff = materialBalance(pos) * human;
  const pieceColor = (side: Side) => (side === WHITE ? WHITE_ON_TERM : BLACK_ON_TERM);
  const sideName = (side: Side) => (side === WHITE ? 'White' : 'Black');
  const activeNotice = notice && notice.until > now ? notice.text : null;
  const fullMoves = Math.ceil(g.sans.length / 2);
  const moveNo = Math.floor((g.sans.length + (g.startBlack ? 1 : 0)) / 2) + g.startFull;
  const pulse = (Math.sin(frame * 1.1) + 1) / 2;

  // Player card: name pill, side, captured pieces and material lead.
  const playerCard = (seat: 'claude' | 'human') => {
    const isClaude = seat === 'claude';
    const side = isClaude ? claudeSide : human;
    const took = isClaude ? tookByClaude : tookByHuman;
    const lead = isClaude ? -diff : diff;
    const color = isClaude ? colors.claude : colors.info;
    const toMove = phase === 'play' && pos.turn === side;
    const name = isClaude ? (opponent.kind === 'local' ? `${who} · ${opponent.level}` : opponentLabel(opponent)) : 'You';
    const glyphs = capturedGlyphs(took);
    const capLine = (
      <Text wrap="truncate">
        <Text color={colors.dim}>{compact ? (glyphs ? ' · ' : '') : '  took '}</Text>
        {glyphs ? <Text color={pieceColor(-side as Side)}>{glyphs}</Text> : !compact && <Text color={colors.dim}>nothing yet</Text>}
        {lead > 0 && (
          <Text color={colors.gold} bold>
            {'  +'}
            {lead}
          </Text>
        )}
      </Text>
    );
    return (
      <Box flexDirection="column" width={pw}>
        <Text wrap="truncate">
          <Text backgroundColor={toMove ? color : shade(color, 0.55)} color={toMove ? onColor(color) : colors.cream} bold>
            {` ${isClaude ? (thinking ? spinnerFrames[frame % spinnerFrames.length] : opponentGlyph(opponent)) : '●'} ${name} `}
          </Text>
          <Text color={pieceColor(side)} bold>
            {'  '}
            {GLYPH[KING]} {sideName(side)}
          </Text>
          {compact && capLine}
        </Text>
        {!compact && capLine}
      </Box>
    );
  };

  // Status banner: whose turn, check, notices.
  let banner: React.ReactNode;
  if (activeNotice) banner = <Banner width={pw} bg={shade(colors.warning, 0.45)} text={`⚠ ${activeNotice}`} />;
  else if (phase === 'over') banner = <Banner width={pw} bg={colors.surfaceHi} text="GAME OVER" right={`${fullMoves} move${fullMoves === 1 ? "" : "s"}`} />;
  else if (promo) banner = <Banner width={pw} bg={shade(colors.gold, 0.3)} text="♛ PROMOTION! PICK A PIECE" />;
  else if (myTurn && status.check) banner = <Banner width={pw} bg={mix('#6E1620', colors.danger, pulse)} text="✶ CHECK! SAVE YOUR KING" right={`move ${moveNo}`} />;
  else if (myTurn)
    banner = (
      <Banner
        width={pw}
        bg={shade(colors.success, 0.5)}
        text={`▶ YOUR MOVE${selected !== null ? ` · ${PIECE_NAME[Math.abs(pos.b[selected]!)]!.toUpperCase()} ${sqName(selected)}` : ''}`}
        right={`move ${moveNo}`}
      />
    );
  else
    banner = (
      <Banner
        width={pw}
        bg={shade(colors.claude, status.check ? 0.2 : 0.5)}
        text={`${status.check ? '✶ CHECK! ' : ''}${spinnerFrames[frame % spinnerFrames.length]} ${who.toUpperCase()} IS THINKING`}
        right={`move ${moveNo}`}
        sweep={(frame * 2) % (pw + 12) - 6}
      />
    );

  // Move list rows: "12. Nf3    Nc6"
  const pairs: { n: number; wi: number; w?: string; b?: string }[] = [];
  const shift = g.startBlack ? 1 : 0;
  g.sans.forEach((s, i) => {
    const k = i + shift;
    const n = Math.floor(k / 2);
    pairs[n] ??= { n: g.startFull + n, wi: n * 2 - shift };
    if (k % 2 === 0) pairs[n]!.w = s;
    else pairs[n]!.b = s;
  });
  const lastIdx = g.sans.length - 1;
  // Who played the move at sans index i (to color the opponent's moves differently).
  const byClaude = (i: number) => ((i + shift) % 2 === 0 ? WHITE : -1) === claudeSide;

  // Middle section (promotion picker or result card) replaces the move list.
  let middle: React.ReactNode = null;
  let middleH = 0;
  if (phase === 'over' && result) {
    const won = result.who === 'human';
    const title = won ? 'YOU WIN!' : result.who === 'claude' ? 'YOU LOSE' : 'DRAW';
    const color = won ? colors.success : result.who === 'claude' ? colors.claude : colors.warning;
    const award = result.award;
    const big = pw >= 36 && H >= 30;
    const reason =
      result.reason === 'checkmate'
        ? `${won ? `You mated ${who}` : `Mated by ${who}`} in ${fullMoves} move${fullMoves === 1 ? '' : 's'}`
        : `${REASON_TEXT[result.reason]} after ${fullMoves} move${fullMoves === 1 ? '' : 's'}`;
    const [rw, rl, rd] = result.record.split(' ');
    middle = (
      <Box flexDirection="column" alignItems="center" width={pw} borderStyle="double" borderColor={mix(color, colors.cream, frame % 6 < 3 ? 0 : 0.3)}>
        {won && !compact && <Sparkles width={pw - 4} f={frame} />}
        {big ? (
          <Headline text={title} color={color} maxWidth={pw - 4} shine={(frame % 40) - 8} />
        ) : compact ? (
          <Text color={color} bold>
            {title}
          </Text>
        ) : (
          <BlockText text={title} from={color} to={mix(color, colors.cream, 0.5)} mini />
        )}
        <Text color={colors.text} wrap="truncate">
          {reason}
        </Text>
        <Text>
          <Text color={colors.dim}>RECORD </Text>
          <Text color={colors.success} bold>
            {rw}{' '}
          </Text>
          <Text color={colors.danger} bold>
            {rl}{' '}
          </Text>
          <Text color={colors.warning} bold>
            {rd}
          </Text>
        </Text>
        {award && !compact && (
          <Text wrap="truncate">
            <Text color={colors.gold} bold>
              +{award.gained} XP{' '}
            </Text>
            <Text color={colors.dim}>LV </Text>
            <Text color={colors.cream} bold>
              {award.after.level}{' '}
            </Text>
            <Meter value={award.after.into} max={award.after.need} width={Math.max(4, pw - 20)} />
          </Text>
        )}
        {award?.leveledUp && !compact && (
          <Pill bg={frame % 6 < 3 ? colors.gold : colors.claude}>▲ LEVEL UP · {award.after.rank}</Pill>
        )}
      </Box>
    );
    middleH = compact ? 5 : (big ? 5 : 3) + 4 + (won ? 1 : 0) + (award ? 1 : 0) + (award?.leveledUp ? 1 : 0);
  } else if (promo) {
    const tiles = layout.size.pixel && pw >= 4 * 7 + 3;
    middle = (
      <Box flexDirection="column" width={pw} borderStyle="round" borderColor={colors.gold} alignItems="center">
        <Text color={colors.gold} bold>
          ♛ PROMOTE YOUR PAWN
        </Text>
        {tiles ? (
          <Box flexDirection="row" gap={1}>
            {PROMOS.map((t, i) => {
              const sel = i === promo.idx;
              return (
                <Box key={t} flexDirection="column" alignItems="center">
                  <Grid cells={pieceTile(t, human === WHITE, mix(human === WHITE ? DARK : LIGHT, colors.gold, sel ? 0.5 : 0), 7, 6)} />
                  <Text backgroundColor={sel ? colors.gold : colors.surfaceHi} color={sel ? onColor(colors.gold) : colors.cream} bold>
                    {` ${PROMO_KEYS[i]} `}
                  </Text>
                </Box>
              );
            })}
          </Box>
        ) : (
          <Text>
            {PROMOS.map((t, i) => (
              <Text key={t} backgroundColor={i === promo.idx ? colors.gold : colors.surfaceHi} color={i === promo.idx ? onColor(colors.gold) : colors.cream} bold>
                {` ${PROMO_KEYS[i]} ${GLYPH[t]} `}
              </Text>
            ))}
          </Text>
        )}
        <Text color={colors.cream} bold>
          {PIECE_NAME[PROMOS[promo.idx]!]!.toUpperCase()}
        </Text>
      </Box>
    );
    middleH = tiles ? 8 : 5;
  }

  // Evaluation bar: the engine's last verdict (the local bot) or plain material, from your side.
  const engineScore = opponent.kind === 'local' ? lastScore.current : null;
  const evalCp = engineScore !== null ? -engineScore : diff * 100;
  const mate = engineScore !== null && isMateScore(engineScore);
  // The number sits on the side that's ahead: "+1.2 YOU ███◆░░░ BOT" or "YOU ░░░◆██ BOT +0.4".
  const evalText = mate ? `M${mateIn(engineScore!)}` : `+${(Math.abs(evalCp) / 100).toFixed(1)}`;
  const evalThem = ` ${who.toUpperCase()} `;
  const evalW = Math.max(6, pw - 19 - evalThem.length);
  const lean = mate ? (engineScore! > 0 ? 1 : -1) : -Math.tanh(evalCp / 450);
  const showEval = !compact && phase !== 'over' && !promo;
  const evalBar = showEval && (
    <Text wrap="truncate">
      <Text color={colors.dim}>EVAL </Text>
      <Text color={colors.info} bold>
        {(lean < -0.02 ? evalText : '').padStart(5)}
        {' YOU '}
      </Text>
      {Array.from({ length: evalW }, (_, i) => {
        const mid = (evalW - 1) / 2;
        const at = Math.round(mid + lean * mid);
        const lo = Math.min(at, Math.round(mid));
        const hi = Math.max(at, Math.round(mid));
        const on = i >= lo && i <= hi && at !== Math.round(mid);
        const c = i === at ? colors.cream : on ? (lean < 0 ? colors.info : colors.claude) : colors.surfaceHi;
        return (
          <Text key={i} color={c}>
            {i === at ? '◆' : on ? '█' : '░'}
          </Text>
        );
      })}
      <Text color={colors.claude} bold>
        {evalThem}
        {lean > 0.02 ? evalText : ''}
      </Text>
    </Text>
  );

  // Vertical budget: cards (2 lines each), banner, bubble, moves list fills what's left.
  const cardH = compact ? 1 : 2;
  const gap = compact ? 0 : 1;
  const fixed = cardH * 2 + 1 + gap * 3 + 1 + (showEval ? 2 : 0);
  const bubbleRoom = Math.max(1, Math.min(4, H - fixed - middleH - 3 - (compact ? 0 : 3)));
  const allSay = wrapText(say, pw - 4);
  const sayLines = allSay.slice(0, bubbleRoom);
  if (allSay.length > bubbleRoom) sayLines[bubbleRoom - 1] = sayLines[bubbleRoom - 1]!.slice(0, pw - 5) + '…';
  const bubbleH = 3 + sayLines.length;
  const listRows = Math.max(0, H - fixed - bubbleH - middleH - 1);
  const shownPairs = listRows > 0 ? pairs.slice(Math.max(0, pairs.length - listRows)) : [];
  const sanW = pw >= 30 ? 10 : 8;

  const moveList = !middle && listRows > 0 && (
    <Box flexDirection="column" width={pw}>
      <Text wrap="truncate">
        <Text color={colors.dim} bold>
          MOVES{' '}
        </Text>
        <Rule width={pw - 10} from={colors.faint} to={colors.bg} />
        <Text color={colors.dim}>{pairs.length > listRows ? ` ↑ ${pairs.length - listRows}` : ''}</Text>
      </Text>
      {shownPairs.length === 0 && listRows > 1 && <Text color={colors.dim}>{'  '}no moves yet · {myTurn ? 'your opening!' : `${who} opens`}</Text>}
      {shownPairs.map((p) => {
        const cell = (san: string | undefined, i: number) => {
          const isLast = i === lastIdx;
          const txt = (san ?? (i < 0 ? '…' : '')).padEnd(sanW);
          const c = byClaude(i) ? colors.claudeLight : colors.text;
          return <San san={isLast ? txt : txt} color={isLast ? colors.cream : c} bold={isLast} bg={isLast ? colors.surfaceHi : undefined} />;
        };
        return (
          <Text key={p.n} wrap="truncate">
            <Text color={colors.dim}>{`${p.n}.`.padStart(4)} </Text>
            {cell(p.w, p.wi)}
            <Text> </Text>
            {cell(p.b, p.wi + 1)}
          </Text>
        );
      })}
    </Box>
  );

  const panel = (
    <Box flexDirection="column" width={pw} height={H}>
      {playerCard('claude')}
      <Box marginTop={gap}>
        <OpponentBubble opponent={opponent} text={sayLines.join('\n')} thinking={thinking} width={pw} />
      </Box>
      {middle && <Box marginTop={gap}>{middle}</Box>}
      {moveList && <Box marginTop={gap}>{moveList}</Box>}
      <Box flexGrow={1} />
      {evalBar && <Box marginBottom={1}>{evalBar}</Box>}
      {banner}
      <Box marginTop={gap}>{playerCard('human')}</Box>
    </Box>
  );

  const hints: Hint[] =
    phase === 'over'
      ? [
          { key: 'r', label: 'play again' },
          { key: 'f', label: 'flip' },
          { key: 'q', label: 'menu' },
        ]
      : promo
        ? [
            { key: 'q r b n', label: 'promote' },
            { key: '←→ enter', label: 'pick' },
            { key: 'esc', label: 'cancel' },
          ]
        : [
            { key: '←↑↓→', label: 'move' },
            { key: 'enter', label: selected === null ? 'select' : 'move here' },
            { key: 'esc', label: 'cancel' },
            ...(opponent.kind === 'local' ? [{ key: 'u', label: 'undo' }] : []),
            { key: 'f', label: 'flip' },
            { key: 'q', label: 'menu' },
          ];

  const left = (
    <Text wrap="truncate">
      <Text color={pieceColor(human)} bold>
        {GLYPH[KING]} You play {sideName(human)}
      </Text>
      <Text color={colors.dim}>{'  ·  '}</Text>
      <Text color={colors.soft}>move </Text>
      <Text color={colors.cream} bold>
        {moveNo}
      </Text>
    </Text>
  );

  return (
    <GameFrame title={game.title} icon={game.icon} accent={ACCENT} left={left} right={right} hints={hints}>
      <Box flexDirection="row" alignItems="center">
        <Grid cells={cells} />
        <Box marginLeft={2}>{panel}</Box>
      </Box>
    </GameFrame>
  );
}

/** Frame accent: warm walnut gold, so chess doesn't look like a plain white frame. */
const ACCENT = '#E0B07A';

export const game: GameDef = {
  id: 'chess',
  title: 'Chess',
  icon: '♞',
  color: '#F0EEE6',
  category: 'board',
  tagline: 'The classic. Can you beat the bot?',
  description:
    'Full chess rules: castling, en passant, promotion, check and mate. Pick a side and take on the built-in engine.',
  controls: '←↑↓→ cursor · enter select/move · esc cancel · u undo · f flip',
  vsClaude: true,
  component: Chess,
};
