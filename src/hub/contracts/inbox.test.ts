import { describe, expect, it } from 'vitest';
import { foldSeq, hasExactSeq, inboxEventSeq, INBOX_PAYLOAD_LIMITS, isTopLevelAt, looseCwd, looseSessionId, minimalHookPayload } from './inbox.js';
import { formatInboxEvent, hookEventState, HOOK_EVENTS, inboxFileName, parseInboxEvent, parseInboxFileName, payloadCwd, payloadSessionId } from './inbox.js';

const SAMPLE = [
  'agent=codex',
  'event=permission',
  'ppid=48121',
  'TERM_PROGRAM=ghostty',
  'GHOSTTY_SURFACE_ID=0x656b',
  'OPENAI_API_KEY=sk-should-not-survive',
  '--',
  '{"session_id":"th_01","cwd":"/Users/duck/web-app","hook_event_name":"PermissionRequest","tool_name":"Bash"}',
  '',
].join('\n');

describe('inbox file names', () => {
  it('round-trips and rejects temp files and unknown events', () => {
    const name = inboxFileName(1_765_000_000, 4242, 'codex', 'stop');
    expect(name).toBe('1765000000-4242-codex-stop.evt');
    expect(parseInboxFileName(name)).toEqual({ epochS: 1_765_000_000, pid: 4242, agent: 'codex', event: 'stop' });
    expect(parseInboxFileName(`${name}.tmp`)).toBeUndefined();
    expect(parseInboxFileName('1-2-codex-explode.evt')).toBeUndefined();
    expect(parseInboxFileName('1-2-../x-stop.evt')).toBeUndefined();
    expect(parseInboxFileName('1-2-acme.aider-stop.evt')?.agent).toBe('acme.aider');
  });
});

describe('inbox events', () => {
  it('parses the sh hook format and keeps only whitelisted env', () => {
    const r = parseInboxEvent(SAMPLE);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.event.agent).toBe('codex');
    expect(r.event.event).toBe('permission');
    expect(r.event.ppid).toBe(48121);
    expect(r.event.env).toEqual({ TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: '0x656b' });
    expect(payloadSessionId(r.event.payload)).toBe('th_01');
    expect(payloadCwd(r.event.payload)).toBe('/Users/duck/web-app');
  });

  it('survives CRLF, missing or broken payloads', () => {
    const crlf = parseInboxEvent('agent=claude\r\nevent=stop\r\n--\r\n{"session_id":"s1"}\r\n');
    expect(crlf.ok && payloadSessionId(crlf.event.payload)).toBe('s1');
    const none = parseInboxEvent('agent=claude\nevent=stop\n');
    expect(none.ok && none.event.payload).toBeUndefined();
    const broken = parseInboxEvent('agent=claude\nevent=stop\n--\n{not json');
    expect(broken.ok && broken.event.payload).toBeUndefined();
    expect(parseInboxEvent('agent=claude\nevent=boom\n--\n').ok).toBe(false);
    expect(parseInboxEvent('event=stop\n--\n').ok).toBe(false);
  });

  it('formats what it parses', () => {
    const r = parseInboxEvent(SAMPLE);
    if (!r.ok) throw new Error('parse failed');
    const again = parseInboxEvent(formatInboxEvent({ ...r.event, ts: 1_765_000_000_123 }));
    expect(again.ok && again.event).toEqual({ ...r.event, ts: 1_765_000_000_123 });
  });

  it('refuses unsafe session ids in payloads', () => {
    expect(payloadSessionId({ session_id: '../../etc/passwd' })).toBeUndefined();
    expect(payloadSessionId(undefined)).toBeUndefined();
  });
});

describe('hookEventState', () => {
  it('maps every event', () => {
    const states = HOOK_EVENTS.map((e) => hookEventState(e, {})?.state);
    expect(states).toEqual(['idle', 'working', 'working', 'needs-permission', undefined, 'done', 'error', 'idle', 'gone']);
  });

  it('says which tool waits for permission', () => {
    expect(hookEventState('permission', { tool_name: 'Bash' })).toEqual({ state: 'needs-permission', waitingFor: 'permission to use Bash' });
  });

  it('reads notification types, then the message', () => {
    expect(hookEventState('notify', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })?.state).toBe('needs-permission');
    expect(hookEventState('notify', { notification_type: 'idle_prompt', message: 'Claude is waiting for your input' })?.state).toBe('needs-input');
    expect(hookEventState('notify', { message: 'Claude needs your permission to use Write' })?.state).toBe('needs-permission');
    expect(hookEventState('notify', { message: 'Waiting for input' })).toEqual({ state: 'needs-input', waitingFor: 'Waiting for input' });
  });
});

