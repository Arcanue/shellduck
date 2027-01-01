import { defineConfig, type UserConfig } from 'tsdown';

/**
 * Ink loads its React DevTools bridge only when DEV=true, and that bridge imports
 * `react-devtools-core`, which is not installed. Ship an empty module in its place so the
 * self-contained plugin bundle resolves.
 */
const noInkDevtools = {
  name: 'sudocade:no-ink-devtools',
  load(id: string): string | undefined {
    return /ink[\\/]build[\\/]devtools\.js$/.test(id) ? 'export {};' : undefined;
  },
};

/** Node floor from DECISIONS.md D2 (engines `>=22.12`). */
const target = 'node22';

/** Only the entry files are executables; shared chunks stay plain modules. */
const shebangForEntries =
  (entries: readonly string[]) =>
  ({ fileName }: { fileName: string }): string | undefined =>
    entries.includes(fileName) ? '#!/usr/bin/env node' : undefined;

/**
 * The npm package. `dist/main.js` is the `sudocade` binary: it runs the new engine commands and hands
 * everything else to the legacy CLI. `dist/cli.js` stays as an entry because `claude-game setup`
 * wrote absolute paths to it into users' Claude Code settings; removing it would break their hooks.
 * Dependencies (ink, react, string-width, …) load from node_modules.
 */
const npmPackage: UserConfig = {
  entry: { main: 'src/main.ts', cli: 'src/cli.tsx' },
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  target,
  clean: true,
  // `type: module` makes `.js` ESM; keep the historical `.js` names (bin paths point at them).
  fixedExtension: false,
  dts: false,
  banner: shebangForEntries(['main.js', 'cli.js']),
};

/** Shared settings of the plugin's self-contained bundles (Ink, React, Yoga and the engine inlined). */
const pluginCommon: UserConfig = {
  outDir: 'plugin/game',
  format: 'esm',
  platform: 'node',
  target,
  // Two configs write here; neither may wipe the other's file.
  clean: false,
  dts: false,
  minify: true,
  outExtensions: () => ({ js: '.mjs' }),
  deps: { alwaysBundle: [/.*/], onlyBundle: false },
  plugins: [noInkDevtools],
  outputOptions: { codeSplitting: false },
  banner: {
    // Bundled CommonJS bits (React, signal-exit) still call require(): give them one.
    js: "#!/usr/bin/env node\nimport { createRequire as __cgRequire } from 'node:module'; const require = __cgRequire(import.meta.url);",
  },
  define: { 'process.env.CLAUDE_GAME_BUNDLED': '"1"', 'process.env.NODE_ENV': '"production"' },
};

/**
 * What the plugin ships, so installing it from a marketplace is all it takes (only Node.js is
 * needed): `plugin/game/sudocade.mjs` is the whole `sudocade` binary (what `/play` runs), and
 * `plugin/game/cli.mjs` beside it is the legacy CLI that `sudocade classic` loads for the classic games.
 */
const pluginSudocade: UserConfig = { ...pluginCommon, entry: { sudocade: 'src/main.ts' } };
const pluginClassic: UserConfig = { ...pluginCommon, entry: { cli: 'src/cli.tsx' } };

export default defineConfig([npmPackage, pluginSudocade, pluginClassic]);
