/**
 * HTML → PNG with headless Google Chrome (or Chromium), the way scripts/shot.sh did it, minus tmux.
 * A throwaway profile directory keeps it from touching (or colliding with) the user's own Chrome.
 * When no browser is found the caller keeps the HTML: a PNG is a convenience, never a requirement.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAC_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
];
const PATH_CANDIDATES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome'];

/**
 * The browser to use: $CHROME, a macOS app bundle, or the first Chrome/Chromium on PATH.
 * `appBundles` is only overridden by tests.
 */
export function findChrome(
  env: Readonly<Record<string, string | undefined>> = process.env,
  appBundles: readonly string[] = MAC_CANDIDATES,
): string | undefined {
  const explicit = env['CHROME'];
  if (explicit) return existsSync(explicit) ? explicit : undefined;
  for (const p of appBundles) if (existsSync(p)) return p;
  const dirs = (env['PATH'] ?? '').split(':').filter(Boolean);
  for (const name of PATH_CANDIDATES) {
    for (const dir of dirs) {
      const full = join(dir, name);
      if (existsSync(full)) return full;
    }
  }
  return undefined;
}

/** Screenshot options. */
export interface ShotOptions {
  /** Window size in CSS pixels (the page's `harness-size`). */
  readonly width: number;
  readonly height: number;
  /** Device scale factor (2 gives a crisp retina-like PNG). Default 1. */
  readonly scale?: number;
  /** Browser executable (default: findChrome()). */
  readonly chrome?: string;
  readonly timeoutMs?: number;
}

/** What happened. */
export type ShotResult = { readonly ok: true; readonly png: string } | { readonly ok: false; readonly reason: string };

/** Reads the `<meta name="harness-size" content="WxH">` screenToHtml writes. */
export function htmlSizeHint(html: string): { width: number; height: number } | undefined {
  const m = /<meta name="harness-size" content="(\d+)x(\d+)">/.exec(html);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : undefined;
}

/** Renders `htmlPath` to `pngPath`. Never throws for a missing or failing browser: see `reason`. */
export async function htmlToPng(htmlPath: string, pngPath: string, opts: ShotOptions): Promise<ShotResult> {
  const chrome = opts.chrome ?? findChrome();
  if (!chrome) return { ok: false, reason: 'no Chrome or Chromium found (set CHROME=/path/to/chrome)' };
  const profile = await mkdtemp(join(tmpdir(), 'sudocade-shot-'));
  const out = resolve(pngPath);
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--mute-audio',
    // Chrome asks the macOS login keychain for its "Safe Storage" key at start. Tests run with a
    // temporary HOME, where no keychain exists, and macOS then shows a "Keychain Not Found"
    // dialog on the owner's screen. A throwaway profile needs no keychain at all.
    '--use-mock-keychain',
    '--password-store=basic',
    `--user-data-dir=${profile}`,
    `--force-device-scale-factor=${opts.scale ?? 1}`,
    `--window-size=${Math.ceil(opts.width)},${Math.ceil(opts.height)}`,
    `--screenshot=${out}`,
    pathToFileURL(resolve(htmlPath)).href,
  ];
  try {
    await new Promise<void>((done, fail) => {
      execFile(chrome, args, { timeout: opts.timeoutMs ?? 30_000 }, (error, _stdout, stderr) => {
        if (error) fail(new Error(`${error.message}\n${String(stderr).slice(-400)}`));
        else done();
      });
    });
    const st = await stat(out).catch(() => undefined);
    if (!st || st.size === 0) return { ok: false, reason: 'Chrome ran but wrote no screenshot' };
    return { ok: true, png: out };
  } catch (error) {
    return { ok: false, reason: `Chrome failed: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
}
