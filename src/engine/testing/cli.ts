/**
 * Command lines for scripts/harness/{run,screen,shot}.mjs. Each returns an exit status instead of
 * exiting, so they are testable; the .mjs files are two-line launchers that load this through tsx.
 * Output goes to the given writer (stdout in the launchers): plain text, never terminal control.
 */

import { readdirSync, statSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { htmlSizeHint, htmlToPng } from './chrome.js';
import { htmlPageSize, screenToHtml } from './html.js';
import { REPO_ROOT } from './paths.js';
import { TERMINAL_PROFILES, frameText, type TerminalProfileName } from './pty.js';
import { findFrames, formatStats, parseRecording, recordingStats, type Recording } from './recording.js';
import { formatReplayPoint, parseReplayPoint, replay, resolveReplayPoint } from './replay.js';
import { checkRestore } from './restore.js';
import { formatRunSummary, runScenario, safeName } from './run.js';

/** Where CLI text goes. */
export interface CliOut {
  out(text: string): void;
  err(text: string): void;
}

export const processOut: CliOut = {
  out: (t) => process.stdout.write(`${t}\n`),
  err: (t) => process.stderr.write(`${t}\n`),
};

/**
 * A warning line when `<dist>/main.js` is older than the newest file under `srcDir`, else undefined.
 * A harness run against an old build shows old behaviour (for example ESC output on TERM=dumb), so
 * the report must say so instead of letting it pass for the current source.
 */
export function staleDistWarning(dist: string, srcDir: string): string | undefined {
  let built: number;
  try {
    built = statSync(join(dist, 'main.js')).mtimeMs;
  } catch {
    return undefined;
  }
  let newest = 0;
  let newestFile = '';
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
        const t = statSync(full).mtimeMs;
        if (t > newest) ((newest = t), (newestFile = full));
      }
    }
  };
  walk(srcDir);
  return newest > built ? `warning: ${dist} is older than ${newestFile}: run \`npm run build\` first, or this run shows the old behaviour` : undefined;
}

