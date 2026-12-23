import { CONFIG_FILE, readJson, writeJson } from './paths.js';

export type ClaudeModel = 'haiku' | 'sonnet' | 'opus';

export interface Config {
  /** Command prefix that opens a new terminal for `claude-game open`, e.g. "alacritty -e" or "kitty". Empty = detect one. */
  terminalCommand: string;
  /** Ring the terminal bell when Claude is done. */
  bell: boolean;
  /** Send a desktop notification (notify-send / osascript) when Claude is done. */
  desktopNotify: boolean;
  /** Default model for "Real Claude" opponents. */
  realClaudeModel: ClaudeModel;
  /**
   * Font size (points) for windows claude-game opens itself (`claude-game open`), when the terminal
   * is one we know how to configure. 0 keeps the terminal's own size.
   */
  fontSize: number;
}

/**
 * The tmux split, auto-open and snooze settings (autoLaunch, split, splitSize, snoozeMinutes) are
 * gone with the features: the Ducky Games hub replaces them. Old config files that still hold them
 * load fine; the keys are ignored and dropped on the next save.
 */
export const DEFAULT_CONFIG: Config = {
  terminalCommand: '',
  bell: true,
  desktopNotify: true,
  realClaudeModel: 'haiku',
  fontSize: 13,
};

export function loadConfig(): Config {
  const raw = readJson<Partial<Config> | null>(CONFIG_FILE, {});
  // A hand-edited file with a wrong type must not break hooks or the game: keep the default instead.
  const out = { ...DEFAULT_CONFIG };
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(DEFAULT_CONFIG) as (keyof Config)[]) {
      if (typeof raw[k] === typeof DEFAULT_CONFIG[k]) (out as Record<string, unknown>)[k] = raw[k];
    }
  }
  return out;
}

export function saveConfig(patch: Partial<Config>): Config {
  const next = { ...loadConfig(), ...patch };
  writeJson(CONFIG_FILE, next);
  return next;
}

/** Parse a CLI string value into the type of the existing config key. */
export function coerceConfigValue(key: keyof Config, raw: string): Config[keyof Config] {
  const current = DEFAULT_CONFIG[key];
  if (typeof current === 'boolean') return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
  if (typeof current === 'number') {
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new Error(`${key} must be a number`);
    return n;
  }
  return raw;
}
