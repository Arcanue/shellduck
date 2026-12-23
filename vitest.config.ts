import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // tests/plugin (the Claude mod's source, the hook writers, the manifests) runs here with the rest.
    // plugin/tests holds the mod's kit tests: they import 'claude-code/testing' and run only inside
    // Claude Code's own test kit, through `npm run test:plugin` (`claude plugin test plugin`).
    // .worktrees holds local git worktrees of this same repo (parallel work streams): each runs its
    // own tests from inside, so the main tree must not pick them up.
    exclude: [...configDefaults.exclude, 'plugin/tests/**', '.worktrees/**'],
  },
});
