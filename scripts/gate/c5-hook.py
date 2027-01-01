"""Gate criterion 5: the Codex hook writer (plugin-codex/bin/sudocade-report) timed under sh, dash and bash.

Each call is a fresh shell running the writer with a payload on stdin, as Codex runs it, into a
throwaway SUDOCADE_HOME (and HOME) that is deleted afterwards. Checks per (shell, event): median, p95
and max time, the stdout/exit pairs seen, the number of inbox files, their mode, and that the prompt,
the tool input and the answer never reach the file. Shells that are not installed are skipped.

    python3 scripts/gate/c5-hook.py [runs]        (default 200) -> $SUDOCADE_GATE_OUT/c5-hook.json

Python 3.9 standard library only. POSIX only (the Windows writer is plugin-codex/bin/sudocade-report.cmd).
"""
import json
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import time

GATE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(GATE))
HOOK = os.path.join(REPO, 'plugin-codex', 'bin', 'sudocade-report')
OUT = os.environ.get('SUDOCADE_GATE_OUT') or os.path.join(tempfile.gettempdir(), 'sudocade-gate')
PAYLOADS = {
    'prompt': {"session_id": "019a-thread-1", "cwd": "/work/infra", "prompt": "secret prompt text", "hook_event_name": "UserPromptSubmit"},
    'permission': {"session_id": "019a-thread-1", "cwd": "/work/infra", "tool_name": "Bash", "tool_input": {"command": "terraform apply"}, "hook_event_name": "PermissionRequest"},
    'stop': {"session_id": "019a-thread-1", "cwd": "/work/infra", "last_assistant_message": "secret answer", "hook_event_name": "Stop"},
}
N = int(sys.argv[1]) if len(sys.argv) > 1 else 200
SHELLS = [sh for sh in ['/bin/sh', '/bin/dash', '/bin/bash'] if os.path.exists(sh)]


def main() -> int:
    os.makedirs(OUT, exist_ok=True)
    out = {'runs': N, 'shells': SHELLS}
    base = tempfile.mkdtemp(prefix='sudocade-gate-hook-')
    try:
        for sh in SHELLS:
            for ev, payload in PAYLOADS.items():
                home = tempfile.mkdtemp(prefix='%s-%s-' % (os.path.basename(sh), ev), dir=base)
                d = os.path.join(home, 'd')
                os.mkdir(d, 0o700)
                env = {'PATH': '/usr/bin:/bin', 'HOME': home, 'SUDOCADE_HOME': d}
                data = json.dumps(payload).encode()
                times = []
                outputs = set()
                for _ in range(N):
                    t0 = time.perf_counter()
                    r = subprocess.run([sh, HOOK, 'codex', ev], input=data, env=env, capture_output=True, check=False)
                    times.append((time.perf_counter() - t0) * 1000)
                    outputs.add((r.returncode, r.stdout.decode(), r.stderr.decode()))
                inbox = os.path.join(d, 'inbox')
                files = sorted(os.listdir(inbox)) if os.path.isdir(inbox) else []
                sample = open(os.path.join(inbox, files[0])).read() if files else ''
                leaked = any(s in sample for s in ['secret', 'terraform'])
                times.sort()
                out['%s %s' % (sh, ev)] = {
                    'median_ms': round(statistics.median(times), 2), 'p95_ms': round(times[int(N * 0.95)], 2), 'max_ms': round(times[-1], 2),
                    'files': len(files), 'outputs': sorted(outputs), 'leaked': leaked,
                    'mode': oct(os.stat(os.path.join(inbox, files[0])).st_mode & 0o777) if files else None,
                }
                if ev == 'permission' and 'sample_permission' not in out:
                    out['sample_permission'] = sample
        # Baseline: an empty shell process.
        for sh in SHELLS:
            times = []
            for _ in range(N):
                t0 = time.perf_counter()
                subprocess.run([sh, '-c', 'true'], capture_output=True, check=False)
                times.append((time.perf_counter() - t0) * 1000)
            out['baseline %s -c true' % sh] = {'median_ms': round(statistics.median(times), 2)}
    finally:
        shutil.rmtree(base, ignore_errors=True)
    print(json.dumps(out, indent=1))
    path = os.path.join(OUT, 'c5-hook.json')
    with open(path, 'w') as f:
        json.dump(out, f, indent=1)
    print('wrote', path, file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
