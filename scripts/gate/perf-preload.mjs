// Gate helper (c7-budget.mts): loaded with NODE_OPTIONS=--import, registers perf-hooks.mjs in the hub
// process so every CellPresenter.present() call is timed. Only the build under test is touched
// ($SUDOCADE_GATE_DIST, default <repo>/dist); nothing in the repo changes.
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import { isMainThread } from 'node:worker_threads';

if (isMainThread && process.env.SUDOCADE_GATE_DIST) {
  register('./perf-hooks.mjs', import.meta.url, { data: { distUrl: pathToFileURL(process.env.SUDOCADE_GATE_DIST).href } });
}
