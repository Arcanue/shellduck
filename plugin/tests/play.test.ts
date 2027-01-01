// Kit tests: the built mod (hooks/register.js) inside Claude Code's own test kit, run by
// `claude plugin test plugin` (`npm run test:plugin`; vitest skips plugin/tests). Every engine call
// the mod makes is answered here; nothing touches the real machine. A kit test imports only
// 'claude-code/testing' and relative files: no Node.
import { expect, test } from 'claude-code/testing'

const RUN = (args: string) =>
  ({ command: 'play', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } }) as const

const START = { cwd: '/work', surface: 'terminal', isInteractive: true } as const

type Seen = { registered: unknown[]; toasts: string[]; runs: { argv: readonly string[]; env?: Record<string, string> }[]; envSet: [string, unknown][] }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function answer(on: any, env: Record<string, string> = {}): Seen {
  const seen: Seen = { registered: [], toasts: [], runs: [], envSet: [] }
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.run', () => ({ text: 'not answered by the mod' }))
  on('env.get', (_: unknown, e: { name: string }) => ({ value: { HOME: '/nonexistent-sudocade-test-home', TERM_PROGRAM: 'ghostty', ...env }[e.name] }))
  on('env.set', (_: unknown, e: { name: string; value: unknown }) => {
    seen.envSet.push([e.name, e.value])
    return { value: {} }
  })
  on('session.info', () => ({ value: { transcriptPath: '', platform: 'macos', isHosted: false } }))
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: 'sess-123', CLAUDE_PID: '4242', CLAUDE_PLUGIN_DATA: '/nonexistent-sudocade-test-data' } }))
  on('command.register', (_: unknown, e: { name: string }) => {
    seen.registered.push(e)
    return { value: { command: e.name } }
  })
  on('clock.every', () => ({ value: {} }))
  on('clock.after', () => ({ value: {} }))
  on('fs.exists', () => ({ value: false }))
  on('ui.toast', (_: unknown, e: { text?: string }) => {
    if (e.text !== undefined) seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('process.run', (_: unknown, e: { argv: readonly string[]; init?: { env?: Record<string, string> } }) => {
    seen.runs.push({ argv: e.argv, env: e.init?.env })
    return { value: { exitCode: 0, stdout: '{"ok":true,"pid":1}\n', stderr: '' } }
  })
  return seen
}

test('/play registers with its /sudocade alias and starts `sudocade open` detached, adding nothing to the transcript', async ($, on) => {
  const seen = answer(on)
  await $.session.start(START)
  expect(seen.registered).toEqual([expect.objectContaining({ name: 'play', aliases: ['sudocade'], immediate: true, isTerminalOnly: true })])
  expect(seen.envSet).toEqual([['SUDOCADE_CLAUDE_MOD', '4242']])

  const out = await $.command.run(RUN('snake'))
  expect(out.text ?? '').toBe('')
  expect(seen.runs).toHaveLength(1)
  const argv = seen.runs[0]!.argv
  expect(argv[0]).toBe('node')
  expect(argv[1]).toMatch(/[\\/]libexec[\\/]detach\.mjs$/)
  expect(argv.slice(argv.indexOf('open'))).toEqual(['open', '--from', 'claude', '--session', 'sess-123', '--game', 'snake', '--json'])
})

test('a bad game id starts nothing and says why', async ($, on) => {
  const seen = answer(on)
  await $.session.start(START)
  const out = await $.command.run(RUN('../etc'))
  expect(out.text ?? '').toBe('')
  expect(seen.runs).toHaveLength(0)
  expect(seen.toasts).toEqual([expect.stringContaining('../etc')])
})

test('a Sudocade-internal session registers nothing and leaves /play alone', async ($, on) => {
  const seen = answer(on, { SUDOCADE_INTERNAL: '1' })
  await $.session.start(START)
  expect(seen.registered).toEqual([])
  expect(seen.envSet).toEqual([])
  const out = await $.command.run(RUN(''))
  expect(out.text).toBe('not answered by the mod')
  expect(seen.runs).toHaveLength(0)
})

test('SUDOCADE_COMMAND chooses the sudocade that /play runs', async ($, on) => {
  const seen = answer(on, { SUDOCADE_COMMAND: "node '/opt/my sudocade/main.js'" })
  await $.session.start(START)
  await $.command.run(RUN(''))
  const argv = seen.runs[0]!.argv
  expect(argv.slice(3, argv.indexOf('open'))).toEqual(['node', '/opt/my sudocade/main.js'])
})