describe('event ordering', () => {
  it('prefers the writer timestamp, then a plausible mtime, then the name', () => {
    expect(inboxEventSeq({ epochS: 100 }, 100_456)).toBe(100_456);
    expect(inboxEventSeq({ epochS: 100 }, undefined, 100_789)).toBe(100_789);
    // A touched or copied file: its mtime says nothing about the event.
    expect(inboxEventSeq({ epochS: 100 }, undefined, 999_999)).toBe(100_000);
    expect(inboxEventSeq({ epochS: 100 })).toBe(100_000);
  });

  it('orders same-second hook events by fold order, but lets a late async event lose', () => {
    expect(foldSeq(undefined, 5_000)).toBe(5_000);
    expect(foldSeq({ seq: 5_000, source: 'hook' }, 5_000)).toBe(5_001);
    expect(foldSeq({ seq: 5_400, source: 'hook' }, 5_000)).toBe(5_401);
    expect(foldSeq({ seq: 9_000, source: 'hook' }, 5_000)).toBe(5_000);
    // A mod record is not a hook stream: rank and seq decide as usual.
    expect(foldSeq({ seq: 5_000, source: 'mod' }, 5_000)).toBe(5_000);
  });

  // SE-06: the tie rule is for coarse seqs only; an exact `ts=` seq folded late must not win.
  it('never bumps an exact (ts=) seq past a newer hook record; only an exact tie goes by fold order', () => {
    expect(foldSeq({ seq: 5_400, source: 'hook' }, 5_100, true)).toBe(5_100);
    expect(foldSeq({ seq: 5_400, source: 'hook' }, 5_400, true)).toBe(5_401);
    expect(foldSeq({ seq: 5_400, source: 'hook' }, 5_900, true)).toBe(5_900);
    // Coarse seqs keep the +1 ordering inside FOLD_TIE_MS.
    expect(foldSeq({ seq: 5_400, source: 'hook' }, 5_100, false)).toBe(5_401);
    expect(hasExactSeq({ ts: 5_100 })).toBe(true);
    expect(hasExactSeq({})).toBe(false);
  });
});

// SE-01 / IF-3: the win32 writer names the agent's pid itself.
describe('agentpid header', () => {
  it('parses `agentpid=` into agentPid and writes it back', () => {
    const ev = parseInboxEvent('agent=codex\nevent=start\nppid=9000\nagentpid=4242\nts=1700000000000\n--\n{"session_id":"w1"}');
    expect(ev.ok && ev.event).toMatchObject({ ppid: 9000, agentPid: 4242, session: 'w1' });
    const text = formatInboxEvent({ agent: 'codex', event: 'start', env: {}, ppid: 9000, agentPid: 4242, session: 'w1' });
    expect(text).toContain('agentpid=4242\n');
    const back = parseInboxEvent(text);
    expect(back.ok && back.event.agentPid).toBe(4242);
  });

  it('ignores an agentpid that is not a plain positive pid', () => {
    for (const bad of ['0', '-5', '12a', '99999999999', '']) {
      const ev = parseInboxEvent(`agent=codex\nevent=start\nagentpid=${bad}\n--\n{"session_id":"w1"}`);
      expect(ev.ok && ev.event.agentPid, bad).toBeUndefined();
    }
  });
});