function parseSize(text: string, what: string): { width: number; height: number } {
  const m = /^(\d+)x(\d+)$/.exec(text);
  if (!m) throw new Error(`${what} must look like 120x40, got "${text}"`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

function parseEnv(pairs: readonly string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const kv of pairs) {
    const i = kv.indexOf('=');
    if (i <= 0) throw new Error(`--env needs KEY=VALUE, got "${kv}"`);
    env[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return env;
}

function splitDashDash(argv: readonly string[]): { opts: string[]; command: string[] } {
  const i = argv.indexOf('--');
  return i < 0 ? { opts: [...argv], command: [] } : { opts: argv.slice(0, i), command: argv.slice(i + 1) };
}

export const RUN_USAGE = `usage: scripts/harness/run.sh [options] -- <command…>
       scripts/harness/run.sh [options] --sudocade "<args>"     (node <dist>/main.js <args>)

  --cols N --rows N      terminal size in cells (default 120x40)
  --px WxH               text-area size in pixels
  --profile NAME         terminal to impersonate: ${TERMINAL_PROFILES.join(', ')} (default ghostty)
  --keys DSL             input script, e.g. "wait 1s; key down; key enter; wait 500ms"
  --keys-file FILE       input script from a file
  --out DIR              output directory (default $TMPDIR/sudocade-harness)
  --name NAME            output base name (default: from the command)
  --env KEY=VALUE        extra environment (repeatable)
  --no-isolate           use the real SUDOCADE_HOME / CLAUDE_GAME_HOME (default: a fresh temp dir)
  --dist DIR             build output for --sudocade (default ./dist)
  --at POINT             screen to show: auto (default), end, mark:<label>, frame:<n>, time:<ms>
  --end HOW              after the script: term (default), wait, hangup, kill
  --timeout SECONDS      hard limit (default 120)
  --no-png --scale N     skip the PNG / device scale factor (default 1)
  --expect TEXT          exit 1 unless the screen shows TEXT
  --check-restore        exit 1 unless the terminal was restored at exit
  --expect-no-escapes    exit 5 if the app writes any ESC byte (default for --profile dumb)
  --allow-escapes        never flag ESC bytes, even for --profile dumb
  --json                 print the result as JSON instead of the report`;

/** scripts/harness/run.mjs */
export async function runMain(argv: readonly string[], io: CliOut = processOut): Promise<number> {
  const { opts, command } = splitDashDash(argv);
  let values;
  try {
    ({ values } = parseArgs({
      args: opts,
      allowPositionals: false,
      options: {
        cols: { type: 'string' },
        rows: { type: 'string' },
        px: { type: 'string' },
        profile: { type: 'string' },
        keys: { type: 'string' },
        'keys-file': { type: 'string' },
        out: { type: 'string' },
        name: { type: 'string' },
        env: { type: 'string', multiple: true },
        'no-isolate': { type: 'boolean' },
        sudocade: { type: 'string' },
        dist: { type: 'string' },
        at: { type: 'string' },
        end: { type: 'string' },
        timeout: { type: 'string' },
        'no-png': { type: 'boolean' },
        scale: { type: 'string' },
        expect: { type: 'string', multiple: true },
        'check-restore': { type: 'boolean' },
        'expect-no-escapes': { type: 'boolean' },
        'allow-escapes': { type: 'boolean' },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\n${RUN_USAGE}`);
    return 2;
  }
  if (values.help) {
    io.out(RUN_USAGE);
    return 0;
  }
  if (values['expect-no-escapes'] && values['allow-escapes']) {
    io.err(`--expect-no-escapes and --allow-escapes exclude each other\n${RUN_USAGE}`);
    return 2;
  }
  try {
    const dist = resolve(values.dist ?? join(REPO_ROOT, 'dist'));
    const cmd = values.sudocade !== undefined ? ['node', join(dist, 'main.js'), ...values.sudocade.split(/\s+/).filter(Boolean)] : command;
    if (cmd.length === 0) {
      io.err(`no command: put it after --, or use --sudocade "<args>"\n${RUN_USAGE}`);
      return 2;
    }
    if (values.sudocade !== undefined) {
      const warn = staleDistWarning(dist, join(REPO_ROOT, 'src'));
      if (warn) io.err(warn);
    }
    const profile = (values.profile ?? 'ghostty') as TerminalProfileName;
    if (!TERMINAL_PROFILES.includes(profile)) throw new Error(`unknown profile "${profile}" (known: ${TERMINAL_PROFILES.join(', ')})`);
    const end = values.end ?? 'term';
    if (end !== 'term' && end !== 'wait' && end !== 'hangup' && end !== 'kill') throw new Error(`--end must be term, wait, hangup or kill`);
    let keys = values.keys ?? '';
    if (values['keys-file']) keys = `${await readFile(values['keys-file'], 'utf8')}\n${keys}`;
    const name = safeName(values.name ?? values.sudocade ?? cmd.slice(1).map((a) => basename(a)).join('-'));
    const px = values.px ? parseSize(values.px, '--px') : undefined;
    const result = await runScenario({
      argv: cmd,
      cols: values.cols ? Number(values.cols) : 120,
      rows: values.rows ? Number(values.rows) : 40,
      ...(px ? { px } : {}),
      profile,
      keys,
      outDir: resolve(values.out ?? join(tmpdir(), 'sudocade-harness')),
      name,
      env: parseEnv(values.env ?? []),
      isolate: !values['no-isolate'],
      end,
      timeoutMs: values.timeout ? Number(values.timeout) * 1000 : 120_000,
      at: values.at ? parseReplayPoint(values.at) : 'auto',
      png: !values['no-png'],
      scale: values.scale ? Number(values.scale) : 1,
      ...(values['expect-no-escapes'] ? { escapes: 'forbid' as const } : values['allow-escapes'] ? { escapes: 'allow' as const } : {}),
    });
    if (values.json) {
      io.out(
        JSON.stringify(
          {
            status: result.status,
            at: result.at,
            recording: result.recordingPath,
            text: result.textPath,
            html: result.htmlPath,
            png: result.pngPath ?? null,
            pngError: result.pngError ?? null,
            stats: result.stats,
            restore: { ok: result.restore.ok, problems: result.restore.problems },
            violations: result.violations,
            notes: result.notes,
            screen: result.screen.lines,
          },
          null,
          2,
        ),
      );
    } else io.out(formatRunSummary(result));
    let status = result.status;
    for (const text of values.expect ?? []) {
      if (!result.screen.contains(text)) {
        io.err(`expected the screen to show "${text}"`);
        status = status || 1;
      }
    }
    if (values['check-restore'] && !result.restore.ok) status = status || 1;
    return status;
  } catch (error) {
    io.err(`run: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

export const SCREEN_USAGE = `usage: node scripts/harness/screen.mjs <recording.ndjson> [options]

  --at POINT        end (default), auto, mark:<label>, frame:<n> (-1 = last), time:<ms>
  --box             print the screen framed with row numbers
  --html FILE       also write an HTML rendering
  --png FILE        also write a PNG (headless Chrome)
  --scale N         PNG device scale factor (default 1)
  --stats           print bytes, frames, fps, CPU
  --frames          list every frame (start, size, time)
  --restore         print the restore check
  --json            print lines, cursor and modes as JSON`;

/** scripts/harness/screen.mjs */
export async function screenMain(argv: readonly string[], io: CliOut = processOut): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        at: { type: 'string' },
        box: { type: 'boolean' },
        html: { type: 'string' },
        png: { type: 'string' },
        scale: { type: 'string' },
        stats: { type: 'boolean' },
        frames: { type: 'boolean' },
        restore: { type: 'boolean' },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\n${SCREEN_USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help || positionals.length !== 1) {
    (values.help ? io.out : io.err)(SCREEN_USAGE);
    return values.help ? 0 : 2;
  }
  try {
    const rec = parseRecording(await readFile(positionals[0]!, 'utf8'));
    const point = resolveReplayPoint(rec, values.at ? parseReplayPoint(values.at) : 'end');
    const screen = await replay(rec, point);
    if (values.json) {
      io.out(JSON.stringify({ at: formatReplayPoint(point), cols: screen.cols, rows: screen.rows, buffer: screen.buffer, cursor: screen.cursor, cursorVisible: screen.cursorVisible, lines: screen.lines }, null, 2));
    } else io.out(values.box ? frameText(screen) : screen.lines.join('\n'));
    if (values.stats) io.out(`\n${formatStats(recordingStats(rec))}`);
    if (values.frames) io.out(`\n${formatFrames(rec)}`);
    if (values.restore) {
      const r = checkRestore(rec);
      io.out(r.ok ? '\nrestore: ok' : `\nrestore: NOT RESTORED\n${r.problems.map((p) => `  - ${p}`).join('\n')}\n  tail: ${r.tail}`);
    }
    const htmlOpts = { title: basename(positionals[0]!), fg: rec.start.fg, bg: rec.start.bg, caption: `${rec.start.argv.join(' ')} · ${rec.start.profile} · ${formatReplayPoint(point)}` };
    if (values.html || values.png) {
      const htmlPath = values.html ?? `${values.png!.replace(/\.png$/i, '')}.html`;
      await writeFile(htmlPath, screenToHtml(screen, htmlOpts));
      if (values.png) {
        const shot = await htmlToPng(htmlPath, values.png, { ...htmlPageSize(screen.cols, screen.rows, htmlOpts), scale: values.scale ? Number(values.scale) : 1 });
        if (shot.ok) io.err(`png: ${shot.png}`);
        else io.err(`png: not made (${shot.reason}); html: ${htmlPath}`);
      }
    }
    return 0;
  } catch (error) {
    io.err(`screen: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

/** One line per frame: index, byte range, size, time. */
export function formatFrames(rec: Recording): string {
  const { method, frames } = findFrames(rec);
  const lines = [`${frames.length} frames (${method}):`];
  for (const f of frames) lines.push(`  #${String(f.index).padEnd(5)} @${f.t.toFixed(1).padStart(9)} ms  ${String(f.end - f.start).padStart(7)} B  [${f.start}, ${f.end})`);
  return lines.join('\n');
}

export const SHOT_USAGE = `usage: node scripts/harness/shot.mjs <page.html | recording.ndjson> [-o out.png] [--at POINT] [--scale N]

Renders a page from screen.mjs --html (or a recording, replayed at --at, default auto) to a PNG with
headless Chrome. Without Chrome it keeps the HTML and says where it is.`;

/** scripts/harness/shot.mjs */
export async function shotMain(argv: readonly string[], io: CliOut = processOut): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        out: { type: 'string', short: 'o' },
        at: { type: 'string' },
        scale: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\n${SHOT_USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help || positionals.length !== 1) {
    (values.help ? io.out : io.err)(SHOT_USAGE);
    return values.help ? 0 : 2;
  }
  try {
    const input = positionals[0]!;
    let htmlPath = input;
    let size: { width: number; height: number } | undefined;
    if (/\.ndjson$|\.jsonl$/i.test(input)) {
      const rec = parseRecording(await readFile(input, 'utf8'));
      const point = resolveReplayPoint(rec, values.at ? parseReplayPoint(values.at) : 'auto');
      const screen = await replay(rec, point);
      const htmlOpts = { title: basename(input), fg: rec.start.fg, bg: rec.start.bg, caption: `${rec.start.argv.join(' ')} · ${rec.start.profile} · ${formatReplayPoint(point)}` };
      htmlPath = input.replace(/\.(ndjson|jsonl)$/i, '.html');
      await writeFile(htmlPath, screenToHtml(screen, htmlOpts));
      size = htmlPageSize(screen.cols, screen.rows, htmlOpts);
    } else {
      size = htmlSizeHint(await readFile(input, 'utf8'));
      if (!size) throw new Error(`${input} has no harness-size hint; render it with screen.mjs --html`);
    }
    const out = values.out ?? htmlPath.replace(/\.html?$/i, '') + '.png';
    const shot = await htmlToPng(htmlPath, out, { ...size, scale: values.scale ? Number(values.scale) : 1 });
    if (!shot.ok) {
      io.err(`shot: no PNG (${shot.reason}); the HTML is at ${resolve(htmlPath)}`);
      io.out(resolve(htmlPath));
      return 0;
    }
    io.out(shot.png);
    return 0;
  } catch (error) {
    io.err(`shot: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
