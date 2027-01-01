/**
 * The environment of a CLI the provider layer starts (a probe, or an opponent's warm process).
 *
 * - `SUDOCADE_INTERNAL=1` (and the legacy `CLAUDE_GAME_INTERNAL=1`): Sudocade's status writers, hooks and
 *   mod stay silent in that process and in everything it starts, so an opponent never shows up as an
 *   agent session in the hub (`src/hub/contracts/sessions.ts` `isInternalAgentEnv`).
 * - The variables that **identify the agent session** the hub may have been started from are
 *   dropped: a child must not look like, or talk to, that session (its id, its messaging socket and
 *   token, its plugin and project directories, its sandbox).
 * - **Everything else stays, the player's own settings for the CLIs included**, whatever they are
 *   called: which backend Claude Code talks to (`CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`),
 *   a sign-in the player put into the environment (`CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`,
 *   `CODEX_API_KEY`), where the CLIs keep their configuration (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`),
 *   proxies and certificates, PATH and HOME. Without them the CLI the player uses every day would
 *   be "not signed in" here, or would run as something else.
 *
 * So the session variables are listed by name and by family, never by a whole `CLAUDE_CODE_` or
 * `CODEX_` prefix: both prefixes are shared by session variables and by settings. A session variable
 * of a future CLI version that is not listed yet passes through; the marker above still keeps that
 * child out of the sessions list. (A hub window opened from an agent session is cleaned by its
 * launcher before the hub starts: `hubWindowEnv`, `src/hub/contracts/windows.ts`.)
 *
 * Nothing here reads a credential: the environment is handed on as it is, and the CLIs find their
 * own sign-in.
 */

/** The marker every provider child carries. */
export const SUDOCADE_INTERNAL_ENV = 'SUDOCADE_INTERNAL';
/** The older marker, still honoured by installed hooks. */
export const LEGACY_INTERNAL_ENV = 'CLAUDE_GAME_INTERNAL';

/** Variables that belong to one agent session (exact names). */
export const AGENT_SESSION_VARS: readonly string[] = Object.freeze([
  // Claude Code: "you are inside a session", which one, how and from where it was started.
  'CLAUDECODE',
  'CLAUDE_PID',
  'CLAUDE_PROJECT_DIR',
  'CLAUDE_ENV_FILE',
  'CLAUDE_AGENT_SDK_VERSION',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS',
  'CLAUDE_CODE_REMOTE',
  'CLAUDE_CODE_CONTAINER_ID',
  // Sudocade's own mod inside a Claude Code session.
  'SUDOCADE_CLAUDE_MOD',
  // Codex: the thread, and how the outer CLI was launched.
  'CODEX_THREAD_ID',
  'CODEX_SESSION_ID',
  'CODEX_MANAGED_BY_NPM',
  'CODEX_MANAGED_BY_BUN',
  'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
]);

/**
 * Families of session variables: every name starting with one of these belongs to one agent session
 * (`CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_PLUGIN_ROOT`,
 * `CODEX_SANDBOX_NETWORK_DISABLED`, …). No setting of either CLI starts with one of them.
 */
export const AGENT_SESSION_PREFIXES: readonly string[] = Object.freeze([
  'CLAUDE_PLUGIN_',
  'CLAUDE_CODE_SESSION_',
  'CLAUDE_CODE_MESSAGING_',
  'CLAUDE_CODE_CHILD_',
  'CLAUDE_CODE_PARENT_',
  'CLAUDE_CODE_AGENT_',
  'CLAUDE_CODE_TEAM_',
  'CLAUDE_CODE_REMOTE_',
  'CODEX_SANDBOX',
]);

/**
 * True for a variable that identifies the agent session this process was started from. False for
 * everything else, a CLI's own settings included. Names compare without regard to case (Windows).
 */
export function isAgentSessionVar(name: string): boolean {
  const n = name.toUpperCase();
  return AGENT_SESSION_VARS.includes(n) || AGENT_SESSION_PREFIXES.some((p) => n.startsWith(p));
}

/** The environment for a provider child, from the hub's own. */
export function providerEnv(base: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    // The markers are set below under their exact names (a differently-cased copy must not survive beside them).
    const upper = key.toUpperCase();
    if (value === undefined || isAgentSessionVar(key) || upper === SUDOCADE_INTERNAL_ENV || upper === LEGACY_INTERNAL_ENV) continue;
    env[key] = value;
  }
  env[SUDOCADE_INTERNAL_ENV] = '1';
  env[LEGACY_INTERNAL_ENV] = '1';
  return env;
}