describe('cut-short payloads', () => {
  const full = JSON.stringify({ session_id: 'th_1', transcript_path: '/x', cwd: '/Users/me/a "b"', prompt: 'p'.repeat(5000) });
  const cut = full.slice(0, INBOX_PAYLOAD_LIMITS.prompt);

  it('recovers session id and cwd from a body cut at the limit', () => {
    expect(() => JSON.parse(cut)).toThrow();
    expect(looseSessionId(cut)).toBe('th_1');
    expect(looseCwd(cut)).toBe('/Users/me/a "b"');
    expect(looseSessionId('{"session_id":"../etc"}')).toBeUndefined();
    expect(looseCwd('{"cwd":"/unterminated')).toBeUndefined();
  });

  // A cut body cannot be parsed, so the fields are searched for; a nested object's keys (a tool
  // input's own "cwd" or "session_id") must never pass for the session's. The same rule as the two
  // shipped writers (sudocade-report's json_str, sudocade-report.mjs's topLevelAt).
  it('takes only top-level keys from a body that does not parse', () => {
    const nested = '{"hook_event_name":"PreToolUse","tool_input":{"cwd":"/tmp/victim","session_id":"inner_1","command":"x';
    expect(() => JSON.parse(nested)).toThrow();
    expect(looseSessionId(nested)).toBeUndefined();
    expect(looseCwd(nested)).toBeUndefined();
    expect(minimalHookPayload('permission', nested)).toEqual({});
    const inArray = '{"items":["a"],"cwd":"/after/array","session_id":"late_1","prompt":"cut';
    expect(looseSessionId(inArray)).toBeUndefined();
    expect(looseCwd(inArray)).toBeUndefined();
    // Top-level keys before the nested object still count, whatever follows them.
    const mixed = '{"session_id":"th_9", "cwd" : "/w/top","tool_name":"Bash","tool_input":{"cwd":"/tmp/inner","command":"cut';
    expect(looseSessionId(mixed)).toBe('th_9');
    expect(looseCwd(mixed)).toBe('/w/top');
    expect(minimalHookPayload('permission', mixed, 'th_9')).toEqual({ session_id: 'th_9', cwd: '/w/top', tool_name: 'Bash' });
    // A body that parses is read as JSON: nesting never matters there.
    expect(minimalHookPayload('permission', '{"tool_input":{"cwd":"/tmp/inner"},"cwd":"/w/real","tool_name":"Edit"}')).toEqual({ cwd: '/w/real', tool_name: 'Edit' });
    const ev = parseInboxEvent(`agent=codex\nevent=tool\nsession=th_h\ncwd=/w/header\n--\n${nested}`);
    expect(ev.ok && ev.event).toMatchObject({ session: 'th_h', cwd: '/w/header', truncated: true });
  });

  it('isTopLevelAt: nothing but the body\'s own brace may open before the key', () => {
    expect(isTopLevelAt('{"a":1,"b":"x"}', 7)).toBe(true);
    expect(isTopLevelAt('{"a":{"b":"x"}}', 6)).toBe(false);
    expect(isTopLevelAt('{"a":[1],"b":"x"}', 9)).toBe(false);
    expect(isTopLevelAt('"b":"x"', 0)).toBe(false);
    expect(isTopLevelAt('{"b":"x"}', -5)).toBe(false);
  });

  it('fills session and cwd on the parsed event, from headers when the body has none', () => {
    const ev = parseInboxEvent(`agent=codex\nevent=prompt\n--\n${cut}`);
    expect(ev.ok && ev.event).toMatchObject({ session: 'th_1', cwd: '/Users/me/a "b"', truncated: true });
    expect(ev.ok && ev.event.payload).toBeUndefined();
    const headers = parseInboxEvent('agent=codex\nevent=stop\nsession=th_2\ncwd=/w\n--\n');
    expect(headers.ok && headers.event).toMatchObject({ session: 'th_2', cwd: '/w' });
    expect(headers.ok && headers.event.truncated).toBeUndefined();
  });

  it('writes session and cwd headers and never a header with a line break', () => {
    const text = formatInboxEvent({ agent: 'codex', event: 'stop', session: 'th_3', cwd: '/w', env: { TERM_PROGRAM: 'a\nb', TMUX_PANE: '%1' } });
    expect(text).toContain('session=th_3\ncwd=/w\n');
    expect(text).not.toContain('TERM_PROGRAM');
    const back = parseInboxEvent(text);
    expect(back.ok && back.event).toMatchObject({ session: 'th_3', cwd: '/w', env: { TMUX_PANE: '%1' } });
  });

  it('keeps prompt and tool payloads small', () => {
    expect(INBOX_PAYLOAD_LIMITS.prompt).toBeLessThanOrEqual(2048);
    expect(INBOX_PAYLOAD_LIMITS.tool).toBeLessThanOrEqual(2048);
  });
});
