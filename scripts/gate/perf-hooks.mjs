// Gate loader hook (perf-preload.mjs): appends a timing wrapper to the bundled chunk of the build under
// test that defines CellPresenter. Each present() call is kept as
// [startMs, durationMs, bytes, skipped, cellsChanged, fullRepaint, frameCap, deferredRows] and written
// as JSON to $GATE_PERF_OUT on exit and on SIGUSR2 (c7-budget.mts sends it between phases). frameCap is
// the byte cap in force for that frame (Presenter.setFrameCap; 0: none), deferredRows the rows the
// frame left for the next one to stay within it. The presenter's own follow-up frames (the held rows,
// sent on the fence reply) go through present() too, so they are rows like any other.
let distUrl = '';

export function initialize(data) {
  distUrl = String(data?.distUrl ?? '');
  if (distUrl !== '' && !distUrl.endsWith('/')) distUrl += '/';
}

export async function load(url, context, nextLoad) {
  const r = await nextLoad(url, context);
  if (distUrl === '' || !url.startsWith(distUrl) || r.format !== 'module') return r;
  const src = typeof r.source === 'string' ? r.source : Buffer.from(r.source).toString('utf8');
  if (!src.includes('var CellPresenter = class {')) return r;
  const add = `
;{
  const __fs = await import('node:fs');
  const __out = process.env.GATE_PERF_OUT;
  const __rows = [];
  const __orig = CellPresenter.prototype.present;
  CellPresenter.prototype.present = function (...a) {
    const t = performance.now();
    const s = __orig.apply(this, a);
    const ms = performance.now() - t;
    if (__rows.length < 200000) __rows.push([Math.round(t), +ms.toFixed(4), s.bytes, s.skipped ? 1 : 0, s.cellsChanged, s.fullRepaint ? 1 : 0, this.__gateCap ?? 0, s.deferredRows ?? 0]);
    return s;
  };
  const __setCap = CellPresenter.prototype.setFrameCap;
  CellPresenter.prototype.setFrameCap = function (bytes) {
    this.__gateCap = bytes !== undefined && bytes > 0 ? bytes : 0;
    return __setCap.call(this, bytes);
  };
  const __flush = () => { try { if (__out) __fs.writeFileSync(__out, JSON.stringify(__rows)); } catch {} };
  process.on('exit', __flush);
  process.on('SIGUSR2', __flush);
}
`;
  return { ...r, source: src + add };
}
