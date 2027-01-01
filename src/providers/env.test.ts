// The environment a provider child gets: the outer agent session's own variables are gone, the
// player's settings for the CLIs stay (whatever their prefix), and the internal markers are set.
import { describe, expect, it } from 'vitest';

import { AGENT_SESSION_PREFIXES, AGENT_SESSION_VARS, SUDOCADE_INTERNAL_ENV, LEGACY_INTERNAL_ENV, isAgentSessionVar, providerEnv } from './env.js';

/** What a shell inside a Claude Code session, a plugin hook, and a Codex session carry. */
const SESSION = {
  CLAUDECODE: '1',
  CLAUDE_PID: '4242',
  CLAUDE_PROJECT_DIR: '/work/project',
  CLAUDE_ENV_FILE: '/tmp/env-file',
  CLAUDE_AGENT_SDK_VERSION: '1.2.3',
  CLAUDE_PLUGIN_ROOT: '/plugins/sudocade',
  CLAUDE_PLUGIN_DATA: '/plugins/sudocade-data',
  CLAUDE_CODE_SESSION_ID: 'outer-session',
  CLAUDE_CODE_SESSION_ATTENDED: '1',
  CLAUDE_CODE_SESSION_ACCESS_TOKEN: 'outer-session-token',
  CLAUDE_CODE_ENTRYPOINT: 'cli',
  CLAUDE_CODE_EXECPATH: '/opt/claude/claude',
  CLAUDE_CODE_SSE_PORT: '5555',
  CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc.sock',
  CLAUDE_CODE_MESSAGING_TOKEN: 'outer-messaging-token',
  CLAUDE_CODE_CHILD_SESSION: '1',
  CLAUDE_CODE_CHILD_NOTES_DIR: '/tmp/notes',
  CLAUDE_CODE_PARENT_SESSION_ID: 'parent',
  CLAUDE_CODE_AGENT_ID: 'agent-7',
  CLAUDE_CODE_TEAM_NAME: 'team',
  CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS: '1',
  CLAUDE_CODE_REMOTE: 'true',
  CLAUDE_CODE_REMOTE_SESSION_ID: 'remote-1',
  CLAUDE_CODE_CONTAINER_ID: 'c-1',
  SUDOCADE_CLAUDE_MOD: 'outer-mod',
  CODEX_THREAD_ID: 'outer-thread',
  CODEX_SESSION_ID: 'outer-codex-session',
  CODEX_SANDBOX: 'seatbelt',
  CODEX_SANDBOX_NETWORK_DISABLED: '1',
  CODEX_MANAGED_BY_NPM: '1',
  CODEX_MANAGED_BY_BUN: '1',
  CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'vscode',
};

/** The player's own setup: how their CLIs sign in, which backend they use, where their config is. */
const PLAYER = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/p',
  LANG: 'en_US.UTF-8',
  SUDOCADE_HOME: '/home/p/.sudocade',
  CLAUDE_CONFIG_DIR: '/home/p/.claude-work',
  CLAUDE_CODE_USE_BEDROCK: '1',
  CLAUDE_CODE_USE_VERTEX: '1',
  CLAUDE_CODE_USE_FOUNDRY: '1',
  CLAUDE_CODE_SKIP_BEDROCK_AUTH: '1',
  CLAUDE_CODE_OAUTH_TOKEN: 'the-players-own-token',
  CLAUDE_CODE_API_KEY_HELPER_TTL_MS: '60000',
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: '4096',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_SUBAGENT_MODEL: 'haiku',
  CLAUDE_CODE_SOME_SETTING_OF_NEXT_YEAR: 'x',
  ANTHROPIC_API_KEY: 'the-players-own-key',
  ANTHROPIC_BASE_URL: 'https://gateway.example.invalid',
  ANTHROPIC_MODEL: 'some-model',
  AWS_PROFILE: 'work',
  AWS_REGION: 'eu-central-1',
  HTTPS_PROXY: 'http://proxy.example.invalid:8080',
  NODE_EXTRA_CA_CERTS: '/etc/ca.pem',
  CODEX_HOME: '/home/p/.codex-work',
  CODEX_API_KEY: 'the-players-own-codex-key',
  CODEX_CA_CERTIFICATE: '/etc/ca.pem',
  CODEX_SOME_SETTING_OF_NEXT_YEAR: 'x',
  OPENAI_API_KEY: 'the-players-own-openai-key',
  OPENAI_BASE_URL: 'https://gateway.example.invalid/v1',
};

describe('providerEnv', () => {
  it('drops every variable of the outer agent session and nothing else', () => {
    const env = providerEnv({ ...SESSION, ...PLAYER });
    expect(env).toEqual({ ...PLAYER, [SUDOCADE_INTERNAL_ENV]: '1', [LEGACY_INTERNAL_ENV]: '1' });
    for (const name of Object.keys(SESSION)) expect(isAgentSessionVar(name), name).toBe(true);
  });

  // The player's own CLI settings share the CLAUDE_CODE_ and CODEX_ prefixes with session variables.
  // Dropping by prefix made Claude Code on Bedrock or Vertex, or with a token in the environment,
  // "not signed in" as an opponent although it works in the player's terminal.
  it("keeps the player's own CLI settings, also those named CLAUDE_CODE_… and CODEX_…", () => {
    const env = providerEnv({ ...SESSION, ...PLAYER });
    for (const [name, value] of Object.entries(PLAYER)) {
      expect(isAgentSessionVar(name), name).toBe(false);
      expect(env[name], name).toBe(value);
    }
    for (const name of ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_OAUTH_TOKEN', 'CODEX_API_KEY', 'CODEX_HOME']) expect(Object.keys(env)).toContain(name);
  });

  it('never matches by the whole CLAUDE_CODE_ or CODEX_ prefix', () => {
    for (const prefix of AGENT_SESSION_PREFIXES) {
      expect('CLAUDE_CODE_'.startsWith(prefix), prefix).toBe(false);
      expect('CODEX_'.startsWith(prefix), prefix).toBe(false);
      expect('CLAUDE_'.startsWith(prefix), prefix).toBe(false);
      expect('ANTHROPIC_'.startsWith(prefix), prefix).toBe(false);
    }
    // Every listed name is upper case, as names are compared.
    for (const name of [...AGENT_SESSION_VARS, ...AGENT_SESSION_PREFIXES]) expect(name).toBe(name.toUpperCase());
  });

  it('sets both internal markers, whatever the hub itself carried', () => {
    expect(providerEnv({})).toEqual({ SUDOCADE_INTERNAL: '1', CLAUDE_GAME_INTERNAL: '1' });
    expect(providerEnv({ SUDOCADE_INTERNAL: '0', CLAUDE_GAME_INTERNAL: '', Sudocade_Internal: '0', PATH: '/bin' })).toEqual({ PATH: '/bin', SUDOCADE_INTERNAL: '1', CLAUDE_GAME_INTERNAL: '1' });
  });

  it('compares names without regard to case (Windows) and leaves unset variables out', () => {
    const env = providerEnv({ Claude_Code_Session_Id: 's', claudecode: '1', codex_thread_id: 't', Claude_Code_Use_Bedrock: '1', Path: 'C:\\bin', Codex_Home: 'C:\\codex', GONE: undefined });
    expect(env).toEqual({ Claude_Code_Use_Bedrock: '1', Path: 'C:\\bin', Codex_Home: 'C:\\codex', SUDOCADE_INTERNAL: '1', CLAUDE_GAME_INTERNAL: '1' });
  });
});
