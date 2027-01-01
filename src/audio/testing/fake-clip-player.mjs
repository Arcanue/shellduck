// A fake of a one-clip player (afplay) for the audio tests: it appends its arguments to the file
// named by SUDOCADE_FAKE_PLAYER_LOG and exits (with the code in SUDOCADE_FAKE_PLAYER_EXIT, default 0).
import { appendFileSync, existsSync } from 'node:fs';

const args = process.argv.slice(2);
const file = args.find((a) => a.endsWith('.wav'));
if (process.env.SUDOCADE_FAKE_PLAYER_LOG) appendFileSync(process.env.SUDOCADE_FAKE_PLAYER_LOG, `${JSON.stringify({ args, exists: file !== undefined && existsSync(file) })}\n`);
process.exit(Number(process.env.SUDOCADE_FAKE_PLAYER_EXIT ?? 0));
