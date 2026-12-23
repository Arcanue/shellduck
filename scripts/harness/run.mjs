#!/usr/bin/env node
// Launcher for the harness run command; the logic is typed and tested in src/engine/testing/cli.ts.
// tsx loads the TypeScript sources directly, so no build step is needed (usage: --help).
import { register } from 'tsx/esm/api';

register();
const { runMain } = await import('../../src/engine/testing/cli.ts');
process.exitCode = await runMain(process.argv.slice(2));
