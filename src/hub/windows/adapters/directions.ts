/**
 * The last rung: written directions when nothing could switch precisely (research 07 §6.4):
 * `"api-server" (Claude) is in Alacritty, tty s004. Switch with ⌘Tab, then ⌘` between its windows.`
 * Every value from the record is cleaned again (titles quote model output).
 */

import { cleanUntrustedText, projectName, terminalEnvArg, type FocusTarget } from '../../contracts/index.js';
import { EDITOR_TERMINALS, identifyTerminal, terminalDisplayName } from '../identify.js';
import type { SudocadeWindowAdapter } from '../types.js';

/** Longest directions text. */
export const DIRECTIONS_MAX = 200;

const AGENT_LABELS: Readonly<Record<string, string>> = Object.freeze({ claude: 'Claude', codex: 'Codex' });

/** `/dev/ttys004` → `s004`, `/dev/pts/3` → `pts/3`. */
export function shortTty(tty: string): string {
  return tty.replace(/^\/dev\/(?:tty(?=s\d))?/, '');
}

/** How to switch windows by hand on `platform`. */
export function switchTip(platform: string, env: FocusTarget['env']): string {
  if (platform === 'darwin') {
    const id = identifyTerminal(env);
    if (id !== undefined && EDITOR_TERMINALS.has(id)) return 'Switch with ⌘Tab, then look in its terminal panel.';
    return 'Switch with ⌘Tab, then ⌘` between its windows.';
  }
  if (platform === 'win32') {
    const id = identifyTerminal(env);
    if (id !== undefined && EDITOR_TERMINALS.has(id)) return 'Switch with Alt+Tab, then look in its terminal panel.';
    return id === 'wt' ? 'Switch with Alt+Tab, then Ctrl+Tab between its tabs.' : 'Switch with Alt+Tab.';
  }
  if (env.HYPRLAND_INSTANCE_SIGNATURE !== undefined) return 'Switch with your Hyprland workspace keys (Super+number).';
  return 'Switch with Alt+Tab or your window manager.';
}

/** The directions for one session. */
export function sessionDirections(target: FocusTarget, platform: string): string {
  const project = target.cwd !== undefined && target.cwd !== '' ? cleanUntrustedText(projectName(target.cwd), 40) : '';
  const name = cleanUntrustedText(target.title ?? '', 40) || (project !== '?' ? project : '') || 'The session';
  const agent = AGENT_LABELS[target.agent] ?? cleanUntrustedText(target.agent, 16);
  const where = terminalDisplayName(target.env) ?? 'another terminal window';
  const marks: string[] = [];
  const pane = terminalEnvArg(target.env, 'TMUX_PANE');
  if (pane !== undefined) marks.push(`tmux pane ${pane}`);
  if (target.tty !== undefined && /^\/dev\//.test(target.tty)) marks.push(`tty ${shortTty(target.tty)}`);
  const text = `"${name}" (${agent}) is in ${where}${marks.length > 0 ? `, ${marks.join(', ')}` : ''}. ${switchTip(platform, target.env)}`;
  return cleanUntrustedText(text, DIRECTIONS_MAX);
}

/** The directions adapter (every platform, last in the chain). */
export function createDirectionsAdapter(platform: string): SudocadeWindowAdapter {
  return {
    id: 'directions',
    label: 'Written directions',
    layer: 'directions',
    order: 100,
    async detect() {
      return { available: true };
    },
    directions: (target) => sessionDirections(target, platform),
  };
}
