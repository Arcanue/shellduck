import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';

/** Quote one argument for POSIX sh. */
export function shq(arg: string): string {
  return /^[A-Za-z0-9_./:=%@+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function shellJoin(args: string[]): string {
  return args.map(shq).join(' ');
}

const whichCache = new Map<string, boolean>();
export function hasCommand(cmd: string): boolean {
  if (!whichCache.has(cmd)) {
    const r = spawnSync('sh', ['-c', `command -v ${shq(cmd)}`], { stdio: 'ignore' });
    whichCache.set(cmd, r.status === 0);
  }
  return whichCache.get(cmd)!;
}

/** Fire and forget: never blocks, never throws. */
export function spawnDetached(cmd: string, args: string[], cwd?: string): void {
  try {
    const child = spawn(cmd, args, {
      detached: true,
      stdio: 'ignore',
      cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    /* ignore */
  }
}

/** The command that re-runs this CLI: [node, /abs/path/cli.js]. */
export function selfCommand(): string[] {
  const script = fs.realpathSync(process.argv[1]!);
  return [process.execPath, script];
}
