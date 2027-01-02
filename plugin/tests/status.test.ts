// Kit tests: the built mod (hooks/register.js) inside Claude Code's own test kit, run by
// `claude plugin test plugin` (`npm run test:plugin`). Every engine call the mod makes is answered
// by a hook here, standing for the engine; the file system is a map in memory, so nothing touches
// the real machine. A kit test imports only 'claude-code/testing' and relative files: no Node.
import { describe, expect, mock, test } from 'claude-code/testing'

const HOME = '/sudocade-kit-home'
const SESSIONS = `${HOME}/sessions`
const START = { cwd: '/work', surface: 'terminal', isInteractive: true } as const
const RUN = (command: string, args = '') =>
  ({ command, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } }) as const
const NOW = 1_800_000_000_000

type Record_ = { agent: string; id: string; state: string; waitingFor?: string; seq: number; source: string; agentPid?: number; env: Record<string, string> }

/** What the engine beneath the mod saw. */
type World = {
  readonly files: Map<string, string>
  readonly dirs: Set<string>
  readonly writes: { path: string; text: string }[]
  readonly renames: { from: string; to: string }[]
  readonly notifies: { text: string; title?: string }[]
  readonly toasts: string[]
  readonly runs: (readonly string[])[]
  readonly envSet: [string, unknown][]
  readonly hookEnv: Record<string, string>
  /** The record a session's file holds now. */
  record(id: string): Record_ | undefined
}

type Options = { env?: Record<string, string>; hosted?: boolean; home?: boolean; runExit?: number }

/** A path as the maps here hold it: on Windows the engine hands `/x/y` on as `C:\\x\\y`. */
const at = (path: string): string => path.replace(/^[A-Za-z]:(?=[\\/])/, '').replaceAll('\\', '/')

