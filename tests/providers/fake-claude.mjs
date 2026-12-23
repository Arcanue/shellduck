#!/usr/bin/env node
// A fake `claude` for tests: answers the commands the Claude provider and the hub's session source
// run, from a script (fake-cli-lib.mjs). It never talks to a model or the network.
import { envReport, lineFor, liveProcesses, log, markLive, nextMode, out, readLines, runSessionHook, script } from './fake-cli-lib.mjs';

const CLI = 'claude';
const argv = process.argv.slice(2);
const s = script(CLI);
const has = (flag) => argv.includes(flag);
const valueOf = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);

if (has('--version') && !has('-p')) {
  log(CLI, { event: 'version', env: envReport() });
  process.stdout.write(`${s.version} (Claude Code)\n`);
  process.exit(0);
}
if (argv[0] === 'auth' && argv[1] === 'status') {
  log(CLI, { event: 'auth-status', env: envReport() });
  // The real answer names the account; the provider must read only `loggedIn`.
  process.stdout.write(`${JSON.stringify(s.signedIn ? { loggedIn: true, authMethod: 'claude.ai', email: 'private.person@example.invalid', orgName: 'Private Org' } : { loggedIn: false, authMethod: 'none' })}\n`);
  process.exit(s.signedIn ? 0 : 1);
}
if (argv[0] === 'agents') {
  // The hub's session source asks this. With `agentsListLive`, the warm opponent processes are
  // listed as sessions, as a real CLI might: the hub must still not show them.
  const rows = s.agentsListLive ? liveProcesses(CLI).map((p) => ({ kind: 'interactive', pid: p.pid, cwd: p.cwd, status: 'busy', sessionId: `fake-${p.pid}`, name: 'opponent process', startedAt: p.startedAt })) : [];
  process.stdout.write(`${JSON.stringify(rows)}\n`);
  process.exit(0);
}
if (!has('-p') || valueOf('--input-format') !== 'stream-json' || valueOf('--output-format') !== 'stream-json') {
  log(CLI, { event: 'unknown', argv });
  process.stderr.write('fake claude: unsupported arguments\n');
  process.exit(2);
}

// A warm match process.
markLive(CLI);
const schema = valueOf('--json-schema');
log(CLI, { event: 'start', argv, env: envReport(), cwd: process.cwd() });
runSessionHook(CLI, `fake-${process.pid}`);
let moves = 0;
let totalTokens = 0;
let totalCost = 0;
/** What this move's turn uses: the conversation so far is read again, so a turn grows with every move. */
const turnTokens = () => s.tokens + s.tokensGrowth * (moves - 1);
const model = valueOf('--model') ?? 'haiku';
const result = (extra) => {
  // As Claude Code documents for a process that is fed several turns (streaming input mode):
  // `usage` covers this turn only, while `total_cost_usd` and `modelUsage` are running totals for
  // the process so far.
  const turn = turnTokens();
  totalTokens += turn;
  totalCost += s.costUsd;
  out({
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 12,
    num_turns: 1,
    session_id: `fake-${process.pid}`,
    total_cost_usd: totalCost,
    usage: { input_tokens: turn - 20, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    modelUsage: { [model]: { inputTokens: totalTokens - 20 * moves, outputTokens: 20 * moves, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: totalCost } },
    ...extra,
  });
};
readLines(
  (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg?.type !== 'user') return;
    const text = msg.message?.content?.[0]?.text ?? '';
    const ids = [...text.matchAll(/^- ([^:\s]+):/gm)].map((m) => m[1]);
    const mode = nextMode(CLI);
    moves++;
    log(CLI, { event: 'ask', mode, prompt: text, ids });
    if (moves === 1) out({ type: 'system', subtype: 'init', model: valueOf('--model'), tools: [], session_id: `fake-${process.pid}` });
    const answer = (choiceId) => {
      log(CLI, { event: 'answer', choiceId });
      const say = lineFor(CLI, text, moves);
      const decision = { choiceId, ...(say !== undefined ? { say } : {}) };
      // The step's own message: its usage is what the API said when the response began (the output count is a placeholder).
      out({ type: 'assistant', message: { id: `msg-${process.pid}-${moves}`, role: 'assistant', content: [{ type: 'text', text: JSON.stringify(decision) }], usage: { input_tokens: turnTokens() - 20, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } });
      result({ result: JSON.stringify(decision), ...(schema !== undefined ? { structured_output: decision } : {}) });
    };
    switch (mode) {
      case 'illegal':
        answer('not-a-legal-move');
        return;
      case 'garbage':
        log(CLI, { event: 'answer', garbage: true });
        result({ result: 'I would take the centre, it is the strongest square!' });
        return;
      case 'slow':
        setTimeout(() => answer(ids[0] ?? 'none'), script(CLI).slowMs);
        return;
      case 'crash':
        process.stderr.write('fake claude: internal error, giving up\n');
        process.exit(3);
        return;
      case 'signin':
        out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', total_cost_usd: totalCost, usage: {} });
        return;
      default:
        // Without the schema the fake is as sloppy as a real model without one: prose around the JSON.
        if (schema === undefined) result({ result: `Sure! {"choiceId":"${ids[0]}"} is my move.` });
        else answer(ids[0] ?? 'none');
    }
  },
  () => process.exit(0),
);
