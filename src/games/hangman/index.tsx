import { Box, Text } from "ink";
import React, {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { banter } from "../../engine/util/talk-lines.js";
import {
  askClaude,
  claudeChooseMove,
  extractJson,
  isClaudeCliAvailable,
  opponentGlyph,
  opponentLabel,
  opponentName,
  type Opponent,
} from "../../ai/claude.js";
import { recentAward } from "../../core/profile.js";
import { recordResult } from "../../core/scores.js";
import { BlockText, miniLines } from "../../ui/BlockFont.js";
import {
  GameFrame,
  Headline,
  Keycap,
  KeyHints,
  Meter,
  OpponentBubble,
  OpponentSelect,
  Pill,
  Sparkles,
  Spinner,
  XpStrip,
  type Hint,
} from "../../ui/components.js";
import { Grid, type Cell as GridCell } from "../../ui/Grid.js";
import { useFrame, useGameArea, useGameInput } from "../../ui/hooks.js";
import { colors, mix, onColor, PARTY, pulse, shade } from "../../ui/theme.js";
import type { GameDef, GameProps } from "../types.js";
import {
  ALPHABET,
  chooseGuess,
  guessLetter,
  guessWord,
  livesLeft,
  localHint,
  MAX_LIVES,
  missLetters,
  newRound,
  pickWord,
  revealHint,
  status,
  validateAiWord,
  validateSecret,
  viewOf,
  type Level,
  type RoundState,
} from "./logic.js";
import { ROBOT_PX_W, robotPixels, toCells, type Mood } from "./robot.js";

type Mode = "guess" | "claudeGuess";
type Phase = "select" | "start" | "secret" | "loading" | "play" | "over";
/** The state the input handler reads; see `live` in Hangman. */
interface Live {
  phase: Phase;
  mode: Mode;
  round: RoundState;
  secret: string;
}
interface Meta {
  category: string;
  hint: string;
}
interface Fx {
  kind: "hit" | "miss";
  letter: string;
  at: number;
}

/** "You guess" or "Bot guesses" (the opponent's name: "Claude" only for a real Claude model). */
const modeLabel = (mode: Mode, who: string): string =>
  mode === "guess" ? "You guess" : `${who} guesses`;
const QWERTY = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
const ACCENT = "#8CC084";
const FALL_MS = 600;

const MISS_LINES = [
  "Nope! A bolt rattles loose.",
  'No "{L}". The robot wobbles…',
  "Oof, not that one. Careful!",
  "Ha, no! Another part clatters off.",
];
const HIT_LINES = [
  "Yes! {n} of them.",
  '"{L}" is in there. Sparks fly!',
  'Nice, "{L}" fits.',
  "Ding! Letter found.",
];
const C_HIT = [
  "Yes! {n} of them. Easy.",
  'Ha! "{L}" it is.',
  "Told you so.",
  "Calculated. Mostly.",
];
const C_MISS = [
  "Oops. A part of me falls off.",
  'No "{L}"? Noted. Ow.',
  "Hm. Rattle rattle…",
  "Okay, that stung my chassis.",
];
const LOW = [
  "One more slip and I… rust.",
  "Careful, last life!",
  "The robot is sweating bolts.",
];

const pick = <T,>(a: T[]): T => a[Math.floor(Math.random() * a.length)]!;
const fill = (s: string, letter: string, n: number) =>
  s.replaceAll("{L}", letter.toUpperCase()).replaceAll("{n}", String(n));
const letters0 = (s: string) => s[0] ?? "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const livesColor = (lives: number, max: number) =>
  lives <= 2
    ? colors.danger
    : lives <= Math.ceil(max / 2)
      ? colors.warning
      : colors.success;

// ---------------------------------------------------------------- small robot (narrow terminals)

type Cell = { ch: string; color?: string };
const W = 13;
const PART_ORDER = [
  "antenna",
  "armL",
  "armR",
  "legL",
  "legR",
  "torso",
  "head",
] as const;

function robotRows(
  lives: number,
  maxLives: number,
  mood: Mood,
  t: number,
): Cell[][] {
  const rows: Cell[][] = Array.from({ length: 11 }, () =>
    Array.from({ length: W }, () => ({ ch: " " }) as Cell),
  );
  const put = (r: number, c: number, s: string, color?: string) => {
    [...s].forEach((ch, i) => {
      if (c + i >= 0 && c + i < W) rows[r]![c + i] = { ch, color };
    });
  };
  const lost = new Set<string>(PART_ORDER.slice(0, maxLives - lives));
  const has = (p: string) => !lost.has(p);

  if (mood === "dead") {
    put(5 + (t % 2), 5, "~", colors.dim);
    put(4 + ((t + 1) % 2), 8, "~", colors.dim);
    put(7, 3, "╭─────╮", colors.info);
    put(8, 3, "│ x x │", colors.info);
    put(9, 3, "╰──▬──╯", colors.info);
    put(9, 0, "═o═", colors.claudeLight);
    put(9, 10, "║#║", colors.purple);
    put(10, 0, "▁".repeat(W), colors.faint);
    return rows;
  }

  const body = mood === "worried" ? colors.warning : ACCENT;
  if (has("antenna")) put(0, 6, "◆", t % 2 ? colors.warning : colors.yellow);
  if (has("head")) {
    put(1, 3, has("antenna") ? "╭──┴──╮" : "╭─────╮", colors.info);
    put(2, 3, "│", colors.info);
    put(2, 9, "│", colors.info);
    const eye = mood === "happy" ? "^" : mood === "worried" ? "◉" : "●";
    const blink = mood === "ok" && t % 14 === 0;
    put(2, 5, blink ? "─" : eye, colors.cyan);
    put(2, 7, blink ? "─" : eye, colors.cyan);
    put(3, 3, "│", colors.info);
    put(3, 9, "│", colors.info);
    put(
      3,
      5,
      mood === "happy" ? "╰─╯" : mood === "worried" ? "~~~" : "───",
      mood === "worried" ? colors.warning : colors.cream,
    );
    put(4, 3, has("torso") ? "╰──┬──╯" : "╰─────╯", colors.info);
  }
  if (has("torso")) {
    put(5, 2, "╭───┴───╮", body);
    put(6, 2, "│ ▒▒▒▒▒ │", body);
    put(
      6,
      6,
      "●",
      t % 4 < 2
        ? mood === "worried"
          ? colors.danger
          : colors.success
        : colors.faint,
    );
    put(
      7,
      2,
      `╰─${has("legL") ? "┬" : "─"}───${has("legR") ? "┬" : "─"}─╯`,
      body,
    );
  }
  const armUp = mood === "happy" && t % 4 < 2;
  if (has("armL"))
    put(armUp ? 5 : 6, 0, armUp ? "╲╲" : "══", colors.claudeLight);
  if (has("armR"))
    put(armUp ? 5 : 6, 11, armUp ? "╱╱" : "══", colors.claudeLight);
  if (has("legL")) {
    put(8, 4, "║", colors.purple);
    put(9, 3, "▄█▄", colors.dim);
  }
  if (has("legR")) {
    put(8, 8, "║", colors.purple);
    put(9, 7, "▄█▄", colors.dim);
  }
  put(10, 0, "▁".repeat(W), colors.faint);
  // Parts that fell off lie on the floor.
  const floor: Record<string, [number, string, string]> = {
    antenna: [1, "◆", colors.warning],
    armL: [3, "═", colors.claudeLight],
    armR: [11, "═", colors.claudeLight],
    legL: [5, "║", colors.purple],
    legR: [8, "║", colors.purple],
    torso: [6, "▒", ACCENT],
  };
  for (const p of lost)
    if (floor[p]) put(10, floor[p][0], floor[p][1], floor[p][2]);
  if (mood === "happy") {
    put(1 + (t % 2), 0, t % 2 ? "✦" : "✧", colors.yellow);
    put(3 - (t % 2), 12, t % 2 ? "✧" : "✦", colors.pink);
  }
  return rows;
}

function SmallRobot({ rows }: { rows: Cell[][] }) {
  return (
    <Box flexDirection="column" flexShrink={0}>
      {rows.map((row, y) => {
        const runs: { s: string; color?: string }[] = [];
        for (const c of row) {
          const last = runs[runs.length - 1];
          if (last && last.color === c.color) last.s += c.ch;
          else runs.push({ s: c.ch, color: c.color });
        }
        return (
          <Text key={y}>
            {runs.map((r, i) => (
              <Text key={i} color={r.color}>
                {r.s}
              </Text>
            ))}
          </Text>
        );
      })}
    </Box>
  );
}

// ---------------------------------------------------------------- big robot

/** The pixel robot on its floor, with a soft spotlight that turns red when lives run low. */
function BigRobot({
  lives,
  maxLives,
  mood,
  t,
  fall,
  hurt = 0,
}: {
  lives: number;
  maxLives: number;
  mood: Mood;
  t: number;
  fall: number | null;
  hurt?: number;
}) {
  const raw = toCells(robotPixels({ lives, maxLives, mood, t, fall }));
  const danger = mood === "worried" || (mood === "ok" && lives <= 2);
  // Spotlight colour: calm green, throbbing red when in danger, dark red when dead, party when saved.
  const spot =
    mood === "dead"
      ? mix(colors.danger, colors.bg, 0.72)
      : mood === "happy"
        ? mix(colors.success, colors.gold, pulse(t, 10))
        : danger
          ? colors.danger
          : ACCENT;
  const power =
    (mood === "dead"
      ? 0.22
      : mood === "happy"
        ? 0.3
        : danger
          ? 0.1 + pulse(t, 8) * 0.14
          : 0.12) +
    hurt * 0.4;
  const rows = raw.length;
  const cells: GridCell[][] = raw.map((row, y) =>
    row.map((c, x) => {
      const dx = (x - ROBOT_PX_W / 2) / (ROBOT_PX_W / 2);
      const dy = (y - rows / 2) / (rows / 2);
      const a = power * Math.max(0, 1 - (dx * dx * 0.9 + dy * dy * 0.8));
      let { fg, bg } = c;
      if (hurt > 0) {
        if (fg) fg = mix(fg, "#FF5A66", hurt * 0.65);
        if (bg) bg = mix(bg, "#FF5A66", hurt * 0.65);
      }
      if (a > 0.03 && c.ch !== "█") bg = bg ?? mix(colors.bg, spot, a);
      return { ...c, fg, bg };
    }),
  );
  const floorC =
    mood === "dead"
      ? shade(colors.danger, 0.5)
      : danger
        ? mix(colors.surfaceHi, colors.danger, 0.25 + pulse(t, 8) * 0.3)
        : colors.surfaceHi;
  const floor: GridCell[] = Array.from({ length: ROBOT_PX_W }, (_, x) => {
    const edge = Math.min(x, ROBOT_PX_W - 1 - x);
    return {
      ch: "▀",
      fg: edge < 3 ? mix(floorC, colors.bg, (3 - edge) / 4) : floorC,
    };
  });
  return <Grid cells={[...cells, floor]} />;
}

/** Lives as chunky segments: ██ ██ ██ ░░ with a color that slides green → red. */
function LivesMeter({
  lives,
  max,
  t,
  compact = false,
}: {
  lives: number;
  max: number;
  t: number;
  compact?: boolean;
}) {
  const c = livesColor(lives, max);
  const blink = lives === 1 && t % 6 < 3;
  if (compact) {
    return (
      <Text>
        {Array.from({ length: max }, (_, i) => (
          <Text
            key={i}
            color={i < lives ? (blink ? colors.cream : c) : colors.faint}
          >
            {i < lives ? "●" : "·"}
          </Text>
        ))}
        <Text color={c} bold>
          {` ${lives}`}
        </Text>
        <Text color={colors.dim}>/{max}</Text>
      </Text>
    );
  }
  return (
    <Box flexDirection="column" alignItems="center">
      <Text>
        {Array.from({ length: max }, (_, i) => (
          <Text
            key={i}
            color={i < lives ? (blink ? colors.cream : c) : colors.surfaceHi}
          >
            {i < lives ? "██" : "░░"}
            {i < max - 1 ? " " : ""}
          </Text>
        ))}
      </Text>
      <Text>
        <Text color={colors.dim}>LIVES </Text>
        <Text color={c} bold>
          {lives}
        </Text>
        <Text color={colors.dim}>/{max}</Text>
      </Text>
    </Box>
  );
}

// ---------------------------------------------------------------- word tiles

type TileState = "hidden" | "shown" | "flash" | "missed" | "party" | "masked";

const TILE_BG: Record<Exclude<TileState, "party">, string> = {
  hidden: colors.surface2,
  shown: mix(colors.success, colors.surface, 0.7),
  flash: colors.gold,
  missed: mix(colors.danger, colors.surface, 0.62),
  masked: mix(colors.claude, colors.surface, 0.6),
};
const MASK_GLYPH = ["   ", " ▄ ", " ▀ "];

function tileLook(
  state: TileState,
  i: number,
  t: number,
): { bg: string; fg: string } {
  if (state === "party") {
    const bg = shade(PARTY[(i + t) % PARTY.length]!, 0.35);
    return { bg, fg: colors.cream };
  }
  const bg = TILE_BG[state];
  const fg =
    state === "flash"
      ? "#1A1410"
      : state === "missed"
        ? "#FFD0D5"
        : state === "hidden"
          ? mix(ACCENT, bg, 0.45)
          : colors.cream;
  return { bg, fg };
}

/**
 * The word as letter tiles. Big: each letter in the 3-row mini font on a raised tile.
 * Medium: one-row tiles. Small: spaced letters with underlines.
 */
function WordTiles({
  word,
  states,
  width,
  t,
  size,
  flashAge = 9999,
  sparks = false,
}: {
  word: string;
  states: TileState[];
  width: number;
  t: number;
  size: "big" | "medium" | "small";
  flashAge?: number;
  sparks?: boolean;
}) {
  const chars = [...word];
  const n = chars.length;
  if (size === "big") {
    const gap = n * 6 - 1 <= width ? 1 : 0;
    const bounce = (i: number) =>
      (states[i] === "party" && (t + i) % 8 === 0) ||
      (states[i] === "flash" && flashAge < 300)
        ? 1
        : 0;
    const burstCols = [
      colors.gold,
      colors.cream,
      colors.pink,
      colors.cyan,
      colors.success,
    ];
    return (
      <Box flexDirection="column">
        {sparks && (
          <Text>
            {chars.map((_, i) => {
              const on = states[i] === "flash" && flashAge < 800;
              const sep = i < n - 1 && gap ? " " : "";
              const glyph = !on
                ? "     "
                : flashAge < 300
                  ? " ✦ ✦ "
                  : flashAge < 550
                    ? "✦  ✦ "
                    : " ·   ·";
              return (
                <Text
                  key={i}
                  color={burstCols[(i + Math.floor(t / 2)) % burstCols.length]}
                  bold
                >
                  {glyph.slice(0, 5)}
                  {sep}
                </Text>
              );
            })}
          </Text>
        )}
        {[0, 1, 2, 3].map((r) => (
          <Text key={r}>
            {chars.map((c, i) => {
              const look = tileLook(states[i]!, i, t);
              const st = states[i]!;
              // Freshly revealed tiles flicker gold <-> cream before settling.
              const pop =
                st === "flash" &&
                flashAge < 450 &&
                Math.floor(flashAge / 90) % 2 === 1;
              const bg = pop ? colors.cream : look.bg;
              const fg = look.fg;
              const glyph = st === "masked" ? MASK_GLYPH : miniLines(c);
              const g = r - bounce(i);
              const sep = i < n - 1 && gap ? " " : "";
              if (r === 3) {
                // tile shadow
                return (
                  <Text key={i}>
                    <Text color={shade(bg, 0.55)}>
                      {bounce(i) ? "     " : "▀▀▀▀▀"}
                    </Text>
                    {sep}
                  </Text>
                );
              }
              const line =
                st === "hidden"
                  ? r === 2
                    ? " ▁▁▁ "
                    : "     "
                  : g >= 0 && g < 3
                    ? ` ${glyph[g]} `
                    : "     ";
              return (
                <Text key={i}>
                  <Text backgroundColor={bg} color={fg} bold>
                    {line}
                  </Text>
                  {sep}
                </Text>
              );
            })}
          </Text>
        ))}
      </Box>
    );
  }
  if (size === "medium") {
    const gap = n * 4 - 1 <= width ? 1 : 0;
    return (
      <Box flexDirection="column">
        <Text>
          {chars.map((c, i) => {
            const { bg, fg } = tileLook(states[i]!, i, t);
            const st = states[i]!;
            return (
              <Text key={i}>
                <Text backgroundColor={bg} color={fg} bold>
                  {` ${st === "hidden" ? "_" : st === "masked" ? "•" : c.toUpperCase()} `}
                </Text>
                {i < n - 1 && gap ? " " : ""}
              </Text>
            );
          })}
        </Text>
        <Text>
          {chars.map((_, i) => (
            <Text key={i}>
              <Text color={shade(tileLook(states[i]!, i, t).bg, 0.55)}>
                ▀▀▀
              </Text>
              {i < n - 1 && gap ? " " : ""}
            </Text>
          ))}
        </Text>
      </Box>
    );
  }
  return (
    <Box flexDirection="column">
      <Text>
        {chars.map((c, i) => {
          const st = states[i]!;
          const color =
            st === "missed"
              ? colors.danger
              : st === "flash"
                ? colors.gold
                : colors.cream;
          return (
            <Text key={i} color={color} bold>
              {st === "hidden" ? " " : st === "masked" ? "•" : c.toUpperCase()}
              {i < n - 1 ? " " : ""}
            </Text>
          );
        })}
      </Text>
      <Text>
        {chars.map((_, i) => (
          <Text
            key={i}
            color={states[i] === "hidden" ? ACCENT : colors.success}
          >
            ‾{i < n - 1 ? " " : ""}
          </Text>
        ))}
      </Text>
    </Box>
  );
}

// ---------------------------------------------------------------- keyboard

function Keyboard({
  word,
  guessed,
  big,
  last,
  t,
}: {
  word: string;
  guessed: string[];
  big: boolean;
  last: string | null;
  t: number;
}) {
  const rows = QWERTY;
  const key = (l: string) => {
    const used = guessed.includes(l);
    const hit = used && word.includes(l);
    const isLast = l === last && t % 4 < 2;
    const bg = isLast
      ? colors.cream
      : !used
        ? colors.surfaceHi
        : hit
          ? colors.success
          : "#4A1F26";
    const fg = isLast
      ? "#1A1410"
      : !used
        ? colors.cream
        : hit
          ? onColor(colors.success)
          : colors.danger;
    return { bg, fg, used, hit };
  };
  return (
    <Box flexDirection="column" alignItems="center">
      {rows.map((row, ri) => (
        <Box key={ri} flexDirection="column">
          <Text>
            {" ".repeat(ri * 2)}
            {[...row].map((l, i) => {
              const k = key(l);
              return (
                <Text key={l}>
                  <Text
                    bold
                    backgroundColor={k.bg}
                    color={k.fg}
                    strikethrough={k.used && !k.hit}
                  >
                    {` ${l.toUpperCase()} `}
                  </Text>
                  {i < row.length - 1 ? " " : ""}
                </Text>
              );
            })}
          </Text>
          {big && (
            <Text>
              {" ".repeat(ri * 2)}
              {[...row].map((l, i) => (
                <Text key={l}>
                  <Text color={shade(key(l).bg, 0.6)}>▀▀▀</Text>
                  {i < row.length - 1 ? " " : ""}
                </Text>
              ))}
            </Text>
          )}
        </Box>
      ))}
    </Box>
  );
}

// ---------------------------------------------------------------- cards

/** Result card sized to its column (ResultPanel sizes to the whole screen). Shows XP like ResultPanel. */
function HangResult({
  title,
  color,
  lines,
  hints,
  width,
  roomy,
  win,
}: {
  title: string;
  color: string;
  lines: ReactNode[];
  hints: Hint[];
  width: number;
  roomy: boolean;
  win: boolean;
}) {
  const f = useFrame(110);
  const [award] = useState(() => recentAward());
  const inner = Math.max(10, width - 8);
  const border = mix(color, colors.cream, f % 8 < 4 ? 0 : 0.25);
  return (
    <Box
      flexDirection="column"
      alignItems="center"
      borderStyle="double"
      borderColor={border}
      paddingX={3}
      width={Math.min(width, Math.max(44, inner + 8))}
    >
      {roomy && win ? <Sparkles width={Math.min(inner, 40)} f={f} /> : null}
      <Headline
        text={title}
        color={color}
        maxWidth={roomy ? inner : 0}
        shine={roomy ? (f % 50) - 10 : undefined}
      />
      {lines.map((l, i) => (
        <Box key={i} marginTop={i === 0 ? 1 : 0}>
          {typeof l === "string" ? <Text color={colors.text}>{l}</Text> : l}
        </Box>
      ))}
      {award && (
        <Box marginTop={1}>
          <XpStrip award={award} f={f} />
        </Box>
      )}
      <Box marginTop={1}>
        <KeyHints hints={hints} />
      </Box>
      {roomy && win ? <Sparkles width={Math.min(inner, 40)} f={f + 3} /> : null}
    </Box>
  );
}

function ModeCard({
  mode,
  active,
  title,
  lines,
  width,
  f,
}: {
  mode: Mode;
  active: boolean;
  title: string;
  lines: string[];
  width: number;
  f: number;
}) {
  const accent = mode === "guess" ? colors.success : colors.claude;
  return (
    <Box
      flexDirection="column"
      width={width}
      borderStyle={active ? "double" : "round"}
      borderColor={active ? accent : colors.faint}
      paddingX={1}
    >
      <Text>
        <Text color={active ? accent : colors.faint}>
          {active ? (f % 6 < 3 ? "❯ " : "› ") : "  "}
        </Text>
        {active ? (
          <Pill bg={accent}>{title}</Pill>
        ) : (
          <Text color={colors.soft} bold>
            {` ${title} `}
          </Text>
        )}
      </Text>
      {lines.map((l, i) => (
        <Text key={i} color={active ? colors.text : colors.dim} wrap="truncate">
          {"  "}
          {l}
        </Text>
      ))}
    </Box>
  );
}

// ---------------------------------------------------------------- game

function Hangman({ onExit }: GameProps) {
  const area = useGameArea();
  const tick = useFrame(90);
  const [phase, setPhaseState] = useState<Phase>("select");
  const [mode, setModeState] = useState<Mode>("guess");
  const [opponent, setOpponent] = useState<Opponent>({
    kind: "local",
    level: "normal",
  });
  const [round, setRoundState] = useState<RoundState>(newRound("claude"));
  const [meta, setMeta] = useState<Meta>({ category: "", hint: "" });
  const [secret, setSecretState] = useState("");
  const [secretError, setSecretError] = useState("");
  const [say, setSay] = useState(banter("greet"));
  const [thinking, setThinking] = useState(false);
  const [fx, setFx] = useState<Fx | null>(null);
  const [tally, setTally] = useState({ win: 0, loss: 0 });
  const [outcome, setOutcome] = useState<"win" | "loss" | null>(null);
  const [lastGuesses, setLastGuesses] = useState(0);
  const [streak, setStreak] = useState(0);
  const [bestStreak, setBestStreak] = useState(0);
  const used = useRef<string[]>([]);

  // Keys can arrive faster than React re-renders (key repeat, →⏎ in one burst). The input handler
  // and the helpers it calls work from this live copy of the state, which the setters below update
  // synchronously (and each render re-syncs).
  const live = useRef<Live>({ phase, mode, round, secret });
  live.current = { phase, mode, round, secret };
  const mirror =
    <K extends keyof Live>(k: K, set: Dispatch<SetStateAction<Live[K]>>) =>
    (v: SetStateAction<Live[K]>) => {
      const next =
        typeof v === "function"
          ? (v as (prev: Live[K]) => Live[K])(live.current[k])
          : v;
      live.current[k] = next;
      set(next);
    };
  const setPhase = mirror("phase", setPhaseState);
  const setMode = mirror("mode", setModeState);
  const setRound = mirror("round", setRoundState);
  const setSecret = mirror("secret", setSecretState);

  const level: Level = opponent.kind === "local" ? opponent.level : "normal";
  const hintCost = opponent.kind === "local" && level === "hard" ? 1 : 0;
  const showHintText =
    opponent.kind === "real" ? !!meta.hint : level === "easy";

  // Consecutive hits (hints count) build a streak; any miss breaks it.
  useEffect(() => {
    if (!fx) return;
    if (fx.kind === "hit") {
      setStreak((n) => {
        setBestStreak((b) => Math.max(b, n + 1));
        return n + 1;
      });
    } else setStreak(0);
  }, [fx]);

  function beginRound(m: Mode = live.current.mode) {
    setStreak(0);
    setBestStreak(0);
    setFx(null);
    setOutcome(null);
    setThinking(false);
    if (m === "claudeGuess") {
      setSecret("");
      setSecretError("");
      setSay(
        "Pick a secret word and I'll try to crack it. No peeking, I promise.",
      );
      setPhase("secret");
      return;
    }
    if (opponent.kind === "real") {
      setSay("Let me think of a good word…");
      setThinking(true);
      setPhase("loading");
      return;
    }
    const w = pickWord(level, used.current);
    used.current = [...used.current.slice(-40), w.word];
    setMeta({ category: w.category, hint: level === "easy" ? w.hint : "" });
    setRound(newRound(w.word));
    setSay(
      level === "hard"
        ? "This one is nasty. No hints. Good luck!"
        : banter("greet"),
    );
    setPhase("play");
  }

  // Real Claude picks the secret word.
  useEffect(() => {
    if (phase !== "loading" || opponent.kind !== "real") return;
    const ctrl = new AbortController();
    let cancelled = false;
    (async () => {
      let w = null as ReturnType<typeof validateAiWord>;
      if (isClaudeCliAvailable()) {
        try {
          const prompt = [
            "We are playing Hangman. Pick a secret word for the human to guess.",
            "Rules: lowercase letters a-z only, a single word, 4 to 12 letters, a fun but fair choice.",
            used.current.length
              ? `Do not use: ${used.current.slice(-12).join(", ")}.`
              : "",
            'Reply with JSON only: {"word": "...", "category": "short category", "hint": "a one-line clue that does not contain the word"}',
          ]
            .filter(Boolean)
            .join("\n");
          const reply = await askClaude(prompt, {
            model: opponent.model,
            signal: ctrl.signal,
            timeoutMs: 40_000,
          });
          w = validateAiWord(extractJson(reply));
          if (w && w.hint.toLowerCase().includes(w.word)) w.hint = "";
        } catch {
          w = null;
        }
      }
      if (cancelled) return;
      if (!w) {
        const l = pickWord("normal", used.current);
        w = {
          word: l.word,
          category: l.category,
          hint: localHint(l.word, l.category),
        };
      }
      used.current = [...used.current.slice(-40), w.word];
      setMeta({ category: w.category, hint: w.hint });
      setRound(newRound(w.word));
      setThinking(false);
      setSay(banter("greet"));
      setPhase("play");
    })();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  function finish(next: RoundState, why: "solved" | "failed") {
    // mode 1: solving the word is a win for you. mode 2: the opponent failing is a win for you.
    const youWon = live.current.mode === "guess" ? why === "solved" : why === "failed";
    setOutcome(youWon ? "win" : "loss");
    setTally((t) => ({
      win: t.win + (youWon ? 1 : 0),
      loss: t.loss + (youWon ? 0 : 1),
    }));
    recordResult(game.id, youWon ? "win" : "loss");
    setLastGuesses(next.guessed.length);
    setSay(banter(youWon ? "humanWins" : "claudeWins"));
    setThinking(false);
    setPhase("over");
  }

  function commit(next: RoundState) {
    setRound(next);
    const st = status(next);
    if (st !== "playing") finish(next, st === "won" ? "solved" : "failed");
  }

  // The opponent's turn in "Bot guesses" mode.
  useEffect(() => {
    if (
      phase !== "play" ||
      mode !== "claudeGuess" ||
      status(round) !== "playing"
    )
      return;
    const ctrl = new AbortController();
    let cancelled = false;
    setThinking(true);
    if (round.guessed.length > 0 && Math.random() < 0.3)
      setSay(banter("thinking"));
    (async () => {
      const started = Date.now();
      const view = viewOf(round);
      let letter: string | undefined;
      let word: string | undefined;
      if (opponent.kind === "real") {
        const legal = ALPHABET.filter((l) => !round.guessed.includes(l));
        const res = await claudeChooseMove({
          game: "Hangman (you are the guesser)",
          state: `Secret word pattern: ${[...view.pattern].join(" ")} (${view.pattern.length} letters, _ = unknown)\nWrong letters so far: ${missLetters(round).join(", ") || "none"}\nLives left: ${view.lives}`,
          legalMoves: legal,
          hint: "Pick the single most informative unguessed letter. The word is an everyday English word.",
          model: opponent.model,
          signal: ctrl.signal,
        });
        if (res) letter = res.move.toLowerCase();
      }
      if (!letter) {
        const g = chooseGuess(
          view,
          opponent.kind === "local" ? opponent.level : "hard",
        );
        if (g.kind === "word") word = g.value;
        else letter = g.value;
      }
      await sleep(
        Math.max(0, 750 + Math.random() * 500 - (Date.now() - started)),
      );
      if (cancelled) return;
      setThinking(false);
      if (word) {
        const r = guessWord(round, word);
        setFx({ kind: r.correct ? "hit" : "miss", letter: "", at: Date.now() });
        setSay(
          r.correct
            ? `Is it "${word.toUpperCase()}"? Yes!! ${pick(C_HIT).replace("{n}", "").replace("{L}", "")}`
            : `Is it "${word.toUpperCase()}"? Ouch, no. That cost me.`,
        );
        commit(r.state);
        return;
      }
      const r = guessLetter(round, letter!);
      const L = letter!.toUpperCase();
      const after = livesLeft(r.state);
      setFx({ kind: r.hit ? "hit" : "miss", letter: letter!, at: Date.now() });
      const react = r.hit
        ? fill(pick(C_HIT), letter!, r.count)
        : after === 1
          ? pick(LOW)
          : fill(pick(C_MISS), letter!, 0);
      setSay(
        `Is there ${"aefhilmnorsx".includes(letters0(letter!)) ? "an" : "a"} "${L}"? ${react}`,
      );
      commit(r.state);
    })();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, mode, round]);

  function humanLetter(l: string) {
    const { round } = live.current;
    const r = guessLetter(round, l);
    if (r.repeat) return setSay(`You already tried "${l.toUpperCase()}".`);
    if (r.state === round) return;
    setFx({ kind: r.hit ? "hit" : "miss", letter: l, at: Date.now() });
    const after = livesLeft(r.state);
    if (r.hit)
      setSay(
        Math.random() < 0.5
          ? banter("goodMove")
          : fill(pick(HIT_LINES), l, r.count),
      );
    else if (after === 1) setSay(`${pick(LOW)} ${banter("taunt")}`);
    else
      setSay(
        Math.random() < 0.5 ? banter("badMove") : fill(pick(MISS_LINES), l, 0),
      );
    commit(r.state);
  }

  function humanHint() {
    const { round } = live.current;
    if (round.hintUsed) return setSay("One hint per word. You used it!");
    const h = revealHint(round, Math.random, hintCost);
    if (!h)
      return setSay(
        hintCost && livesLeft(round) <= hintCost
          ? "A hint would cost your last life. Too risky!"
          : "No hint to give. You are nearly there!",
      );
    setFx({ kind: "hit", letter: h.letter, at: Date.now() });
    setSay(
      `Hint: there is an "${h.letter.toUpperCase()}"!${hintCost ? " (that cost a life)" : ""}`,
    );
    commit(h.state);
  }

  useGameInput((input, key) => {
    const { phase, mode, round, secret } = live.current;
    if (phase === "start") {
      if (key.escape || input === "q") return setPhase("select");
      if (
        key.tab ||
        key.leftArrow ||
        key.rightArrow ||
        key.upArrow ||
        key.downArrow ||
        input === "h" ||
        input === "l"
      )
        return setMode((m) => (m === "guess" ? "claudeGuess" : "guess"));
      if (input === "1") return setMode("guess");
      if (input === "2") return setMode("claudeGuess");
      if (key.return || input === " ") beginRound();
      return;
    }
    if (phase === "over") {
      if (input === "q" || key.escape) return onExit();
      if (key.tab)
        return setMode((m) => (m === "guess" ? "claudeGuess" : "guess"));
      if (key.return || input === " " || input === "r") beginRound();
      return;
    }
    if (phase === "secret") {
      if (key.escape) return setPhase("start");
      if (key.return) {
        const v = validateSecret(secret);
        if (!v.ok) return setSecretError(v.error);
        setRound(newRound(v.word));
        setMeta({ category: "", hint: "" });
        setSay(`${v.word.length} letters? Ooh. Let me think…`);
        setPhase("play");
        return;
      }
      if (key.backspace || key.delete) {
        setSecretError("");
        return setSecret((s) => s.slice(0, -1));
      }
      if (/^[A-Za-z]+$/.test(input)) {
        setSecretError("");
        return setSecret((s) => (s + input).slice(0, 12));
      }
      if (input && !key.ctrl && !key.meta && !key.tab)
        setSecretError("Letters a-z only.");
      return;
    }
    if (phase === "loading") {
      if (key.escape) return onExit();
      return;
    }
    // play
    if (key.escape) return onExit();
    if (mode !== "guess" || status(round) !== "playing") return;
    if (input === "?" || input === "/") return humanHint();
    if (/^[A-Za-z]$/.test(input)) humanLetter(input.toLowerCase());
  }, phase !== "select");

  if (phase === "select") {
    return (
      <OpponentSelect
        gameId={game.id}
        title={game.title}
        icon={game.icon}
        description={game.description}
        accent={game.color}
        onBack={onExit}
        onSelect={(o) => {
          setOpponent(o);
          setTally({ win: 0, loss: 0 });
          used.current = [];
          setSay(banter("greet"));
          setPhase("start");
        }}
      />
    );
  }

  // ---------------------------------------------------------- layout
  const inner = area.rows - 4; // frame borders + status row
  const Wc = area.columns - 4;
  const big = Wc >= ROBOT_PX_W + 2 + 46 && inner >= 21;
  const roomy = big && inner >= 27;
  const level3 =
    opponent.kind === "local"
      ? `${level[0]!.toUpperCase()}${level.slice(1)}`
      : opponentLabel(opponent).replace("Real Claude · ", "✻ ");
  // The opponent's name on screen: "Bot" for the local engine, "Claude" only for a real Claude model.
  const who = opponentName(opponent);
  const MODE_LABEL: Record<Mode, string> = {
    guess: modeLabel("guess", who),
    claudeGuess: modeLabel("claudeGuess", who),
  };

  const frameRight = (
    <Text>
      <Text color={colors.dim}>SESSION </Text>
      <Text color={colors.success} bold>
        YOU {tally.win}
      </Text>
      <Text color={colors.faint}>{"  ·  "}</Text>
      <Text color={colors.claude} bold>
        {who.toUpperCase()} {tally.loss}
      </Text>
    </Text>
  );

  // ---------------------------------------------------------- start screen
  if (phase === "start") {
    const showRobot = big && inner >= 24;
    const stacked = showRobot;
    const cw = stacked
      ? Math.min(44, Wc - ROBOT_PX_W - 8)
      : Math.min(34, Math.floor((area.columns - 10) / 2));
    const blurb =
      mode === "guess"
        ? opponent.kind === "local"
          ? level === "easy"
            ? "Easy: short common words and a free clue."
            : level === "normal"
              ? "Normal: medium words, category shown."
              : "Hard: long words, no clue, and a hint costs a life."
          : "Real Claude invents the word and the clue."
        : opponent.kind === "local"
          ? level === "easy"
            ? `Easy: ${who} guesses a bit randomly.`
            : level === "normal"
              ? `Normal: ${who} plays smart but not perfect.`
              : `Hard: ${who} plays the odds perfectly.`
          : "Real Claude reasons about your pattern live.";
    const cards = (
      <Box flexDirection={stacked ? "column" : "row"}>
        <ModeCard
          mode="guess"
          active={mode === "guess"}
          width={cw}
          f={tick}
          title="1 · YOU GUESS"
          lines={[
            `${who} hides a word.`,
            "Guess it letter by letter.",
            `${MAX_LIVES} lives, one ? hint.`,
          ]}
        />
        <Box width={2} />
        <ModeCard
          mode="claudeGuess"
          active={mode === "claudeGuess"}
          width={cw}
          f={tick}
          title={`2 · ${who.toUpperCase()} GUESSES`}
          lines={[
            "You pick a secret word.",
            `Can you stump ${who}?`,
            "It answers for you.",
          ]}
        />
        {stacked && (
          <Box width={cw} justifyContent="center">
            <Text color={colors.soft} wrap="wrap">
              {blurb}
            </Text>
          </Box>
        )}
      </Box>
    );
    return (
      <GameFrame
        title={game.title}
        icon={game.icon}
        accent={game.color}
        left={
          <Text>
            <Text color={colors.dim}>VS </Text>
            <Text color={colors.claude} bold>
              {opponentLabel(opponent)}
            </Text>
          </Text>
        }
        right={frameRight}
        hints={[
          { key: "tab", label: "switch mode" },
          { key: "enter", label: "start" },
          { key: "esc", label: "back" },
        ]}
      >
        <Box flexDirection="column" alignItems="center">
          {inner >= 20 ? (
            <Headline
              text="HANGMAN"
              color={ACCENT}
              to={colors.cyan}
              maxWidth={Wc - 4}
              shine={(tick % 60) - 10}
            />
          ) : (
            <BlockText text="HANGMAN" from={ACCENT} to={colors.cyan} mini />
          )}
          <Box marginTop={inner >= 26 ? 1 : 0}>
            <Text color={colors.soft}>
              Save the robot. Every wrong letter knocks a part off.
            </Text>
          </Box>
          <Box marginTop={1}>
            {showRobot ? (
              <Box>
                <Box flexDirection="column" alignItems="center" marginRight={4}>
                  <BigRobot
                    lives={MAX_LIVES}
                    maxLives={MAX_LIVES}
                    mood={mode === "guess" ? "ok" : "happy"}
                    t={tick}
                    fall={null}
                  />
                </Box>
                <Box flexDirection="column" justifyContent="center">
                  <Text color={colors.cream} bold>
                    ◆ CHOOSE A MODE ◆
                  </Text>
                  {cards}
                </Box>
              </Box>
            ) : (
              <Box flexDirection="column" alignItems="center">
                {cards}
                <Box
                  marginTop={1}
                  width={Math.min(60, area.columns - 8)}
                  justifyContent="center"
                >
                  <Text color={colors.soft} wrap="wrap">
                    {blurb}
                  </Text>
                </Box>
              </Box>
            )}
          </Box>
        </Box>
      </GameFrame>
    );
  }

  // ---------------------------------------------------------- secret word entry
  if (phase === "secret") {
    const caret = tick % 6 < 3;
    const n = secret.length;
    const tileSize = big && inner >= 18 ? "big" : "medium";
    return (
      <GameFrame
        title={game.title}
        icon={game.icon}
        accent={game.color}
        left={
          <Text>
            <Text color={colors.claude} bold>
              {MODE_LABEL.claudeGuess}
            </Text>
            <Text color={colors.dim}> · pick your word</Text>
          </Text>
        }
        right={frameRight}
        hints={[
          { key: "a-z", label: "type" },
          { key: "enter", label: "confirm" },
          { key: "⌫", label: "erase" },
          { key: "esc", label: "back" },
        ]}
      >
        <Box flexDirection="column" alignItems="center">
          {inner >= 20 ? (
            <Headline
              text="SECRET WORD"
              color={colors.claude}
              to={colors.claudeLight}
              maxWidth={Wc - 4}
            />
          ) : (
            <BlockText
              text="SECRET"
              from={colors.claude}
              to={colors.claudeLight}
              mini
            />
          )}
          <Box marginTop={inner >= 22 ? 1 : 0}>
            <Text color={colors.soft}>
              3 to 12 letters, a-z. It stays hidden as you type.
            </Text>
          </Box>
          <Box
            marginTop={1}
            height={tileSize === "big" ? 4 : 2}
            alignItems="center"
          >
            {n === 0 ? (
              <Text color={colors.dim}>
                start typing{caret ? <Text color={colors.claude}>▌</Text> : " "}
              </Text>
            ) : (
              <Box>
                <WordTiles
                  word={"x".repeat(n)}
                  states={Array(n).fill("masked")}
                  width={Wc - 4}
                  t={tick}
                  size={tileSize}
                />
                <Text color={colors.claude}>{caret ? " ▌" : "  "}</Text>
              </Box>
            )}
          </Box>
          <Text>
            <Text color={n >= 3 ? colors.success : colors.dim} bold>
              {n}
            </Text>
            <Text color={colors.dim}> / 12 letters</Text>
            {n >= 3 && (
              <Text>
                <Text color={colors.dim}>{"   ·   "}</Text>
                <Keycap k="enter" />
                <Text color={colors.soft}> lock it in</Text>
              </Text>
            )}
          </Text>
          <Box height={1}>
            <Text color={colors.danger} bold>
              {secretError ? `✕ ${secretError}` : " "}
            </Text>
          </Box>
          <Box marginTop={1}>
            <OpponentBubble opponent={opponent} text={say} width={Math.min(56, area.columns - 8)} />
          </Box>
        </Box>
      </GameFrame>
    );
  }

  // ---------------------------------------------------------- play / over / loading
  const over = phase === "over";
  const sinceFx = fx ? Date.now() - fx.at : 9999;
  const flashLetter =
    fx?.kind === "hit" && sinceFx < 900 && fx.letter ? fx.letter : null;
  const lastKey = fx && sinceFx < 700 && fx.letter ? fx.letter : null;
  const lives = livesLeft(round);
  const moodNow: Mood = over
    ? status(round) === "won"
      ? "happy"
      : "dead"
    : lives <= 2
      ? "worried"
      : "ok";
  const fall =
    fx?.kind === "miss" && sinceFx < FALL_MS && !over
      ? sinceFx / FALL_MS
      : null;
  const hurt = fx?.kind === "miss" && sinceFx < 420 ? 1 - sinceFx / 420 : 0;
  const shake =
    fx?.kind === "miss" && sinceFx < 480
      ? ([2, 0, 2, 0, 1, 0][Math.floor(sinceFx / 80)] ?? 0)
      : 0;

  const robotColW = big ? ROBOT_PX_W + 2 : 17;
  const rw = Math.max(36, Wc - robotColW - 2);
  const bubbleW = Math.min(rw - 2, big ? 60 : 56);
  const solved = status(round) === "won";
  const tileStates: TileState[] = [...round.word].map((c) => {
    if (over && solved) return "party";
    if (round.guessed.includes(c)) return flashLetter === c ? "flash" : "shown";
    return over ? "missed" : "hidden";
  });
  const tileSize: "big" | "medium" | "small" =
    big && round.word.length * 5 <= rw
      ? "big"
      : round.word.length * 4 - 1 <= rw
        ? "medium"
        : "small";
  const misses = missLetters(round);
  const wasWord = round.word.toUpperCase();

  const title = over
    ? outcome === "win"
      ? mode === "guess"
        ? "SOLVED!"
        : "STUMPED!"
      : mode === "guess"
        ? "ROBOT DOWN"
        : "CRACKED!"
    : "";
  const resultColor = outcome === "win" ? colors.success : colors.claude;
  const resultLines: ReactNode[] = [
    <Text key="w">
      <Text color={colors.soft}>The word was </Text>
      <Text color={colors.cream} bold>
        {wasWord}
      </Text>
    </Text>,
    <Text key="s" color={colors.soft}>
      {mode === "guess"
        ? outcome === "win"
          ? `${lastGuesses} letters tried, ${lives} ${lives === 1 ? "life" : "lives"} to spare`
          : `${misses.length} wrong guesses. The robot is scrap.`
        : outcome === "win"
          ? `${who} ran out of lives after ${lastGuesses} guesses`
          : `${who} needed ${lastGuesses} guesses`}
    </Text>,
    <Box key="c" width={Math.min(48, rw - 12)} justifyContent="center">
      <Text color={colors.claudeLight} wrap="wrap">{`${opponentGlyph(opponent)} ${say}`}</Text>
    </Box>,
  ];

  const hints = over
    ? [
        { key: "enter", label: "next round" },
        { key: "tab", label: `mode: ${MODE_LABEL[mode].toLowerCase()}` },
        { key: "q", label: "menu" },
      ]
    : mode === "guess"
      ? [
          { key: "a-z", label: "guess" },
          { key: "?", label: "hint" },
          { key: "esc", label: "menu (q is a letter)" },
        ]
      : [{ key: "esc", label: "menu" }];

  const statusLeft = (
    <Text>
      <Text color={mode === "guess" ? colors.success : colors.claude} bold>
        {MODE_LABEL[mode]}
      </Text>
      <Text color={colors.dim}>{"  ·  "}</Text>
      {phase === "loading" ? (
        <Text color={colors.claudeLight}>{who} is picking a word</Text>
      ) : over ? (
        <Text color={resultColor} bold>
          {outcome === "win" ? "You won the round" : `${who} won the round`}
        </Text>
      ) : mode === "claudeGuess" ? (
        <Text color={thinking ? colors.claudeLight : colors.text}>
          {thinking ? `${who} is thinking` : `${who} guessed`}
        </Text>
      ) : (
        <Text color={colors.text}>
          <Text color={colors.dim}>level </Text>
          <Text bold>{level3}</Text>
        </Text>
      )}
    </Text>
  );

  // Category / clue card above the tiles.
  const revealedN = [...round.word].filter((c) =>
    round.guessed.includes(c),
  ).length;
  const streakPill =
    streak >= 2 ? (
      <Pill
        bg={mix(colors.orange, colors.danger, Math.min(1, (streak - 2) / 5))}
      >{`${streak >= 5 ? "ON FIRE" : "STREAK"} x${streak}`}</Pill>
    ) : null;
  const infoLine =
    mode === "guess" ? (
      <Box
        flexDirection="column"
        alignItems="center"
        borderStyle={roomy ? "round" : undefined}
        borderColor={shade(colors.info, 0.45)}
        paddingX={roomy ? 2 : 0}
        width={Math.min(rw - 2, 56)}
      >
        <Text>
          <Text color={colors.dim}>CATEGORY </Text>
          <Pill bg={shade(colors.info, 0.25)}>
            {(meta.category || "Mystery").toUpperCase()}
          </Pill>
          <Text color={colors.dim}>{"  "}</Text>
          <Pill
            bg={colors.surfaceHi}
            color={colors.cream}
          >{`${round.word.length} LETTERS`}</Pill>
          {streakPill && <Text>{"  "}</Text>}
          {streakPill}
        </Text>
        {roomy && (
          <Box>
            <Text color={colors.dim}>FOUND </Text>
            <Meter
              value={revealedN}
              max={round.word.length}
              width={Math.max(8, Math.min(18, rw - 40))}
              from={colors.success}
              to={colors.gold}
            />
            <Text
              color={colors.soft}
              bold
            >{` ${revealedN}/${round.word.length}`}</Text>
          </Box>
        )}
        <Box width={Math.min(rw - 8, 52)} justifyContent="center">
          {showHintText && meta.hint ? (
            <Text wrap="truncate">
              <Text color={colors.gold} bold>
                CLUE{" "}
              </Text>
              <Text color={colors.text}>{meta.hint}</Text>
            </Text>
          ) : round.hintUsed ? (
            <Text color={colors.dim}>hint used</Text>
          ) : over ? (
            <Text> </Text>
          ) : (
            <Text>
              <Keycap k="?" bg={shade(colors.gold, 0.5)} />
              <Text
                color={colors.soft}
              >{` reveal a letter${hintCost ? " (costs a life)" : ""}`}</Text>
            </Text>
          )}
        </Box>
      </Box>
    ) : (
      <Box
        flexDirection="column"
        alignItems="center"
        borderStyle={roomy ? "round" : undefined}
        borderColor={shade(colors.claude, 0.45)}
        paddingX={roomy ? 2 : 0}
        width={Math.min(rw - 2, 56)}
      >
        <Text>
          <Text color={colors.dim}>YOUR SECRET WORD </Text>
          <Pill
            bg={shade(colors.claude, 0.3)}
          >{`${round.word.length} LETTERS`}</Pill>
          {streakPill && <Text>{"  "}</Text>}
          {streakPill}
        </Text>
        <Text color={colors.soft}>
          {who} is guessing. Sit back and watch it sweat.
        </Text>
      </Box>
    );

  const missRow = (
    <Text>
      <Text color={colors.dim}>MISSES </Text>
      {misses.length === 0 && round.wrongWords.length === 0 ? (
        <Text color={colors.soft}>none yet</Text>
      ) : (
        <Text>
          {misses.map((m) => (
            <Text key={m}>
              <Text backgroundColor="#4A1F26" color={colors.danger} bold>
                {` ${m.toUpperCase()} `}
              </Text>
              <Text> </Text>
            </Text>
          ))}
          {round.wrongWords.map((w) => (
            <Text key={w}>
              <Text
                backgroundColor="#4A1F26"
                color={colors.danger}
                bold
                strikethrough
              >
                {` ${w.toUpperCase()} `}
              </Text>
              <Text> </Text>
            </Text>
          ))}
        </Text>
      )}
    </Text>
  );

  const left = (
    <Box
      flexDirection="column"
      width={robotColW}
      flexShrink={0}
      alignItems="center"
      justifyContent="center"
      marginLeft={shake}
    >
      {big ? (
        <BigRobot
          lives={lives}
          maxLives={round.maxLives}
          mood={moodNow}
          t={tick}
          fall={fall}
          hurt={hurt}
        />
      ) : (
        <SmallRobot rows={robotRows(lives, round.maxLives, moodNow, tick)} />
      )}
      <Box marginTop={big ? 1 : 0}>
        <LivesMeter
          lives={lives}
          max={round.maxLives}
          t={tick}
          compact={!big}
        />
      </Box>
      <Text color={colors.dim}>
        {mode === "guess" ? "your robot" : `${who}'s robot`}
      </Text>
    </Box>
  );

  let right: ReactNode;
  if (phase === "loading") {
    right = (
      <Box flexDirection="column" alignItems="center">
        <BlockText
          text="THINKING"
          from={colors.claude}
          to={colors.claudeLight}
          mini
        />
        <Box marginTop={1}>
          <Text color={colors.claudeLight}>
            <Spinner /> {who} is choosing a word…
          </Text>
        </Box>
        <Box marginTop={1}>
          <OpponentBubble opponent={opponent} text={say} thinking width={bubbleW} />
        </Box>
      </Box>
    );
  } else {
    right = (
      <Box flexDirection="column" alignItems="center">
        {infoLine}
        <Box marginTop={roomy ? 1 : 0}>
          <WordTiles
            word={round.word}
            states={tileStates}
            width={rw}
            t={tick}
            size={tileSize}
            flashAge={flashLetter ? sinceFx : 9999}
            sparks={roomy && tileSize === "big" && !over}
          />
        </Box>
        {over ? (
          <Box marginTop={roomy ? 1 : 0}>
            <HangResult
              title={title}
              color={resultColor}
              lines={resultLines}
              width={rw}
              roomy={roomy}
              win={outcome === "win"}
              hints={[
                { key: "enter", label: "next" },
                { key: "tab", label: "mode" },
                { key: "q", label: "menu" },
              ]}
            />
          </Box>
        ) : (
          <>
            <Box marginTop={roomy ? 1 : 0}>{missRow}</Box>
            <Box marginTop={roomy ? 1 : 0}>
              <Keyboard
                word={round.word}
                guessed={round.guessed}
                big={big}
                last={lastKey}
                t={tick}
              />
            </Box>
            <Box marginTop={roomy ? 1 : 0}>
              <OpponentBubble opponent={opponent} text={say} thinking={thinking} width={bubbleW} />
            </Box>
          </>
        )}
      </Box>
    );
  }

  return (
    <GameFrame
      title={`${game.title} · ${MODE_LABEL[mode]}`}
      icon={game.icon}
      accent={game.color}
      left={statusLeft}
      right={frameRight}
      hints={hints}
    >
      <Box>
        {left}
        <Box
          flexDirection="column"
          width={rw}
          marginLeft={2}
          alignItems="center"
          justifyContent="center"
        >
          {right}
        </Box>
      </Box>
    </GameFrame>
  );
}

export const game: GameDef = {
  id: "hangman",
  title: "Hangman",
  icon: "Ω",
  color: ACCENT,
  category: "quick",
  tagline: "Guess the word, or stump the bot.",
  description:
    "Guess the bot's secret word letter by letter before your robot falls apart, or switch roles and watch the bot try to crack yours.",
  controls: "a-z guess · ? hint · tab switch mode · esc menu",
  vsClaude: true,
  component: Hangman,
};