/** Answers every call the mod makes, from memory. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function world(on: any, options: Options = {}): World {
  const files = new Map<string, string>()
  const dirs = new Set<string>(options.home === false ? [] : [HOME, SESSIONS, `${HOME}/run`, `${HOME}/run/raise`])
  const w: World = {
    files,
    dirs,
    writes: [],
    renames: [],
    notifies: [],
    toasts: [],
    runs: [],
    envSet: [],
    hookEnv: { CLAUDE_CODE_SESSION_ID: 'sess-1', CLAUDE_PID: '4242', CLAUDE_PLUGIN_DATA: '/sudocade-kit-data' },
    record(id) {
      const text = files.get(`${SESSIONS}/claude-${id}.json`)
      return text === undefined ? undefined : (JSON.parse(text) as Record_)
    },
  }
  mock.env(on, { SUDOCADE_HOME: HOME, HOME: '/sudocade-kit-user', TERM_PROGRAM: 'ghostty', ...options.env })
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.state', (_: unknown, e: { status: string }) => ({ status: e.status }))
  on('turn.complete', (_: unknown, e: { answer: string }) => ({ text: e.answer }))
  on('session.end', (_: unknown, e: { sessionId: string }) => ({ sessionId: e.sessionId }))
  on('tool.call', () => ({ result: {} }))
  on('command.run', () => ({ text: 'not answered by the mod' }))
  on('command.register', (_: unknown, e: { name: string }) => ({ value: { command: e.name } }))
  on('env.set', (_: unknown, e: { name: string; value: unknown }) => {
    w.envSet.push([e.name, e.value])
    return { value: {} }
  })
  on('session.info', () => ({ value: { transcriptPath: '', platform: 'macos', isHosted: options.hosted === true } }))
  on('session.cwd', () => ({ value: '/work/project' }))
  on('session.id', () => ({ value: w.hookEnv.CLAUDE_CODE_SESSION_ID }))
  on('process.hookEnv', () => ({ value: { ...w.hookEnv } }))
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: dirs.has(at(e.path)) || files.has(at(e.path)) }))
  on('fs.read', (_: unknown, e: { path: string }) => {
    const text = files.get(at(e.path))
    if (text === undefined) throw new Error(`ENOENT: ${at(e.path)}`)
    return { value: text }
  })
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    const parent = at(e.path).slice(0, at(e.path).lastIndexOf('/'))
    if (!dirs.has(parent)) throw new Error(`the mod wrote into a missing folder: ${at(e.path)}`)
    w.writes.push({ path: at(e.path), text: e.text })
    files.set(at(e.path), e.text)
    return { value: undefined }
  })
  on('fs.rename', (_: unknown, e: { from: string; to: string }) => {
    const text = files.get(at(e.from))
    if (text === undefined) throw new Error(`ENOENT: ${at(e.from)}`)
    files.delete(at(e.from))
    files.set(at(e.to), text)
    w.renames.push({ from: at(e.from), to: at(e.to) })
    return { value: undefined }
  })
  on('fs.remove', (_: unknown, e: { path: string }) => {
    files.delete(at(e.path))
    return { value: undefined }
  })
  on('ui.notify', (_: unknown, e: { text: string; title?: string }) => {
    w.notifies.push({ text: e.text, ...(e.title !== undefined ? { title: e.title } : {}) })
    return { value: { isSent: true } }
  })
  on('ui.toast', (_: unknown, e: { text?: string }) => {
    if (e.text !== undefined) w.toasts.push(e.text)
    return { value: undefined }
  })
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => {
    w.runs.push(e.argv)
    return { value: { exitCode: options.runExit ?? 0, stdout: '', stderr: '' } }
  })
  return w
}

describe('session status', () => {
  test('writes the record atomically: a temp file in sessions/, then a rename onto claude-<id>.json', async ($, on) => {
    mock.clock(on, { now: NOW })
    const w = world(on)
    await $.session.start(START)
    expect(w.envSet).toEqual([['SUDOCADE_CLAUDE_MOD', '4242']])
    expect(w.record('sess-1')).toMatchObject({ agent: 'claude', id: 'sess-1', state: 'idle', source: 'mod', agentPid: 4242, env: { TERM_PROGRAM: 'ghostty' } })
    expect(w.writes.length).toBeGreaterThan(0)
    for (const { path } of w.writes) expect(path).toMatch(/^\/sudocade-kit-home\/sessions\/\.claude-sess-1\.json\.4242\.[a-z0-9]+\.tmp$/)
    expect(w.renames.at(-1)?.to).toBe(`${SESSIONS}/claude-sess-1.json`)
    // No temp file is left behind.
    expect([...w.files.keys()].filter((p) => p.endsWith('.tmp'))).toEqual([])
  })

  test('follows a turn: working, needs-permission for the tool asking, working, done', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const w = world(on)
    await $.session.start(START)
    await $.session.state({ status: 'busy' })
    await clock.settle()
    expect(w.record('sess-1')?.state).toBe('working')
    await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' } as never)
    await clock.settle()
    expect(w.record('sess-1')).toMatchObject({ state: 'needs-permission', waitingFor: 'permission to use Bash' })
    await $.session.state({ status: 'busy' })
    await clock.settle()
    expect(w.record('sess-1')?.state).toBe('working')
    await $.turn.complete({ reason: 'answer', answer: 'done', durationMs: 5, isAborted: false, turnId: 't1' } as never)
    await clock.settle()
    const done = w.record('sess-1')!
    expect(done.state).toBe('done')
    expect(done.waitingFor).toBeUndefined()
    // seq only goes up.
    const seqs = w.writes.map((x) => (JSON.parse(x.text) as Record_).seq)
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs)
  })

  test('a subagent turn changes nothing; a refusal or error shows as error', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const w = world(on)
    await $.session.start(START)
    await $.session.state({ status: 'busy' })
    await $.turn.complete({ reason: 'answer', answer: '', durationMs: 1, isAborted: false, turnId: 't1', agentId: 'sub-1' } as never)
    await clock.settle()
    expect(w.record('sess-1')?.state).toBe('working')
    await $.turn.complete({ reason: 'error', answer: '', durationMs: 1, isAborted: false, turnId: 't2' } as never)
    await clock.settle()
    expect(w.record('sess-1')?.state).toBe('error')
  })

  test('the end of the session marks it gone and stops every timer', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const w = world(on)
    await $.session.start(START)
    await $.session.state({ status: 'busy' })
    await $.session.end({ reason: 'prompt_input_exit', sessionId: 'sess-1', resume: { id: 'sess-1' } } as never)
    await clock.settle()
    expect(w.record('sess-1')?.state).toBe('gone')
    const count = w.writes.length
    await $.session.state({ status: 'busy' })
    await clock.advance(60_000)
    expect(w.writes.length).toBe(count)
  })

  test('/clear marks the old id gone and moves to the new one', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const w = world(on)
    await $.session.start(START)
    await $.session.end({ reason: 'clear', sessionId: 'sess-1', resume: { id: 'sess-1' } } as never)
    await clock.settle()
    expect(w.record('sess-1')?.state).toBe('gone')
    w.hookEnv.CLAUDE_CODE_SESSION_ID = 'sess-2'
    await clock.advance(500)
    expect(w.record('sess-2')?.state).toBe('idle')
    await $.session.state({ status: 'busy' })
    await clock.settle()
    expect(w.record('sess-2')?.state).toBe('working')
    expect(w.record('sess-1')?.state).toBe('gone')
  })

  test('unloading the plugin clears the hooks marker and writes no gone record: the session goes on', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const w = world(on)
    await $.session.start(START)
    await $.session.state({ status: 'busy' })
    await clock.settle()
    await $.session.end({ reason: 'unload', sessionId: 'sess-1', resume: { id: 'sess-1' } } as never)
    await clock.settle()
    expect(w.envSet).toEqual([
      ['SUDOCADE_CLAUDE_MOD', '4242'],
      ['SUDOCADE_CLAUDE_MOD', undefined],
    ])
    expect(w.record('sess-1')?.state).toBe('working')
  })

  test('writes nothing for a hosted session or a non-interactive one (claude -p), but still sets the marker', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const w = world(on, { hosted: true })
    await $.session.start(START)
    await $.session.state({ status: 'busy' })
    await clock.advance(20_000)
    expect(w.writes).toEqual([])
    expect(w.envSet).toEqual([['SUDOCADE_CLAUDE_MOD', '4242']])
    // /play answers there with a toast and starts nothing.
    expect((await $.command.run(RUN('play'))).text ?? '').toBe('')
    expect(w.runs).toEqual([])
    expect(w.toasts).toEqual([expect.stringContaining('hosted')])
  })

  test('a non-interactive session (claude -p) writes no record', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const w = world(on)
    await $.session.start({ ...START, isInteractive: false })
    await $.session.state({ status: 'busy' })
    await $.turn.complete({ reason: 'answer', answer: '', durationMs: 1, isAborted: false, turnId: 't1' } as never)
    await clock.advance(20_000)
    expect(w.writes).toEqual([])
  })
})

describe('the Sudocade home', () => {
  test('writes nothing into a missing home, and finds it within a second after the /play that creates it', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const w = world(on, { home: false })
    await $.session.start(START)
    await $.session.state({ status: 'busy' })
    await clock.settle()
    expect(w.writes).toEqual([])
    await $.command.run(RUN('play'))
    expect(w.runs).toHaveLength(1)
    // `sudocade open` makes the home a few seconds later; no session event follows.
    await clock.advance(3_000)
    expect(w.writes).toEqual([])
    for (const d of [HOME, SESSIONS, `${HOME}/run`, `${HOME}/run/raise`]) w.dirs.add(d)
    await clock.advance(1_000)
    expect(w.record('sess-1')?.state).toBe('working')
  })

  test('without /play a missing home is looked for again only every 15 s', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const w = world(on, { home: false })
    await $.session.start(START)
    for (const d of [HOME, SESSIONS]) w.dirs.add(d)
    await $.session.state({ status: 'busy' })
    await clock.settle()
    expect(w.writes).toEqual([])
    await clock.advance(15_000)
    await $.session.state({ status: 'waiting', waitingFor: 'input needed' } as never)
    await clock.settle()
    expect(w.record('sess-1')?.state).toBe('needs-input')
  })

  test('a /play that could not start sudocade does not watch for the home', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const w = world(on, { home: false, runExit: 127 })
    await $.session.start(START)
    await $.command.run(RUN('play'))
    expect(w.toasts).toEqual([expect.stringContaining('npm install -g sudocade')])
    for (const d of [HOME, SESSIONS]) w.dirs.add(d)
    await clock.advance(5_000)
    expect(w.writes).toEqual([])
  })
})

describe('raise requests', () => {
  test("shows the hub's raise request for this session as a notification, once, and deletes it", async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const w = world(on)
    await $.session.start(START)
    const path = `${HOME}/run/raise/claude-sess-1.json`
    w.files.set(path, JSON.stringify({ v: 1, agent: 'claude', id: 'sess-1', at: NOW, nonce: 'abc123', text: 'Back to api (Claude)' }))
    // Another session's request is not ours.
    w.files.set(`${HOME}/run/raise/claude-other.json`, JSON.stringify({ v: 1, agent: 'claude', id: 'other', at: NOW, nonce: 'abc124', text: 'x' }))
    await clock.advance(1_000)
    expect(w.notifies).toEqual([{ text: 'Back to api (Claude)', title: 'Sudocade' }])
    expect(w.files.has(path)).toBe(false)
    expect(w.files.has(`${HOME}/run/raise/claude-other.json`)).toBe(true)
    await clock.advance(3_000)
    expect(w.notifies).toHaveLength(1)
  })

  test('ignores a stale or malformed request (but still deletes it)', async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const w = world(on)
    await $.session.start(START)
    const path = `${HOME}/run/raise/claude-sess-1.json`
    w.files.set(path, JSON.stringify({ v: 1, agent: 'claude', id: 'sess-1', at: NOW - 3_600_000, nonce: 'abc123', text: 'old' }))
    await clock.advance(1_000)
    w.files.set(path, '{not json')
    await clock.advance(1_000)
    expect(w.notifies).toEqual([])
    expect(w.files.has(path)).toBe(false)
  })
})
