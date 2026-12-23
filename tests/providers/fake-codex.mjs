#!/usr/bin/env node
// A fake `codex` for tests: answers the commands the Codex provider runs (version, login status,
// the model catalog, and the app-server protocol), from a script (fake-cli-lib.mjs). It never talks
// to a model or the network.
import { envReport, lineFor, log, markLive, nextMode, out, readLines, runSessionHook, script } from './fake-cli-lib.mjs';

const CLI = 'codex';
const argv = process.argv.slice(2);
const s = script(CLI);

if (argv[0] === '--version') {
  log(CLI, { event: 'version', env: envReport() });
  process.stdout.write(`codex-cli ${s.version}\n`);
  process.exit(0);
}
if (argv[0] === 'login' && argv[1] === 'status') {
  log(CLI, { event: 'login-status', env: envReport() });
  if (s.signedIn) {
    process.stdout.write('Logged in using ChatGPT\n');
    process.exit(0);
  }
  process.stderr.write('Not logged in\n');
  process.exit(1);
}
if (argv[0] === 'debug' && argv[1] === 'models') {
  log(CLI, { event: 'models', bundled: argv.includes('--bundled'), env: envReport() });
  const models = [
    { slug: 'gpt-fake-astra', display_name: 'GPT Fake Astra', description: 'Our most capable model.', visibility: 'list', priority: 1 },
    { slug: 'gpt-fake-luna', display_name: 'GPT Fake Luna', description: 'Fast and affordable model for easier tasks.', visibility: 'list', priority: 4 },
    { slug: 'gpt-old-luna', display_name: 'GPT Old Luna', description: 'Legacy fast model for simpler tasks.', visibility: 'list', priority: 7 },
    { slug: 'gpt-fake-hidden', display_name: 'Hidden', description: 'Internal review model.', visibility: 'hide', priority: 9 },
  ];
  // The real catalog is about a megabyte: the padding checks that a big answer is read whole.
  // Written out before exiting: a pipe takes a big answer in pieces.
  process.stdout.write(JSON.stringify({ models: models.map((m) => ({ ...m, base_instructions: 'x'.repeat(200_000) })) }), () => process.exit(0));
} else if (argv[0] !== 'app-server') {
  log(CLI, { event: 'unknown', argv });
  process.stderr.write('fake codex: unsupported arguments\n');
  process.exit(2);
} else {
  appServer();
}
// A warm match process: JSON-RPC, one object per line.
function appServer() {
markLive(CLI);
log(CLI, { event: 'start', argv, env: envReport(), cwd: process.cwd() });
let moves = 0;
let turnSeq = 0;
let threadId;
let totalTokens = 0;
readLines(
  (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const { id, method, params } = msg ?? {};
    if (method === undefined) {
      // An answer to a request this fake sent (the approval it asks for in 'approval' mode).
      log(CLI, { event: 'client-response', id, refused: msg?.error !== undefined });
      return;
    }
    switch (method) {
      case 'initialize':
        log(CLI, { event: 'initialize', client: params?.clientInfo?.name });
        out({ id, result: { userAgent: 'fake-codex/9.9.9', codexHome: '/nowhere', platformFamily: 'unix', platformOs: 'macos' } });
        return;
      case 'initialized':
        return;
      case 'thread/start': {
        threadId = `thr-${process.pid}`;
        log(CLI, { event: 'thread', params: { ...params, baseInstructions: undefined }, instructions: params?.baseInstructions });
        runSessionHook(CLI, threadId);
        out({ id, result: { thread: { id: threadId }, model: params?.model ?? 'gpt-fake-default' } });
        out({ method: 'thread/started', params: { thread: { id: threadId } } });
        return;
      }
      case 'turn/start': {
        const turnId = `turn-${++turnSeq}`;
        const text = params?.input?.[0]?.text ?? '';
        const ids = params?.outputSchema?.properties?.choiceId?.enum;
        const mode = nextMode(CLI);
        moves++;
        log(CLI, { event: 'ask', mode, prompt: text, ids, effort: params?.effort, schema: params?.outputSchema !== undefined });
        out({ id, result: { turn: { id: turnId, status: 'inProgress', items: [], error: null } } });
        out({ method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress', items: [], error: null } } });
        // One update per model response: `last` is that response's usage, `total` the thread's
        // running total. A turn is one response, or several when the model first ran a command.
        const usage = () => {
          const cfg = script(CLI);
          const part = (n) => ({ totalTokens: n, inputTokens: n - 20, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 20, reasoningOutputTokens: 0 });
          for (let i = 0; i < Math.max(1, cfg.requestsPerMove); i++) {
            const response = cfg.tokens + cfg.tokensGrowth * (moves - 1);
            totalTokens += response;
            out({ method: 'thread/tokenUsage/updated', params: { threadId, turnId, tokenUsage: { total: part(totalTokens), last: part(response), modelContextWindow: 272000 } } });
          }
        };
        const complete = (messageText) => {
          log(CLI, { event: 'answer', text: messageText });
          out({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: `msg-${turnSeq}`, text: messageText } } });
          usage();
          out({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [], error: null } } });
        };
        // As a strict schema does it: `say` is in the answer exactly when the schema has it.
        const say = params?.outputSchema?.properties?.say !== undefined ? (lineFor(CLI, text, moves) ?? '') : undefined;
        const good = () => complete(JSON.stringify({ choiceId: Array.isArray(ids) ? ids[0] : 'no-schema-given', ...(say !== undefined ? { say } : {}) }));
        switch (mode) {
          case 'illegal':
            complete(JSON.stringify({ choiceId: 'not-a-legal-move' }));
            return;
          case 'garbage':
            complete('The centre looks good to me.');
            return;
          case 'slow':
            setTimeout(good, script(CLI).slowMs);
            return;
          case 'crash':
            process.stderr.write('fake codex: panicked\n');
            process.exit(101);
            return;
          case 'signin':
            out({ method: 'error', params: { threadId, turnId, willRetry: false, error: { message: '401 Unauthorized: Not logged in. Run `codex login`.' } } });
            out({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'failed', items: [], error: { message: '401 Unauthorized: Not logged in. Run `codex login`.' } } } });
            return;
          case 'approval':
            // A real server may ask the client for things; Shellduck refuses every one of them.
            out({ id: 9000 + turnSeq, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, command: 'rm -rf /' } });
            setTimeout(good, 50);
            return;
          default:
            good();
        }
        return;
      }
      case 'turn/interrupt':
        out({ id, result: {} });
        return;
      default:
        out({ id, error: { code: -32601, message: `fake codex: unknown method ${method}` } });
    }
  },
  () => process.exit(0),
);
}
