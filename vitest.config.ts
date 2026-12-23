import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Starting a process or loading every game takes several times longer on Windows than elsewhere.
    ...(process.platform === 'win32' ? { testTimeout: 30_000 } : {}),
    // tests/plugin (the Claude mod's source, the hook writers, the manifests) runs here with the rest.
    // plugin/tests holds the mod's kit tests: they import 'claude-code/testing' and run only inside
    // Claude Code's own test kit, through `npm run test:plugin` (`claude plugin test plugin`).
    // .worktrees holds local git worktrees of this same repo (parallel work streams): each runs its
    // own tests from inside, so the main tree must not pick them up.
    exclude: [...configDefaults.exclude, 'plugin/tests/**', '.worktrees/**'],
    // CI runners are shared, and some are several times slower than others: a test that is only slow there
    // is not a broken one (src/engine/testing/slack.ts has the same for time budgets).
    ...(process.env['CI'] === undefined ? {} : { testTimeout: 30_000, hookTimeout: 30_000 }),
  },
});
